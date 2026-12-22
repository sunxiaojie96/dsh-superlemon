/**
 * daemon 的服务端：监听 socket、管理宿主连接、把请求转给调度器。
 *
 * 单例由自己 bind socket 保证：第二个 daemon 拉起时探测到 socket 活着就退出，
 * 不需要宿主侧的 lock 文件。调度领导权按连接先后分配：最早连上的宿主是 leader，
 * 它断开后把领导权交给下一个——worker 这类必须在宿主里跑的调度靠这个避免两边重复跑。
 */

import { randomUUID } from 'node:crypto'
import { chmodSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'
import net, { type Server, type Socket } from 'node:net'

import { WatchdogScheduler, type WatchdogOptions, type WatchdogPluginConfig } from './scheduler.ts'
import {
  DEFAULT_DRAIN_MS,
  DEFAULT_IDLE_MS,
  LineDecoder,
  PROTOCOL_VERSION,
  ensureRuntimeDir,
  BUILD_STAMP,
  encodeMessage,
  type DaemonInfo,
  type HelloParams,
  type RequestMessage,
  type ResponseMessage,
  type ServerMessage,
} from '../protocol.ts'

import type { WatchdogCreateInput, WatchdogDaemonView } from '../../../shared/watchdog.ts'

export interface WatchdogDaemonOptions {
  socket: string
  log: string
  /** 最后一个宿主断开后多久退出。 */
  idleMs?: number
  /** 退出前等运行中的任务结束的最长时间。 */
  drainMs?: number
  memoryDir?: string
  config?: WatchdogPluginConfig
  now?: () => Date
  run?: WatchdogOptions['run']
  availableMb?: WatchdogOptions['availableMb']
  /** 退出方式，测试里替换掉 process.exit。 */
  exit?: (code: number) => void
}

interface ClientState {
  id: string
  socket: Socket
  since: Date
  /** 发过 hello 才算真正的宿主；只连一下就断的探测连接不算。 */
  identified: boolean
  build: string
  memoryDir: string
  workspaces: readonly string[]
  decoder: LineDecoder
}

const DEFAULT_CONFIG: WatchdogPluginConfig = { enabled: true, maxConcurrent: 3, minAvailableMb: 512 }

export class WatchdogDaemon {
  private readonly options: WatchdogDaemonOptions
  private readonly scheduler: WatchdogScheduler
  private readonly config: WatchdogPluginConfig
  private memoryDir: string
  /** daemon 级设置是否已经由第一个宿主确定；之后连上的宿主不能改。 */
  private configured = false
  private readonly clients = new Map<string, ClientState>()
  private server: Server | null = null
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private readonly startedAt = new Date()
  private shuttingDown = false
  /** 正在处理、还没回响应的请求数：idle 计时要把它们算进去。 */
  private inflight = 0
  private lastLeaderId: string | null = null
  private readonly exit: (code: number) => void

  constructor(options: WatchdogDaemonOptions) {
    this.options = options
    this.exit = options.exit ?? ((code) => process.exit(code))
    this.config = { ...(options.config ?? DEFAULT_CONFIG) }
    this.memoryDir = options.memoryDir ?? ''
    const daemon = this
    const schedulerOptions: WatchdogOptions = {
      workspaces: () => daemon.workspaces(),
      get memoryDir() {
        return daemon.memoryDir
      },
      config: this.config,
    }
    if (options.now !== undefined) schedulerOptions.now = options.now
    if (options.availableMb !== undefined) schedulerOptions.availableMb = options.availableMb
    if (options.run !== undefined) schedulerOptions.run = options.run
    this.scheduler = new WatchdogScheduler(schedulerOptions)
  }

  /** 绑定 socket；已经有活着的 daemon 就返回 already-running，由调用方退出。 */
  async listen(): Promise<'started' | 'already-running'> {
    if (process.platform !== 'win32') ensureRuntimeDir(dirname(this.options.socket))
    if ((await askDaemonPid(this.options.socket)) !== null) return 'already-running'
    if (process.platform !== 'win32') rmSync(this.options.socket, { force: true })
    try {
      await this.bind()
    } catch (error) {
      if (!isAddressInUse(error)) throw error
      // 探测超时不代表对方死了：先问 pid，问不到再看文件是不是真的没人用。
      const owner = await askDaemonPid(this.options.socket)
      if (owner !== null) return 'already-running'
      if (process.platform !== 'win32') rmSync(this.options.socket, { force: true })
      await this.bind()
    }
    if (process.platform !== 'win32') {
      try {
        chmodSync(this.options.socket, 0o600)
      } catch {
        // 忽略权限设置失败；目录已经是 0700。
      }
    }
    // 事后自证：能连上自己、并且 daemon.info 报的 pid 是自己，才算拿到单例。
    // 并发拉起时对方可能把我们的 socket 文件摘掉再占位，这时必须让位。
    const owner = await askDaemonPid(this.options.socket)
    if (owner !== null && owner !== process.pid) {
      console.error(`[daemon] socket 已被另一个 daemon 占用（pid=${owner}），本次启动退出`)
      this.server?.close()
      this.server = null
      return 'already-running'
    }
    return 'started'
  }

  start(): void {
    this.scheduler.start()
    console.log(`[daemon] 已启动 pid=${process.pid} socket=${this.options.socket} log=${this.options.log}`)
  }

  /** 最后一个宿主断开后过 idleMs 退出；有新连接就取消。 */
  scheduleIdleStop(): void {
    this.clearIdleStop()
    const idleMs = this.options.idleMs ?? DEFAULT_IDLE_MS
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      // 只数发过 hello 的宿主会误杀「连接已到、hello 还没到」的窗口，所以这里
      // 连未识别连接和正在处理的请求一起算，仍有连接就顺延一轮。
      if (this.clients.size === 0 && this.inflight === 0) {
        void this.shutdown('idle')
        return
      }
      this.scheduleIdleStop()
    }, idleMs)
    this.idleTimer.unref?.()
  }

  /** 退出：先停监听、等运行中的任务、删 socket，函数返回后进程才能退出。 */
  async shutdown(reason: string): Promise<void> {
    if (this.shuttingDown) return
    this.shuttingDown = true
    this.clearIdleStop()
    this.scheduler.stop()
    // 先关监听，退出过程中不再接新连接（重试的宿主会直接连不上，不会连上又断）。
    const server = this.server
    this.server = null
    const closed = server === null
      ? Promise.resolve()
      : new Promise<void>((resolve) => server.close(() => resolve()))
    for (const client of this.clients.values()) {
      client.socket.end()
      client.socket.destroy()
    }
    this.clients.clear()
    this.inflight = 0
    await closed
    const drainMs = this.options.drainMs ?? DEFAULT_DRAIN_MS
    const deadline = Date.now() + drainMs
    while (this.scheduler.busy() && Date.now() < deadline) {
      await sleep(200)
    }
    const unfinished = this.scheduler.busy() ? `（还有 ${this.scheduler.busyNames().length} 个任务没跑完，已放弃）` : ''
    console.log(`[daemon] 退出：${reason}${unfinished}`)
    if (process.platform !== 'win32') rmSync(this.options.socket, { force: true })
    this.exit(0)
  }

  private workspaces(): string[] {
    const seen = new Set<string>()
    for (const client of this.clients.values()) {
      for (const workspace of client.workspaces) seen.add(workspace)
    }
    return [...seen]
  }

  /** 发过 hello 的宿主；探活用的临时连接不算。 */
  private participants(): ClientState[] {
    return [...this.clients.values()].filter((client) => client.identified)
  }

  private connectionCount(): number {
    return this.participants().length
  }

  private leaderId(): string | null {
    const first = this.participants()[0]
    return first === undefined ? null : first.id
  }

  private daemonView(client: ClientState): WatchdogDaemonView {
    return {
      connected: true,
      pid: process.pid,
      version: BUILD_STAMP,
      clients: this.connectionCount(),
      leader: client.id === this.leaderId(),
      socket: this.options.socket,
      log: this.options.log,
      note: null,
    }
  }

  private infoFor(client: ClientState): DaemonInfo {
    return {
      pid: process.pid,
      build: BUILD_STAMP,
      protocol: PROTOCOL_VERSION,
      startedAt: this.startedAt.toISOString(),
      socket: this.options.socket,
      log: this.options.log,
      clients: this.connectionCount(),
      leader: client.id === this.leaderId(),
      idleMs: this.options.idleMs ?? DEFAULT_IDLE_MS,
      execPath: process.execPath,
      entryPath: process.argv[1] ?? null,
    }
  }

  private bind(): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = net.createServer((socket) => this.accept(socket))
      this.server = server
      const onError = (error: Error): void => {
        server.removeListener('listening', onListening)
        this.server = null
        reject(error)
      }
      const onListening = (): void => {
        server.removeListener('error', onError)
        server.on('error', (error) => console.error(`[daemon] server error: ${error.message}`))
        resolve()
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(this.options.socket)
    })
  }

  private accept(socket: Socket): void {
    const client: ClientState = {
      id: randomUUID(),
      socket,
      since: new Date(),
      identified: false,
      build: '',
      memoryDir: '',
      workspaces: [],
      decoder: new LineDecoder(),
    }
    this.clients.set(client.id, client)
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => this.onData(client, chunk))
    socket.on('error', () => socket.destroy())
    socket.on('close', () => this.onClose(client))
  }

  private onData(client: ClientState, chunk: string): void {
    let lines: string[]
    try {
      lines = client.decoder.push(chunk)
    } catch {
      client.socket.destroy()
      return
    }
    for (const line of lines) {
      this.inflight += 1
      void this.onLine(client, line).finally(() => {
        this.inflight -= 1
      })
    }
  }

  private async onLine(client: ClientState, line: string): Promise<void> {
    let message: RequestMessage
    try {
      message = JSON.parse(line) as RequestMessage
    } catch {
      this.send(client, { id: 0, ok: false, error: '消息不是合法 JSON' })
      return
    }
    if (typeof message?.id !== 'number' || typeof message.method !== 'string') {
      this.send(client, { id: 0, ok: false, error: '消息缺少 id 或 method' })
      return
    }
    try {
      const result = await this.handle(client, message)
      this.send(client, { id: message.id, ok: true, result })
    } catch (error) {
      this.send(client, { id: message.id, ok: false, error: messageOf(error) })
    }
  }

  private async handle(client: ClientState, message: RequestMessage): Promise<unknown> {
    const params = (message.params ?? {}) as Record<string, unknown>
    switch (message.method) {
      case 'hello':
        return this.handleHello(client, params as unknown as HelloParams)
      case 'workspaces.update': {
        const next = params.workspaces
        if (!Array.isArray(next)) throw new Error('workspaces 必须是数组')
        const before = this.workspaces()
        client.workspaces = next.filter((item): item is string => typeof item === 'string')
        const after = this.workspaces()
        const afterSet = new Set(after)
        // 只有明确的 workspaces.update 才取消任务；宿主断开时只是不再调度，不杀正在跑的进程。
        for (const workspace of before) {
          if (!afterSet.has(workspace)) this.scheduler.cancelWorkspace(workspace)
        }
        this.scheduler.reload()
        return { workspaces: after.length }
      }
      case 'status':
        return { ...this.scheduler.status(), daemon: this.daemonView(client) }
      case 'jobs.list':
        return this.scheduler.list()
      case 'jobs.check':
        return this.scheduler.check()
      case 'job.run':
        return this.scheduler.runManual(str(params.name), optionalStr(params.workspace))
      case 'job.stop':
        return this.scheduler.stopJob(str(params.name), optionalStr(params.workspace))
      case 'job.setEnabled':
        return this.scheduler.setJobEnabled(str(params.name), str(params.workspace), params.enabled === true)
      case 'job.logs':
        return this.scheduler.logsDetail(str(params.name), optionalStr(params.workspace), numberOr(params.lines, 50))
      case 'job.create':
        return this.scheduler.createJob(params.input as WatchdogCreateInput)
      case 'job.delete':
        return this.scheduler.deleteJob(str(params.name), str(params.workspace))
      case 'daemon.info':
        return this.infoFor(client)
      case 'daemon.retire': {
        if (!client.identified) throw new Error('需要先发送 hello')
        if (this.scheduler.busy()) return { retired: false, reason: 'busy' }
        // 先让响应写回宿主，再退出；宿主收到后会自动拉起新 daemon。
        setTimeout(() => {
          void this.shutdown('replaced')
        }, 50).unref?.()
        return { retired: true }
      }
      default:
        throw new Error(`未知方法：${message.method}`)
    }
  }

  private handleHello(client: ClientState, params: HelloParams): DaemonInfo {
    // 用 daemon 级标志判断“第一个连上的宿主”：按连接判断会让后连的宿主也覆盖配置。
    const first = !this.configured
    client.build = typeof params.build === 'string' ? params.build : ''
    client.memoryDir = typeof params.memoryDir === 'string' ? params.memoryDir : ''
    client.workspaces = Array.isArray(params.workspaces)
      ? params.workspaces.filter((item): item is string => typeof item === 'string')
      : []
    const config = params.config
    const memoryDir = client.memoryDir
    if (first) {
      // daemon 级设置只认第一个宿主：后连的宿主如果配置不同，不能悄悄改掉
      // 已经在跑的调度参数，记一行日志让人能看见。
      if (memoryDir !== '') this.memoryDir = memoryDir
      if (config !== undefined && typeof config === 'object') {
        if (typeof config.maxConcurrent === 'number') this.config.maxConcurrent = config.maxConcurrent
        if (typeof config.minAvailableMb === 'number') this.config.minAvailableMb = config.minAvailableMb
      }
      this.configured = true
    } else if (
      memoryDir !== '' && this.memoryDir !== '' && memoryDir !== this.memoryDir
    ) {
      console.log(
        `[daemon] 宿主 ${client.id.slice(0, 8)} 的 memoryDir=${memoryDir} 与当前 ${this.memoryDir} 不一致，沿用当前设置`,
      )
    }
    this.scheduler.reload()
    client.identified = true
    if (first) this.clearIdleStop()
    this.broadcastLeader()
    if (first) {
      console.log(
        `[daemon] 宿主连上 id=${client.id.slice(0, 8)} build=${client.build} 工作区=${client.workspaces.length} 客户端=${this.connectionCount()}`,
      )
    }
    return this.infoFor(client)
  }

  /** 领导权有变化时告诉每个客户端它现在是不是 leader。 */
  private broadcastLeader(): void {
    const leader = this.leaderId()
    if (leader !== this.lastLeaderId) {
      this.lastLeaderId = leader
      if (leader === null) {
        console.log('[daemon] 当前没有宿主，等待重新连上')
      } else {
        console.log(`[daemon] leader 交给 id=${leader.slice(0, 8)} 客户端=${this.connectionCount()}`)
      }
    }
    for (const client of this.participants()) {
      this.push(client, { type: 'leader', leader: client.id === leader })
    }
  }

  private onClose(client: ClientState): void {
    if (!this.clients.delete(client.id)) return
    if (!client.identified) return
    this.scheduler.reload()
    this.broadcastLeader()
    console.log(`[daemon] 宿主断开 id=${client.id.slice(0, 8)} 客户端=${this.connectionCount()}`)
    if (this.connectionCount() === 0) this.scheduleIdleStop()
  }

  private send(client: ClientState, message: ResponseMessage): void {
    this.push(client, message)
  }

  private push(client: ClientState, message: ServerMessage): void {
    if (client.socket.destroyed) return
    try {
      client.socket.write(encodeMessage(message))
    } catch {
      client.socket.destroy()
    }
  }

  private clearIdleStop(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }
}

/** 探测 socket 上有没有活着的 daemon：能连上就算活着。 */
export async function probeSocket(path: string, timeoutMs = 2_000): Promise<boolean> {
  return (await askDaemonPid(path, timeoutMs)) !== null
}

/**
 * 连上 socket 问一次 `daemon.info`，拿到对端的 pid。
 *
 * 比单纯「能不能连上」可靠：探测超时只说明慢，不能说明死；拿到 pid 才能区分
 * 「自己」和「另一个 daemon」。返回 null 表示对方不在或没回话。
 */
export async function askDaemonPid(path: string, timeoutMs = 2_000): Promise<number | null> {
  return new Promise((resolve) => {
    const probe = net.connect(path)
    let buffer = ''
    let settled = false
    const done = (pid: number | null): void => {
      if (settled) return
      settled = true
      probe.removeAllListeners()
      probe.destroy()
      resolve(pid)
    }
    probe.setEncoding('utf8')
    probe.once('connect', () => {
      probe.write(`${JSON.stringify({ id: 1, method: 'daemon.info' })}\n`)
    })
    probe.on('data', (chunk: string) => {
      buffer += chunk
      const index = buffer.indexOf('\n')
      if (index < 0) return
      try {
        const message = JSON.parse(buffer.slice(0, index)) as { ok?: boolean; result?: { pid?: unknown } }
        const pid = message.ok === true ? message.result?.pid : undefined
        done(typeof pid === 'number' ? pid : null)
      } catch {
        done(null)
      }
    })
    probe.once('error', () => done(null))
    probe.setTimeout(timeoutMs, () => done(null))
  })
}

function isAddressInUse(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'EADDRINUSE'
}

function str(value: unknown): string {
  if (typeof value !== 'string' || value === '') throw new Error('缺少字符串参数')
  return value
}

function optionalStr(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
