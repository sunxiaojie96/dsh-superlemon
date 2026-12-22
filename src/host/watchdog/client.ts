/**
 * 宿主侧的脚本任务客户端：连后台 daemon，连不上就按需把它拉起来。
 *
 * 设计上宿主不再持有调度器：定时器、进程拉起和状态读写都在 daemon 里。这里只做四件事：
 * 连上、把工作区和配置报过去、转发请求、跟踪领导权。连不上时如实报错，不偷偷降级成
 * “每个宿主各跑一份”——那正是要消灭的行为。
 */

import { spawn } from 'node:child_process'
import { existsSync, renameSync, rmSync, statSync } from 'node:fs'
import net, { type Socket } from 'node:net'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  BUILD_STAMP,
  LineDecoder,
  PROTOCOL_VERSION,
  encodeMessage,
  ensureRuntimeDir,
  runtimePaths,
  type DaemonInfo,
  type RequestMessage,
  type ServerMessage,
  type WatchdogRuntimePaths,
} from './protocol.ts'
import type { WatchdogPluginConfig } from './daemon/scheduler.ts'
import type {
  WatchdogCheckReport,
  WatchdogCreateInput,
  WatchdogCreateResult,
  WatchdogDaemonView,
  WatchdogDeleteResult,
  WatchdogJobRow,
  WatchdogLogsResult,
  WatchdogRunResult,
  WatchdogStatus,
  WatchdogStopResult,
} from '../../shared/watchdog.ts'

/** 宿主侧能调用的全部操作；工具和 Remote 服务只依赖这个形状。 */
export interface WatchdogControl {
  status(): Promise<WatchdogStatus>
  list(): Promise<WatchdogJobRow[]>
  check(): Promise<WatchdogCheckReport>
  runManual(name: string, workspace?: string): Promise<WatchdogRunResult>
  stopJob(name: string, workspace?: string): Promise<WatchdogStopResult>
  logs(name: string, workspace?: string, lines?: number): Promise<string>
  logsDetail(name: string, workspace?: string, lines?: number): Promise<WatchdogLogsResult>
  setJobEnabled(name: string, workspace: string, enabled: boolean): Promise<WatchdogJobRow>
  createJob(input: WatchdogCreateInput): Promise<WatchdogCreateResult>
  deleteJob(name: string, workspace: string): Promise<WatchdogDeleteResult>
  daemon(): Promise<WatchdogDaemonView>
  isWorkspaceAllowed(workspace: string): boolean
  isSchedulerLeader(): boolean
  start(): void
  stop(): void
}

export interface WatchdogClientOptions {
  workspaces: () => readonly string[]
  memoryDir: string
  config: WatchdogPluginConfig
  /** 测试里关掉自动拉起，改成自己起一个进程内 daemon。 */
  spawn?: boolean
  /** profile 名；宿主主进程的环境里拿不到 DSH_PROFILE，由调用方从 profileContext 取。 */
  profile?: () => string | undefined
  paths?: WatchdogRuntimePaths
  /** 测试用：覆盖客户端构建标记，模拟“新插件配旧 daemon”。 */
  build?: string
  /** 工作区级启用校验：传了就必须放行，否则拒绝该工作区的全部控制操作。 */
  allowWorkspace?: (workspace: string) => boolean
}

interface Pending {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

const CONNECT_TIMEOUT_MS = 2_000
const SPAWN_WAIT_STEPS = 30
const SPAWN_WAIT_INTERVAL_MS = 100
const SPAWN_COOLDOWN_MS = 1_000
const RETRY_MIN_MS = 500
const RETRY_MAX_MS = 5_000
const PUSH_INTERVAL_MS = 30_000
const REQUEST_TIMEOUT_MS = 15_000
const REPLACE_RETRY_MS = 5_000

export class WatchdogClient implements WatchdogControl {
  private readonly options: WatchdogClientOptions
  private cachedPaths: WatchdogRuntimePaths | undefined
  private resolvedProfile: string | undefined
  private socket: Socket | null = null
  private decoder = new LineDecoder()
  private state: 'idle' | 'connected' | 'closed' = 'idle'
  private readonly pending = new Map<number, Pending>()
  private seq = 1
  private info: DaemonInfo | null = null
  private helloDone: Promise<unknown> | null = null
  /** 领导权未知时按「不是 leader」处理：worker 宁可停摆，也不要两个宿主各跑一份。 */
  private leader = false
  private lastError: string | null = null
  private stopped = false
  private starting: Promise<void> | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private pushSoon: ReturnType<typeof setTimeout> | null = null
  private retryDelay = RETRY_MIN_MS
  private pushTimer: ReturnType<typeof setInterval> | null = null
  private lastSpawnAt = 0
  private replaceTimer: ReturnType<typeof setTimeout> | null = null
  private replacing = false

  constructor(options: WatchdogClientOptions) {
    this.options = options
    this.cachedPaths = options.paths
  }

  /** 第一次用到时才定路径：profileContext 可能比插件初始化稍晚就绪。 */
  private get paths(): WatchdogRuntimePaths {
    if (this.cachedPaths === undefined) {
      this.resolvedProfile = this.options.profile?.()
      this.cachedPaths = runtimePaths(
        this.resolvedProfile === undefined
          ? process.env
          : { ...process.env, LEMON_WATCHDOG_PROFILE: this.resolvedProfile },
      )
    }
    return this.cachedPaths
  }

  start(): void {
    this.stopped = false
    void this.ensure().catch(() => {
      // ensure() 内部已经把原因记进 lastError，这里只兜住 Promise。
    })
  }

  stop(): void {
    this.stopped = true
    this.clearRetry()
    if (this.replaceTimer !== null) {
      clearTimeout(this.replaceTimer)
      this.replaceTimer = null
    }
    this.stopPusher()
    this.clearPushSoon()
    const socket = this.socket
    this.socket = null
    this.state = 'closed'
    this.rejectPending('插件已停止')
    socket?.destroy()
  }

  /** 连上 daemon；没在跑就拉起来。并发调用共用一次尝试。 */
  async ensure(): Promise<void> {
    if (this.stopped) return
    // 连接已经断了但 close 事件还没处理完时，别把它当成“已经连上”。
    if (this.state === 'connected' && (this.socket === null || this.socket.destroyed)) {
      this.socket = null
      this.state = 'closed'
    }
    if (this.state === 'connected') return
    if (this.starting !== null) return this.starting
    const attempt = this.connectOrSpawn().finally(() => {
      this.starting = null
    })
    this.starting = attempt
    return attempt
  }

  isSchedulerLeader(): boolean {
    // 没连上时按“自己就是 leader”处理：worker 的旧行为是单宿主单人调度，
    // 断线期间宁可自己跑，也不要让 worker 因为连不上后台进程而完全停摆。
    return this.leader
  }

  async status(): Promise<WatchdogStatus> {
    const status = await this.request<WatchdogStatus>('status')
    const daemon = status.daemon
    if (daemon !== undefined && daemon.version !== null && daemon.version !== this.build) {
      return {
        ...status,
        daemon: { ...daemon, note: `后台进程版本是 ${daemon.version}，插件是 ${this.build}；空闲时会自动替换旧进程` },
      }
    }
    return status
  }

  async list(): Promise<WatchdogJobRow[]> {
    const rows = await this.request<WatchdogJobRow[]>('jobs.list')
    return rows.filter((row) => this.allowsWorkspace(row.workspace))
  }

  /** 服务端兜底：即使模型绕过工具可见性，也不能对停用工作区执行管理操作。 */
  private allowsWorkspace(workspace: string): boolean {
    return this.options.allowWorkspace?.(workspace) ?? true
  }

  isWorkspaceAllowed(workspace: string): boolean {
    return this.allowsWorkspace(workspace)
  }

  private assertAllowsWorkspace(workspace: string): void {
    if (!this.allowsWorkspace(workspace)) {
      throw new Error('WORKSPACE_DISABLED: 当前工作区未启用 Super Lemon，不能管理或运行其中的脚本任务')
    }
  }

  async check(): Promise<WatchdogCheckReport> {
    return this.request<WatchdogCheckReport>('jobs.check')
  }

  async runManual(name: string, workspace?: string): Promise<WatchdogRunResult> {
    if (workspace !== undefined) this.assertAllowsWorkspace(workspace)
    else {
      // 未显式指定时只允许命中已启用工作区里的同名任务；停用工作区的任务不在这份列表里。
      const allowed = (await this.list()).some((row) => row.name === name)
      if (!allowed) throw new Error('WORKSPACE_DISABLED: 当前工作区未启用 Super Lemon，不能运行其中的脚本任务')
    }
    return this.request<WatchdogRunResult>('job.run', { name, workspace })
  }

  async stopJob(name: string, workspace?: string): Promise<WatchdogStopResult> {
    if (workspace !== undefined) this.assertAllowsWorkspace(workspace)
    return this.request<WatchdogStopResult>('job.stop', { name, workspace })
  }

  async logs(name: string, workspace?: string, lines = 50): Promise<string> {
    const result = await this.logsDetail(name, workspace, lines)
    return result.text
  }

  async logsDetail(name: string, workspace?: string, lines = 50): Promise<WatchdogLogsResult> {
    if (workspace !== undefined) this.assertAllowsWorkspace(workspace)
    return this.request<WatchdogLogsResult>('job.logs', { name, workspace, lines })
  }

  async setJobEnabled(name: string, workspace: string, enabled: boolean): Promise<WatchdogJobRow> {
    this.assertAllowsWorkspace(workspace)
    return this.request<WatchdogJobRow>('job.setEnabled', { name, workspace, enabled })
  }

  async createJob(input: WatchdogCreateInput): Promise<WatchdogCreateResult> {
    if (input.workspace !== undefined) this.assertAllowsWorkspace(input.workspace)
    const result = await this.request<WatchdogCreateResult>('job.create', { input })
    if (!this.allowsWorkspace(result.workspace)) {
      throw new Error('WORKSPACE_DISABLED: 当前工作区未启用 Super Lemon，不能创建脚本任务')
    }
    return result
  }

  async deleteJob(name: string, workspace: string): Promise<WatchdogDeleteResult> {
    this.assertAllowsWorkspace(workspace)
    return this.request<WatchdogDeleteResult>('job.delete', { name, workspace })
  }

  async daemon(): Promise<WatchdogDaemonView> {
    const info = await this.request<DaemonInfo>('daemon.info')
    return {
      connected: true,
      pid: info.pid,
      version: info.build,
      clients: info.clients,
      leader: info.leader,
      socket: info.socket,
      log: info.log,
      note: null,
    }
  }

  private async connectOrSpawn(): Promise<void> {
    if (await this.tryConnect(CONNECT_TIMEOUT_MS)) {
      await this.settleHello()
      return
    }

    if (this.options.spawn === false) {
      this.lastError = `后台调度进程没有运行（${this.paths.socket}），并且当前配置不允许自动拉起`
      return
    }

    if (Date.now() - this.lastSpawnAt >= SPAWN_COOLDOWN_MS) {
      this.lastSpawnAt = Date.now()
      try {
        this.spawnDaemon()
      } catch (error) {
        this.lastError = `拉起后台调度进程失败：${messageOf(error)}`
        return
      }
    }

    for (let step = 0; step < SPAWN_WAIT_STEPS; step += 1) {
      if (this.stopped) return
      await sleep(SPAWN_WAIT_INTERVAL_MS)
      if (await this.tryConnect(500)) {
        await this.settleHello()
        return
      }
    }
    this.lastError = `后台调度进程没有起来，查一下 ${this.paths.log}`
  }

  private async tryConnect(timeoutMs: number): Promise<boolean> {
    if (this.state === 'connected') return true
    return new Promise<boolean>((resolve) => {
      const socket = net.connect(this.paths.socket)
      let settled = false
      const finish = (ok: boolean): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (!ok) {
          socket.removeAllListeners()
          socket.destroy()
          resolve(false)
          return
        }
        this.attach(socket)
        resolve(true)
      }
      const timer = setTimeout(() => finish(false), timeoutMs)
      timer.unref?.()
      socket.once('connect', () => finish(true))
      socket.once('error', () => finish(false))
    })
  }

  private attach(socket: Socket): void {
    this.socket = socket
    this.decoder = new LineDecoder()
    this.state = 'connected'
    this.retryDelay = RETRY_MIN_MS
    this.lastError = null
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => this.onData(chunk))
    socket.on('error', () => {
      // close 会接着来，统一在 onClose 里收尾。
    })
    socket.on('close', () => this.onClose(socket))
    this.startPusher()
    // 宿主刚启动时工作区注册表可能还没就绪，hello 会带着空列表；补一次快速推送，
    // 别让任务列表等 30 秒的周期。
    this.scheduleWorkspacePush(1_000)
    // 先报身份、工作区和配置；daemon 收到 hello 才会开始给这些工作区排任务。
    this.helloDone = this.request<DaemonInfo>('hello', {
      build: this.build,
      memoryDir: this.options.memoryDir,
      workspaces: [...this.options.workspaces()],
      config: {
        maxConcurrent: this.options.config.maxConcurrent,
        minAvailableMb: this.options.config.minAvailableMb,
      },
    })
      .then((info) => {
        this.info = info
        this.leader = info.leader
        this.tryReplaceStaleDaemon()
      })
      .catch(() => {
        // hello 失败不影响后续请求；daemon 会在下一次 workspaces.update 时补上。
      })
  }

  private spawnDaemon(): void {
    const entry = this.daemonEntry()
    ensureRuntimeDir(this.paths.root)
    rotateLog(this.paths.log)
    // 单可执行文件安装时 process.execPath 是 dsh 本体，不能当 Node 跑 JS 入口；
    // 这种情况用 LEMON_WATCHDOG_NODE 显式指定一个 Node 可执行文件。
    const node = process.env.LEMON_WATCHDOG_NODE?.trim() || process.execPath
    const child = spawn(node, [entry], {
      detached: true,
      // daemon 自己写日志文件（main.ts 里带时间戳），不靠父进程重定向。
      stdio: ['ignore', 'ignore', 'ignore'],
      env: {
        ...process.env,
        // Electron 里 execPath 是 App 本体，加这个变量让它按 Node 跑。
        ELECTRON_RUN_AS_NODE: '1',
        LEMON_WATCHDOG_HOME: dirname(this.paths.root),
        LEMON_WATCHDOG_LOG: this.paths.log,
        ...(this.resolvedProfile === undefined ? {} : { LEMON_WATCHDOG_PROFILE: this.resolvedProfile }),
      },
    })
    child.unref()
  }

  private get build(): string {
    return this.options.build ?? BUILD_STAMP
  }

  private daemonOutdated(info: DaemonInfo): boolean {
    if (info.protocol !== PROTOCOL_VERSION) return true
    if (info.build !== this.build) return true
    for (const path of [info.execPath, info.entryPath]) {
      if (typeof path === 'string' && path !== '' && !existsSync(path)) return true
    }
    return false
  }

  /** 新插件配旧 daemon：空闲时换掉；有任务在跑就稍后重试。 */
  private tryReplaceStaleDaemon(): void {
    const info = this.info
    if (this.stopped || info === null || this.replacing) return
    if (this.state !== 'connected' || this.socket === null || this.socket.destroyed) return
    if (!this.daemonOutdated(info)) return
    this.replacing = true
    void this.replaceStaleDaemon(info)
      .catch(() => {
        // 替换失败留在下一次连接/重试里处理，不影响正常请求。
      })
      .finally(() => {
        this.replacing = false
      })
  }

  private scheduleReplaceRetry(): void {
    if (this.stopped || this.replaceTimer !== null) return
    this.replaceTimer = setTimeout(() => {
      this.replaceTimer = null
      this.tryReplaceStaleDaemon()
    }, REPLACE_RETRY_MS)
    this.replaceTimer.unref?.()
  }

  private async replaceStaleDaemon(info: DaemonInfo): Promise<void> {
    if (this.state !== 'connected' || this.socket === null || this.socket.destroyed) return
    try {
      const result = await this.request<{ retired?: boolean }>('daemon.retire')
      if (result?.retired === true) {
        // 等旧 daemon 关闭连接后由 onClose 重连并拉起新进程。
        this.scheduleAfterCloseReconnect()
        return
      }
      this.scheduleReplaceRetry()
      return
    } catch {
      // 老 daemon 不认识 daemon.retire：确认没有任务在跑后按 pid 结束它。
    }
    let status: WatchdogStatus
    try {
      status = await this.request<WatchdogStatus>('status')
    } catch {
      return
    }
    if (status.running.length > 0) {
      this.scheduleReplaceRetry()
      return
    }
    if (info.pid === process.pid || !Number.isInteger(info.pid) || info.pid <= 0) {
      this.scheduleReplaceRetry()
      return
    }
    try {
      process.kill(info.pid, 'SIGTERM')
    } catch {
      this.scheduleReplaceRetry()
      return
    }
    this.scheduleAfterCloseReconnect()
  }

  private scheduleAfterCloseReconnect(): void {
    const timer = setTimeout(() => {
      if (!this.stopped && this.state !== 'connected') {
        void this.ensure().catch(() => {
          // 新 daemon 没起来时由 ensure/onClose 的既定重试机制继续处理。
        })
      }
    }, 200)
    timer.unref?.()
  }

  private daemonEntry(): string {
    try {
      return fileURLToPath(new URL('./watchdog-daemon.js', import.meta.url))
    } catch {
      throw new Error('找不到后台调度进程入口（dist/watchdog-daemon.js），先运行 pnpm build')
    }
  }

  private async request<T>(method: string, params?: unknown): Promise<T> {
    // 面板一打开就会拉列表，这时连接可能还在建：先等一次 ensure，而不是立刻报
    // “没连上”——否则首屏要等到下一次轮询才出数据。
    if (this.state !== 'connected' || this.socket === null || this.socket.destroyed) {
      await this.ensure().catch(() => {
        // ensure 已经把原因记进 lastError，这里继续走下面的统一报错。
      })
    }
    const socket = this.socket
    if (socket === null || socket.destroyed || this.state !== 'connected') {
      throw new Error(this.lastError ?? '后台调度进程没有连上')
    }
    const id = this.seq
    this.seq += 1
    socket.ref()
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        this.maybeUnref()
        reject(new Error(`等待后台调度进程响应超时（${method}）`))
      }, REQUEST_TIMEOUT_MS)
      timer.unref?.()
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      })
      try {
        socket.write(encodeMessage({ id, method, params } satisfies RequestMessage), (error) => {
          // Node 22 的 write 回调成功时会传 null，不是 undefined。
          if (error === undefined || error === null) return
          clearTimeout(timer)
          this.pending.delete(id)
          this.maybeUnref()
          reject(error)
        })
      } catch {
        clearTimeout(timer)
        this.pending.delete(id)
        this.maybeUnref()
        reject(new Error('后台调度进程断开了'))
      }
    })
  }

  private onData(chunk: string): void {
    let lines: string[]
    try {
      lines = this.decoder.push(chunk)
    } catch {
      this.socket?.destroy()
      return
    }
    for (const line of lines) {
      let message: ServerMessage
      try {
        message = JSON.parse(line) as ServerMessage
      } catch {
        continue
      }
      if ('type' in message && message.type === 'leader') {
        this.leader = message.leader
        continue
      }
      const response = message as { id: number; ok: boolean; result?: unknown; error?: string }
      const pending = this.pending.get(response.id)
      if (pending === undefined) continue
      this.pending.delete(response.id)
      clearTimeout(pending.timer)
      this.maybeUnref()
      if (response.ok) pending.resolve(response.result)
      else pending.reject(new Error(response.error ?? '后台调度进程返回错误'))
    }
  }

  private onClose(socket: Socket): void {
    if (this.socket !== socket) return
    this.socket = null
    this.state = 'closed'
    this.info = null
    this.helloDone = null
    // 断线后领导权作废，重连上等 daemon 重新分配。
    this.leader = false
    this.stopPusher()
    this.rejectPending('后台调度进程断开了')
    this.scheduleRetry()
  }

  /** 等 hello 的回应，确保工作区已经报给 daemon。 */
  private async settleHello(): Promise<void> {
    if (this.helloDone !== null) {
      await this.helloDone.catch(() => {
        // hello 失败时后续请求仍然可以发，daemon 会在下一次推送时补上工作区。
      })
    }
  }

  private rejectPending(reason: string): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      this.pending.delete(id)
      pending.reject(new Error(reason))
    }
  }

  private scheduleRetry(): void {
    if (this.stopped || this.retryTimer !== null) return
    const delay = this.retryDelay
    this.retryDelay = Math.min(this.retryDelay * 2, RETRY_MAX_MS)
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      void this.ensure().catch(() => {
        // 失败会在 ensure 里记录原因，下一次重连再试。
      })
    }, delay)
    this.retryTimer.unref?.()
  }

  private clearRetry(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
  }

  private startPusher(): void {
    this.stopPusher()
    this.pushTimer = setInterval(() => this.pushWorkspaces(), PUSH_INTERVAL_MS)
    this.pushTimer.unref?.()
  }

  /** 启用状态变化后立刻把新的工作区集合送给调度器，不等 30 秒周期。 */
  refreshWorkspaces(): void {
    if (this.stopped) return
    if (this.state !== 'connected') {
      // 尚未连上：hello 会读取最新的 options.workspaces()。
      return
    }
    this.scheduleWorkspacePush(0)
  }

  private scheduleWorkspacePush(delayMs: number): void {
    this.clearPushSoon()
    this.pushSoon = setTimeout(() => {
      this.pushSoon = null
      this.pushWorkspaces()
    }, delayMs)
    this.pushSoon.unref?.()
  }

  private clearPushSoon(): void {
    if (this.pushSoon !== null) {
      clearTimeout(this.pushSoon)
      this.pushSoon = null
    }
  }

  private stopPusher(): void {
    if (this.pushTimer !== null) {
      clearInterval(this.pushTimer)
      this.pushTimer = null
    }
  }

  private pushWorkspaces(): void {
    if (this.state !== 'connected') return
    void this.request('workspaces.update', { workspaces: [...this.options.workspaces()] }).catch(() => {
      // 推送失败不影响已有列表；下一次会再推。
    })
  }

  private maybeUnref(): void {
    if (this.pending.size === 0) this.socket?.unref()
  }

  /** daemon 的 pid 和构建标记，日志里用。 */
  debugInfo(): { pid: number | null; build: string | null; leader: boolean; state: string } {
    return {
      pid: this.info?.pid ?? null,
      build: this.info?.build ?? null,
      leader: this.leader,
      state: this.state,
    }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 日志超过 1MB 就轮转一次，只留上一份；daemon 日志是追加写的，长期跑会一直涨。 */
function rotateLog(log: string): void {
  const limit = 1024 * 1024
  let size = 0
  try {
    size = statSync(log).size
  } catch {
    return
  }
  if (size <= limit) return
  try {
    rmSync(`${log}.1`, { force: true })
    renameSync(log, `${log}.1`)
  } catch {
    // 轮转失败不影响启动，继续追加旧文件。
  }
}
