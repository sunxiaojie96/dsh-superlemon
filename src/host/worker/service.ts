/**
 * Worker 调度：发现定义、按 cron 运行、记录结果，并提供手动运行与创建。
 *
 * 与脚本任务（job）的区别：Worker 跑在宿主进程里的一次性 agent，
 * 结果由 lemon_work_worker_report 工具或最后一轮回复给出，不经过子进程与退出码。
 */

import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { parseDocument } from 'yaml'

import {
  SELF_WAKE_EXPIRES_DEFAULT_SECONDS,
  SELF_WAKE_MAX_SECONDS,
  SELF_WAKE_MIN_SECONDS,
  type JobDoneCondition,
  type RunTrigger,
  type TriggerKind,
} from '../../shared/trigger.ts'
import {
  WORKER_AVATAR_MAX_BYTES,
  WORKER_AVATAR_SVG_MAX_BYTES,
  WORKER_TASK_INPUT_LIMIT,
  type WorkerAgentPresetOption,
  type WorkerAvatarExtension,
  type WorkerAvatarResult,
} from '../../shared/worker.ts'
import type {
  WorkerCheckProblem,
  WorkerCheckReport,
  WorkerConfigPatch,
  WorkerConversationInput,
  WorkerCreateInput,
  WorkerCreateResult,
  WorkerDefinitionResult,
  WorkerDeleteResult,
  WorkerDeliverable,
  WorkerDeliverableFile,
  WorkerDeliverableRun,
  WorkerDeliverablesResult,
  WorkerLatestAction,
  WorkerOutcome,
  WorkerProcessResult,
  WorkerRow,
  WorkerRunRecord,
  WorkerRunResult,
  WorkerRunsResult,
  WorkerSelfWakeView,
  WorkerStopResult,
  WorkerStatus,
  WorkerWakeRequest,
} from '../../shared/worker.ts'
import { DEFAULT_MEMORY_DIR } from '../memory/layout.ts'
import { markStateBroken, readStateFile, writeStateFile } from '../state-file.ts'
import { conversationFromInput, parseConversationConfig } from './workers.ts'
import {
  conversationView,
  planConversation,
  settleConversation,
  type WorkerConversationState,
} from './conversation.ts'
import { TriggerEngine, type TriggerStateStore, type TriggerTarget } from '../triggers/engine.ts'
import { minuteKey } from '../triggers/cron.ts'
import { emptyTriggerState, triggerSignature } from '../triggers/registry.ts'
import { normalizeJobDoneOn } from '../triggers/parse.ts'
import { normalizeTriggerState } from '../triggers/state.ts'
import type { SelfWakePlan, SelfWakeWorkerPlan, Trigger, TriggerSignal, TriggerState } from '../triggers/types.ts'
import { nextCronTime, parseCron } from './cron.ts'
import { runWorker, type WorkerConversationRun, type WorkerRunOutcome } from './runner.ts'
import { appendRunRecord, limitRunText, readRunRecords, runsFile } from './runs.ts'
import { triggerDetailOf, type WorkerTriggerDetail } from './trigger-detail.ts'
import { collectProcessSteps, type TraceEvent } from './trace.ts'
import {
  findWorker,
  isValidWorkerName,
  loadWorkspaceWorkers,
  workerDirs,
  workersDir,
  workerSpaceDir,
  type WorkerDefinition,
  type WorkerWakeNotice,
} from './workers.ts'

/** Worker 独立模块的配置（不依赖 watchdog）。 */
export interface WorkerPluginConfig {
  enabled: boolean
}

export interface WorkerWorkspaceEntity {
  readonly id: string
  readonly path?: string
}

/** 宿主工作区注册表里删除记录所需的最小接口。 */
export interface WorkerWorkspaceRegistry {
  resolveByPath?(path: string): Promise<WorkerWorkspaceEntity | undefined> | WorkerWorkspaceEntity | undefined
  /** 0.4：同一主目录可能被多个工作区记录引用，删除 Worker 时要一并清理。 */
  findByMainDirectory?(path: string): Promise<readonly WorkerWorkspaceEntity[]> | readonly WorkerWorkspaceEntity[]
  delete?(id: string): Promise<unknown>
  /** 归档是注册表级状态；只用于判断会话还能不能复用。 */
  readonly archivedSessionIds?: readonly string[]
}

export interface WorkerServiceOptions {
  workspaces: () => string[]
  memoryDir?: string
  config: WorkerPluginConfig
  /** 可选：用于删除 Worker 对应的 DSH 工作区记录；测试可传假实现。 */
  workspaceRegistry?: (() => WorkerWorkspaceRegistry | undefined) | undefined
  /**
   * 是否由当前宿主负责定时调度。worker 每次运行都是一次真实 agent 会话，
   * 多宿主同时开跑会重复花模型调用、写同一批文件；后台调度进程会给每个宿主
   * 分配领导权，只有 leader 的 tick 才真的调度。手动运行不受这个限制。
   */
  isLeader?: (() => boolean) | undefined
  /** 工作区级启用开关；缺省视为全部允许，方便只测 Worker 本身的既有用例。 */
  isWorkspaceEnabled?: ((workspace: string) => boolean) | undefined
}

interface WorkerStateEntry {
  lastRunAt: string | null
  lastRunId: string | null
  lastTrigger: RunTrigger | null
  lastSessionId: string | null
  lastOutcome: WorkerOutcome | null
  lastNote: string | null
  lastDurationMs: number | null
  lastMinute: string | null
  trigger: TriggerState | null
  conversation: WorkerConversationState | null
  active: {
    runId: string
    startedAt: string
    sessionId?: string
    conversationMode?: 'new' | 'reuse'
    freshOnFailure?: boolean
    triggerAfter?: string
    triggerOn?: string
  } | null
  daily: { date: string; count: number }
}

interface WorkerTargetData {
  readonly worker: WorkerDefinition
}

interface SessionQueryFace {
  readSession(sessionId: string): Promise<{ events?: readonly TraceEvent[] }>
}

interface WorkerState {
  schema: 1
  workers: Record<string, WorkerStateEntry>
}

const TICK_MS = 20_000
const DEFAULT_TIMEOUT = 30
const INTERRUPTED_NOTE = '宿主重启时这次运行还没结束，结果未知'

export class WorkerService {
  private readonly ctx: Context
  private readonly workspaces: () => string[]
  private readonly memoryDir: string
  private readonly config: WorkerPluginConfig
  private readonly workspaceRegistry: (() => WorkerWorkspaceRegistry | undefined) | undefined
  private readonly isLeader: (() => boolean) | undefined
  private readonly isWorkspaceEnabled: (workspace: string) => boolean
  private timer: NodeJS.Timeout | null = null
  private started = false
  private readonly running = new Map<string, Promise<WorkerRunRecord>>()
  /** 运行中 Worker 的最新动作；只放内存，状态接口读取时带出。 */
  private readonly latestActions = new Map<string, WorkerLatestAction>()
  /** 运行中的取消句柄；stop() 用它打断本轮。 */
  private readonly cancelers = new Map<string, AbortController>()
  private readonly deleting = new Set<string>()
  private workers: WorkerDefinition[] = []
  private state: WorkerState = { schema: 1, workers: {} }
  /** 已经读过 state.json 的工作区：状态按工作区懒加载，每个只读一次。 */
  private readonly loaded = new Set<string>()
  /** 在内存里删掉、但磁盘上可能还在的条目；下次写盘时跳过。 */
  private readonly removed = new Set<string>()
  private lastLoadedAt = 0
  private readonly engine: TriggerEngine<WorkerTargetData>

  constructor(ctx: Context, options: WorkerServiceOptions) {
    this.ctx = ctx
    this.workspaces = options.workspaces
    this.memoryDir = options.memoryDir ?? DEFAULT_MEMORY_DIR
    this.config = options.config
    this.workspaceRegistry = options.workspaceRegistry
    this.isLeader = options.isLeader
    this.isWorkspaceEnabled = options.isWorkspaceEnabled ?? (() => true)
    this.engine = new TriggerEngine<WorkerTargetData>({
      // Worker 的旧行为是启动后当前分钟到点就跑；Watchdog 才跳过当前分钟。
      primeOnEnsure: (target) => target.trigger.kind !== 'cron',
      canStart: (target, now) => this.canStartWorker(target, now),
      start: (target, signal) => this.startWorkerTrigger(target, signal),
    })
  }

  start(): void {
    if (!this.config.enabled || this.started) return
    this.started = true
    this.reconcile()
    this.tick()
    this.timer = setInterval(() => this.tick(), TICK_MS)
    this.timer.unref?.()
  }

  stop(): void {
    this.started = false
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  /** 重新读盘；返回当前可见的 Worker。 */
  reload(): WorkerDefinition[] {
    const next: WorkerDefinition[] = []
    for (const workspace of this.workspaces()) {
      // 工作区可能是插件启动之后才打开的，看到它就顺手把它的状态读进来。
      this.ensureLoaded(workspace)
      try {
        next.push(...loadWorkspaceWorkers(workspace, this.memoryDir))
      } catch {
        // 单个工作区坏了不影响其它工作区。
      }
    }
    this.workers = next
    this.lastLoadedAt = Date.now()
    return next
  }

  list(): WorkerRow[] {
    if (Date.now() - this.lastLoadedAt > 5_000) this.reload()
    return this.workers.map((worker) => this.rowOf(worker))
  }

  /** 供只读工具校验显式工作区：只认当前启用的注册工作区，不把未知或停用的路径当成空工作区。 */
  hasWorkspace(workspace: string): boolean {
    return this.workspaces().includes(workspace)
  }

  /**
   * 检查定义和最近的运行记录：定义问题会一直留着，运行问题下一次成功运行就消失。
   * 运行问题只读最近几条记录，够判断“最近一次失败/连续失败/会话被占用”。
   */
  check(): WorkerCheckReport {
    const workers = this.reload()
    const problems: WorkerCheckReport['problems'] = []
    let ok = 0
    for (const worker of workers) {
      const issues: WorkerCheckProblem[] = [
        ...worker.problems.map((message) => ({ kind: 'config' as const, message })),
        ...runProblems(worker.directory),
      ]
      if (issues.length === 0) ok += 1
      else problems.push({ workspace: worker.workspace, name: worker.name, problems: issues })
    }
    return { total: workers.length, ok, problems }
  }

  status(): WorkerStatus {
    const rows = this.list()
    return {
      enabled: this.config.enabled,
      started: this.started,
      workers: rows.length,
      problems: rows.filter((row) => row.problems.length > 0).length,
      running: rows.filter((row) => row.running).map((row) => ({
        name: row.name,
        workspace: row.workspace,
        startedAt: this.state.workers[keyOf(row.workspace, row.name)]?.active?.startedAt ?? '',
        latestAction: this.latestActions.get(keyOf(row.workspace, row.name)) ?? null,
      })),
    }
  }

  /** 面板可选的 Agent 预设：读宿主当前挂载的预设清单。 */
  async presets(): Promise<WorkerAgentPresetOption[]> {
    let registry: { list?: () => Promise<readonly WorkerAgentPresetOption[]> } | undefined
    try {
      registry = this.ctx.get('agentPresets') as
        | { list?: () => Promise<readonly WorkerAgentPresetOption[]> }
        | undefined
    } catch {
      registry = undefined
    }
    if (registry?.list === undefined) throw new Error('agentPresets 服务还没就绪')
    const rows = await registry.list()
    return rows.map((row) => ({
      id: row.id,
      ...(row.name === undefined ? {} : { name: row.name }),
      ...(row.description === undefined ? {} : { description: row.description }),
      ...(row.broken === undefined ? {} : { broken: row.broken }),
    }))
  }

  /** 手动运行一次；task 非空时替换本次的 task.md 默认任务。 */
  async run(name: string, workspace?: string, task = ''): Promise<WorkerRunResult> {
    const taskInput = normalizeTaskInput(task)
    if (workspace !== undefined && workspace !== '') this.assertWorkspaceEnabled(workspace)
    const workers = this.reload()
    const worker = findWorker(workers, name, workspace)
    if (worker === undefined) throw new Error(`没有名为 ${name} 的 Worker`)
    if (!worker.enabled) throw new Error(`Worker ${name} 在 worker.yml 里被停用了`)
    if (worker.problems.length > 0) throw new Error(`Worker ${name} 的配置有问题：${worker.problems.join('；')}`)
    return this.runWorkerNow(worker, 'manual', taskInput)
  }

  /** 停止正在运行的 Worker：打断本轮，运行记录落 canceled。 */
  async stopRun(name: string, workspace?: string): Promise<WorkerStopResult> {
    const worker = this.findActiveWorker(name, workspace)
    if (worker === undefined) throw new Error(`没有名为 ${name} 的 Worker`)
    const key = keyOf(worker.workspace, worker.name)
    if (this.deleting.has(key)) throw new Error(`Worker ${worker.name} 正在删除`)
    const controller = this.cancelers.get(key)
    if (controller === undefined) throw new Error(`Worker ${worker.name} 没有在运行`)
    const runId = this.entryOf(key).active?.runId ?? null
    controller.abort()
    return { name: worker.name, runId }
  }

  /**
   * 工作区停用：不再列出它的 Worker，并打断其中仍在运行的实例。
   * 真正的收尾仍走 finishRun，运行记录会以 canceled 落盘并保留原因。
   */
  cancelWorkspace(workspace: string, note = '所属工作区已停用'): number {
    let canceled = 0
    for (const [key, controller] of this.cancelers) {
      if (workspaceOf(key) !== workspace) continue
      controller.abort(note)
      canceled += 1
    }
    this.reload()
    return canceled
  }

  /** 读某个 Worker 最近的运行记录（runs.jsonl，最近的在前）。 */
  runs(name: string, workspace?: string, limit = 20): WorkerRunsResult {
    const worker = this.findActiveWorker(name, workspace)
    if (worker === undefined) throw new Error(`没有名为 ${name} 的 Worker`)
    const safeLimit = Math.min(Math.max(1, Math.trunc(limit)), 100)
    return readRunRecords(worker.directory, safeLimit)
  }

  /**
   * 读取某次运行的执行过程（回复与工具调用步骤）。
   *
   * 有回合序号的记录按 [seqStart, seqEnd) 精确切片；旧记录按运行时间近似定位。
   * 会话日志通过 DSH 的 sessionQuery 服务读取，不会让已结束的会话变活或占用写句柄。
   */
  async process(name: string, workspace: string | undefined, runId: string): Promise<WorkerProcessResult> {
    const worker = this.findActiveWorker(name, workspace)
    if (worker === undefined) throw new Error(`没有名为 ${name} 的 Worker`)
    const record = readRunRecords(worker.directory, 100_000).runs.find((item) => item.runId === runId)
    if (record === undefined) throw new Error(`找不到运行记录 ${runId}`)
    if (record.sessionId === '') throw new Error('这次运行没有会话记录，无法查看执行过程')
    const query = this.ctx.get('sessionQuery') as SessionQueryFace | undefined
    if (query === undefined || typeof query.readSession !== 'function') {
      throw new Error('当前宿主没有会话查询服务，无法读取执行过程')
    }
    let snapshot: { events?: readonly TraceEvent[] }
    try {
      snapshot = await query.readSession(record.sessionId)
    } catch (error) {
      throw new Error(`读取会话 ${record.sessionId} 失败：${error instanceof Error ? error.message : String(error)}`)
    }
    const events = Array.isArray(snapshot.events) ? snapshot.events : []
    const seqStart = record.seqStart
    const seqEnd = record.seqEnd
    if (
      typeof seqStart === 'number'
      && typeof seqEnd === 'number'
      && Number.isFinite(seqStart)
      && Number.isFinite(seqEnd)
      && seqEnd >= seqStart
    ) {
      const selected = events.filter(
        (event) => typeof event.seq === 'number' && event.seq >= seqStart && event.seq < seqEnd,
      )
      const collected = collectProcessSteps(selected)
      return {
        sessionId: record.sessionId,
        mode: 'exact',
        steps: collected.steps,
        total: collected.total,
        truncated: collected.truncated,
        ...(collected.total === 0 ? { note: '这次运行没有可展示的执行步骤' } : {}),
      }
    }
    const endMs = Date.parse(record.ts)
    if (record.durationMs === null || !Number.isFinite(endMs)) {
      return {
        sessionId: record.sessionId,
        mode: 'time-window',
        steps: [],
        total: 0,
        truncated: false,
        note: '这条记录没有回合序号，也没有可用的运行时长，无法定位执行过程',
      }
    }
    const startMs = endMs - record.durationMs
    const selected = events.filter(
      (event) => typeof event.time === 'number' && event.time >= startMs && event.time <= endMs,
    )
    const collected = collectProcessSteps(selected)
    return {
      sessionId: record.sessionId,
      mode: 'time-window',
      steps: collected.steps,
      total: collected.total,
      truncated: collected.truncated,
      note: collected.total === 0
        ? '这条记录没有回合序号，按运行时间也没有找到可展示的执行步骤'
        : '这条记录没有回合序号，执行步骤按运行时间近似定位',
    }
  }

  /**
   * 设置或取消 self-wake Worker 的下一次唤醒。
   * 只能由 self-wake 类型的 Worker 调用；计划是一个一次性的 pending。
   */
  wake(name: string, workspace?: string, request: WorkerWakeRequest = {}): WorkerRow {
    const worker = this.findActiveWorker(name, workspace)
    if (worker === undefined) throw new Error(`没有名为 ${name} 的 Worker`)
    if (worker.trigger.kind !== 'self-wake') {
      throw new Error(`Worker ${name} 不是 self-wake 触发，不能设置自主唤醒`)
    }
    if (this.deleting.has(keyOf(worker.workspace, worker.name))) {
      throw new Error(`Worker ${name} 正在删除`)
    }

    const key = keyOf(worker.workspace, worker.name)
    const entry = this.entryOf(key)
    if (request.cancel === true) {
      if (request.afterSeconds !== undefined || request.afterWorker !== undefined) {
        throw new Error('cancel 不能和 after_seconds / after_worker 同时使用')
      }
      entry.trigger = emptyTriggerState(triggerSignature(worker.trigger))
      this.save(worker.workspace)
      return this.rowOf(worker)
    }

    const now = new Date()
    const plan = this.buildSelfWakePlan(worker, request, now)
    const signature = triggerSignature(worker.trigger)
    const state = entry.trigger !== null && entry.trigger.signature === signature
      ? entry.trigger
      : emptyTriggerState(signature)
    state.wake = plan
    state.pending = null
    entry.trigger = state
    this.save(worker.workspace)
    return this.rowOf(worker)
  }

  /**
   * 查看当前工作区的交付物。
   *
   * 不传 worker：每个 Worker 取最近一次运行，按时间倒序，limit 限制 Worker 数量；
   * 传 worker：取该 Worker 最近 limit 次运行。只返回路径和元数据，不读文件内容。
   */
  deliverables(options: {
    cwd?: string | undefined
    worker?: string | undefined
    limit?: number | undefined
    workspace?: string | undefined
  } = {}): WorkerDeliverablesResult {
    if (options.workspace !== undefined && options.workspace !== '') this.assertWorkspaceEnabled(options.workspace)
    const workspace = options.workspace ?? this.workspaceForCwd(options.cwd)
    const limit = Math.min(Math.max(1, Math.trunc(options.limit ?? 5)), 20)
    const workers = loadWorkspaceWorkers(workspace, this.memoryDir)
    const selected = options.worker === undefined || options.worker === ''
      ? workers
      : workers.filter((worker) => worker.name === options.worker)
    if (options.worker !== undefined && options.worker !== '' && selected.length === 0) {
      throw new Error(`没有名为 ${options.worker} 的 Worker`)
    }

    const runs: WorkerDeliverableRun[] = []
    for (const worker of selected) {
      // 统计 total 需要比 limit 多读一些；runs.jsonl 最多 200 条。
      const recent = readRunRecords(worker.directory, options.worker === undefined || options.worker === '' ? 1 : 100)
      for (const record of recent.runs) {
        runs.push({
          worker: worker.name,
          ts: record.ts,
          outcome: record.outcome,
          summary: record.text,
          deliverables: (record.deliverables ?? []).map(describeDeliverable),
        })
      }
    }
    runs.sort((left, right) => right.ts.localeCompare(left.ts))
    return {
      workspace,
      runs: runs.slice(0, limit),
      total: runs.length,
    }
  }

  /** 读取 Worker 的定义文件（默认 Worker.md），只读展示。 */
  definition(name: string, workspace?: string): WorkerDefinitionResult {
    const worker = this.findActiveWorker(name, workspace)
    if (worker === undefined) throw new Error(`没有名为 ${name} 的 Worker`)
    try {
      return {
        file: worker.systemPromptFile,
        content: readFileSync(join(worker.directory, worker.systemPromptFile), 'utf8'),
      }
    } catch (error) {
      throw new Error(
        `读取定义文件 ${worker.systemPromptFile} 失败：${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  /** 读取 Worker 目录里的文件头像；只在 avatarFile 存在时调用。 */
  avatar(name: string, workspace?: string): WorkerAvatarResult {
    const worker = this.findActiveWorker(name, workspace)
    if (worker === undefined) throw new Error(`没有名为 ${name} 的 Worker`)
    const file = worker.avatarFile
    if (file === null) throw new Error(`Worker ${name} 没有文件头像`)
    const path = join(worker.directory, `worker.${file.ext}`)
    const stat = lstatSync(path)
    if (!stat.isFile()) throw new Error('头像文件不是普通文件')
    const limit = file.mime === 'image/svg+xml' ? WORKER_AVATAR_SVG_MAX_BYTES : WORKER_AVATAR_MAX_BYTES
    if (stat.size > limit) throw new Error('头像文件过大，无法读取')
    const data = readFileSync(path)
    return {
      dataUrl: `data:${file.mime};base64,${data.toString('base64')}`,
      mime: file.mime,
      version: file.version,
    }
  }

  /** 上传头像：校验后原子写入 worker.<ext>，并清掉其它格式的旧头像。 */
  uploadAvatar(name: string, workspace: string | undefined, dataUrl: string): WorkerRow {
    const worker = this.findActiveWorker(name, workspace)
    if (worker === undefined) throw new Error(`没有名为 ${name} 的 Worker`)
    const parsed = parseAvatarDataUrl(dataUrl)
    const target = join(worker.directory, `worker.${parsed.ext}`)
    const temp = join(worker.directory, `.worker-${process.pid}.tmp`)
    writeFileSync(temp, parsed.bytes, { mode: 0o600 })
    try {
      renameSync(temp, target)
    } finally {
      try {
        if (existsSync(temp)) unlinkSync(temp)
      } catch {
        // 临时文件清理失败不掩盖主错误。
      }
    }
    removeAvatarFiles(worker.directory, parsed.ext)
    this.reload()
    const updated = this.findActiveWorker(name, worker.workspace)
    if (updated === undefined) throw new Error(`上传后加载不到 Worker ${name}`)
    return this.rowOf(updated)
  }

  /** 恢复默认：删掉文件头像；没有文件头像时界面显示 Bot 图标。 */
  resetAvatar(name: string, workspace?: string): WorkerRow {
    const worker = this.findActiveWorker(name, workspace)
    if (worker === undefined) throw new Error(`没有名为 ${name} 的 Worker`)
    removeAvatarFiles(worker.directory)
    this.reload()
    const updated = this.findActiveWorker(name, worker.workspace)
    if (updated === undefined) throw new Error(`恢复后加载不到 Worker ${name}`)
    return this.rowOf(updated)
  }

  /** 从调用方 cwd 找当前工作区；cwd 不在任何工作区内时退回“只有一个工作区”的规则。 */
  private workspaceForCwd(cwd: string | undefined): string {
    const list = this.workspaces()
    if (cwd !== undefined && cwd !== '') {
      const target = resolve(cwd)
      const matched = list
        .map((workspace) => ({ workspace, path: resolve(workspace) }))
        .filter(({ path }) => target === path || target.startsWith(`${path}${sep}`))
        .sort((left, right) => right.path.length - left.path.length)[0]
      if (matched !== undefined) return matched.workspace
    }
    return this.pickWorkspace()
  }

  /** 创建 Worker 目录与最小可用文件。 */
  create(input: WorkerCreateInput): WorkerCreateResult {
    const name = input.name.trim()
    if (!isValidWorkerName(name)) throw new Error('Worker 名字只能包含字母、数字、点、下划线和短横线')
    const workspace = this.pickWorkspace(input.workspace)
    const trigger = input.trigger ?? 'cron'
    if (trigger !== 'cron' && trigger !== 'file-change' && trigger !== 'worker-done' && trigger !== 'job-done' && trigger !== 'self-wake') {
      throw new Error('trigger 只能是 cron / file-change / worker-done / job-done / self-wake')
    }
    if (input.initialWake !== undefined && trigger !== 'self-wake') {
      throw new Error('initial_wake 只用于 self-wake 触发')
    }
    const schedule = trigger === 'cron' ? input.schedule?.trim() ?? '' : ''
    if (schedule !== '') parseCron(schedule)
    const workerDone = trigger === 'worker-done' ? normalizeWorkerDone(input) : null
    const jobDone = trigger === 'job-done' ? normalizeJobDone(input) : null
    const watch = trigger === 'file-change' ? normalizeWatch(input) : null
    const timeout = input.timeoutMinutes ?? DEFAULT_TIMEOUT
    if (!Number.isInteger(timeout) || timeout < 1 || timeout > 1440) throw new Error('timeout_minutes 必须是 1-1440 的整数')
    const memory = input.memory ?? 'read'
    if (memory !== 'read' && memory !== 'readwrite' && memory !== 'off') throw new Error('memory 只能是 read / readwrite / off')
    const conversation = conversationFromInput(input.conversation)

    const directory = join(workersDir(workspace, this.memoryDir), name)
    if (existsSync(directory)) throw new Error(`Worker ${name} 已存在：${directory}`)
    mkdirSync(directory, { recursive: true })
    try {
      const yml = workerTemplate({
        name,
        description: input.description?.trim() ?? '',
        trigger,
        schedule,
        workerDone,
        jobDone,
        watch,
        conversation,
        timeout,
        memory,
        space: input.space ?? 'autonomous',
      })
      const ymlPath = join(directory, 'worker.yml')
      writeFileSync(ymlPath, yml)
      writeFileSync(join(directory, 'Worker.md'), workerPromptTemplate(name, trigger))
      writeFileSync(join(directory, 'task.md'), workerTaskTemplate(name))
      mkdirSync(join(directory, 'skills'), { recursive: true })
      if ((input.space ?? 'autonomous') === 'autonomous') mkdirSync(join(directory, 'workspace'), { recursive: true })

      const created = loadWorkspaceWorkers(workspace, this.memoryDir).find((item) => item.name === name)
      if (created === undefined) throw new Error('创建后加载不到这个 Worker')
      if (created.problems.length > 0) throw new Error(`创建校验失败：${created.problems.join('；')}`)
      this.reload()
      const row = input.initialWake === undefined
        ? this.rowOf(created)
        : this.wake(name, workspace, input.initialWake)
      return {
        workspace,
        directory,
        yml: ymlPath,
        task: join(directory, 'task.md'),
        trigger: created.trigger.kind,
        nextRunAt: row.nextRunAt,
      }
    } catch (error) {
      try {
        rmSyncRecursive(directory)
      } catch {
        // 回滚失败就留下半成品，让用户看到并手动删。
      }
      throw error
    }
  }

  /**
   * 删除 Worker：先删对应的工作区记录，再删整个定义目录，最后清掉调度状态。
   * 会话记录保留（DSH 删工作区后这些会话会显示在「未分组」里）。
   */
  async remove(name: string, workspace?: string): Promise<WorkerDeleteResult> {
    const worker = this.findActiveWorker(name, workspace)
    if (worker === undefined) throw new Error(`没有名为 ${name} 的 Worker`)
    const key = keyOf(worker.workspace, worker.name)
    if (this.running.has(key)) throw new Error(`Worker ${name} 正在运行，先停止再删除`)
    if (this.deleting.has(key)) throw new Error(`Worker ${name} 正在删除`)
    this.deleting.add(key)
    try {
      // project 空间的“运行目录”是整个项目工作区；删除 Worker 绝不能连带删项目 workspace。
      const workspaceDeleted = worker.space === 'autonomous'
        ? await this.deleteWorkspaceRecord(workerSpaceDir(worker), worker.directory)
        : false
      rmSyncRecursive(worker.directory)
      delete this.state.workers[key]
      this.removed.add(key)
      this.save(worker.workspace)
      this.reload()
      return {
        workspace: worker.workspace,
        name: worker.name,
        directory: worker.directory,
        workspaceDeleted,
      }
    } finally {
      this.deleting.delete(key)
    }
  }

  /** 只改传入的字段，保留 worker.yml 里其它键和注释。 */
  async update(name: string, patch: WorkerConfigPatch, workspace?: string): Promise<WorkerRow> {
    const worker = this.findActiveWorker(name, workspace)
    if (worker === undefined) throw new Error(`没有名为 ${name} 的 Worker`)
    const key = keyOf(worker.workspace, worker.name)
    if (this.running.has(key)) throw new Error(`Worker ${name} 正在运行，先等它结束`)
    if (this.deleting.has(key)) throw new Error(`Worker ${name} 正在删除`)

    const path = join(worker.directory, 'worker.yml')
    const doc = parseDocument(readFileSync(path, 'utf8'))
    if (doc.errors.length > 0) throw new Error(`worker.yml 解析失败：${doc.errors[0]?.message ?? ''}`)

    if (patch.avatar !== undefined) {
      if (typeof patch.avatar !== 'string' || patch.avatar.length > 120) throw new Error('avatar 必须是不超过 120 字的字符串')
      if (patch.avatar === '') doc.delete('avatar')
      else doc.set('avatar', patch.avatar)
    }
    if (patch.description !== undefined) {
      if (typeof patch.description !== 'string') throw new Error('description 必须是字符串')
      doc.set('description', patch.description.trim())
    }
    if (patch.enabled !== undefined) {
      if (typeof patch.enabled !== 'boolean') throw new Error('enabled 必须是布尔值')
      doc.set('enabled', patch.enabled)
    }
    if (patch.schedule !== undefined) {
      if (typeof patch.schedule !== 'string') throw new Error('schedule 必须是字符串')
      const schedule = patch.schedule.trim()
      if (schedule !== '') {
        try {
          parseCron(schedule)
        } catch (error) {
          throw new Error(`schedule 不是合法的 cron：${error instanceof Error ? error.message : String(error)}`)
        }
      }
      doc.set('schedule', schedule)
    }
    if (patch.timeoutMinutes !== undefined) {
      if (!Number.isInteger(patch.timeoutMinutes) || patch.timeoutMinutes < 1 || patch.timeoutMinutes > 1440) {
        throw new Error('timeoutMinutes 必须是 1-1440 的整数')
      }
      doc.set('timeout_minutes', patch.timeoutMinutes)
    }
    if (patch.maxRunsPerDay !== undefined) {
      if (!Number.isInteger(patch.maxRunsPerDay) || patch.maxRunsPerDay < 0 || patch.maxRunsPerDay > 1440) {
        throw new Error('maxRunsPerDay 必须是 0-1440 的整数')
      }
      doc.set('max_runs_per_day', patch.maxRunsPerDay)
    }
    if (patch.conversation !== undefined) {
      const conversation = conversationFromInput(patch.conversation, worker.conversation)
      doc.set('conversation', {
        reuse: conversation.reuse,
        max_age_hours: conversation.maxAgeHours,
        max_runs: conversation.maxRuns,
        on_failure: conversation.onFailure,
      })
    }
    if (patch.space !== undefined) {
      if (patch.space !== 'autonomous' && patch.space !== 'project') throw new Error('space 只能是 autonomous / project')
      doc.set('space', patch.space)
    }
    if (patch.sessionWorkspace !== undefined) {
      if (patch.sessionWorkspace !== 'auto' && patch.sessionWorkspace !== 'none') {
        throw new Error('session_workspace 只能是 auto / none')
      }
      doc.set('session_workspace', patch.sessionWorkspace)
    }
    if (patch.sessionWorkspaceName !== undefined) {
      if (typeof patch.sessionWorkspaceName !== 'string') throw new Error('sessionWorkspaceName 必须是字符串')
      const wsName = patch.sessionWorkspaceName.trim()
      if (wsName === '') doc.delete('session_workspace_name')
      else doc.set('session_workspace_name', wsName)
    }
    if (patch.memory !== undefined) {
      if (patch.memory !== 'read' && patch.memory !== 'readwrite' && patch.memory !== 'off') {
        throw new Error('memory 只能是 read / readwrite / off')
      }
      doc.set('memory', patch.memory)
    }
    if (patch.permission !== undefined) {
      if (patch.permission !== 'read-only' && patch.permission !== 'workspace-write' && patch.permission !== 'danger-full-access') {
        throw new Error('permission 只能是 read-only / workspace-write / danger-full-access')
      }
      doc.set('permission', patch.permission)
    }
    if (patch.agentPreset !== undefined) {
      if (typeof patch.agentPreset !== 'string') throw new Error('agentPreset 必须是字符串')
      const preset = patch.agentPreset.trim()
      if (preset === '') doc.delete('agent_preset')
      else doc.set('agent_preset', preset)
    }
    if (patch.model !== undefined) {
      if (patch.model === null) {
        doc.delete('model')
      } else {
        const provider = typeof patch.model.provider === 'string' ? patch.model.provider.trim() : ''
        const model = typeof patch.model.model === 'string' ? patch.model.model.trim() : ''
        if (provider === '' || model === '') throw new Error('model 需要同时提供 provider 和 model')
        doc.set('model', { provider, model })
      }
    }

    writeFileSync(path, doc.toString())
    // 选择新的内置头像相当于替换头像：清掉旧的文件头像，否则文件头像会继续盖过它。
    if (patch.avatar !== undefined && patch.avatar !== worker.avatar) {
      removeAvatarFiles(worker.directory)
    }
    this.reload()
    const updated = findWorker(this.workers, name, worker.workspace)
    if (updated === undefined) throw new Error('保存后加载不到这个 Worker')
    return this.rowOf(updated)
  }

  private async deleteWorkspaceRecord(path: string, workerDirectory: string): Promise<boolean> {
    // 用 realpath 防住“Worker 目录/workspace 是符号链接”绕过前缀检查。
    const root = realpathSync(resolve(workerDirectory))
    let target: string
    try {
      target = realpathSync(resolve(path))
    } catch {
      return false
    }
    if (target === root || !target.startsWith(`${root}${sep}`)) return false
    const registry = this.workspaceRegistry?.()
    if (registry === undefined) return false
    const deleteWorkspace = registry.delete?.bind(registry)
    if (deleteWorkspace === undefined) return false
    let entities: readonly WorkerWorkspaceEntity[] = []
    const findByMainDirectory = registry.findByMainDirectory?.bind(registry)
    if (findByMainDirectory !== undefined) {
      entities = await findByMainDirectory(target)
    } else {
      const resolveByPath = registry.resolveByPath?.bind(registry)
      if (resolveByPath === undefined) return false
      const entity = await resolveByPath(path)
      if (entity !== undefined) entities = [entity]
    }
    if (entities.length === 0) return false
    for (const entity of entities) await deleteWorkspace(entity.id)
    return true
  }

  private rowOf(worker: WorkerDefinition): WorkerRow {
    const state = this.state.workers[keyOf(worker.workspace, worker.name)]
    const last = state === undefined || state.lastOutcome === null
      ? this.lastRunFromLog(worker)
      : {
          lastRunAt: state.lastRunAt,
          lastOutcome: state.lastOutcome,
          lastNote: state.lastNote,
          lastDurationMs: state.lastDurationMs,
        }
    return {
      workspace: worker.workspace,
      name: worker.name,
      description: worker.description,
      avatar: worker.avatar,
      avatarFile: worker.avatarFile,
      trigger: worker.trigger.kind,
      schedule: worker.schedule,
      workerDone: worker.trigger.kind === 'worker-done'
        ? { after: worker.trigger.rawAfter, on: worker.trigger.on }
        : null,
      jobDone: worker.trigger.kind === 'job-done'
        ? { after: worker.trigger.rawAfter, on: [...worker.trigger.on] }
        : null,
      fileChange: worker.trigger.kind === 'file-change'
        ? {
            path: worker.trigger.watch.rawPath,
            recursive: worker.trigger.watch.recursive,
            patterns: worker.trigger.watch.patterns,
            ignore: worker.trigger.watch.ignore,
            settleSeconds: worker.trigger.watch.settleSeconds,
          }
        : null,
      selfWake: this.selfWakeView(worker),
      conversation: conversationView(worker.conversation, state?.conversation ?? null, new Date()),
      enabled: worker.enabled,
      runnable: worker.enabled && worker.problems.length === 0 && triggerRunnable(worker),
      problems: [
        ...worker.problems,
        ...runProblems(worker.directory).map((problem) => problem.message),
      ],
      space: worker.space,
      sessionWorkspace: worker.sessionWorkspace,
      sessionWorkspaceName: worker.sessionWorkspaceName,
      permission: worker.permission,
      memory: worker.memoryMode,
      timeoutMinutes: worker.timeoutMinutes,
      maxRunsPerDay: worker.maxRunsPerDay,
      agentPreset: worker.agentPreset,
      model: worker.model.provider !== undefined && worker.model.model !== undefined
        ? { provider: worker.model.provider, model: worker.model.model }
        : null,
      nextRunAt: worker.trigger.kind === 'cron' && worker.cron !== null
        ? toIso(nextCronTime(worker.cron, new Date()))
        : worker.trigger.kind === 'self-wake' && state?.trigger?.wake?.mode === 'delay'
          ? state.trigger.wake.at
          : null,
      lastRunAt: last.lastRunAt,
      lastOutcome: last.lastOutcome,
      lastNote: last.lastNote,
      lastDurationMs: last.lastDurationMs,
      running: this.running.has(keyOf(worker.workspace, worker.name)),
    }
  }

  private selfWakeView(worker: WorkerDefinition): WorkerSelfWakeView | null {
    if (worker.trigger.kind !== 'self-wake') return null
    const wake = this.state.workers[keyOf(worker.workspace, worker.name)]?.trigger?.wake
    if (wake === null || wake === undefined) {
      return { mode: 'idle', at: null, after: null, on: null, expiresAt: null, reason: null }
    }
    if (wake.mode === 'delay') {
      return { mode: 'delay', at: wake.at, after: null, on: null, expiresAt: null, reason: wake.reason }
    }
    return {
      mode: 'worker',
      at: null,
      after: wake.after,
      on: wake.on,
      expiresAt: wake.expiresAt,
      reason: wake.reason,
    }
  }

  /**
   * 运行状态只存在 state.json 里；文件丢失（换目录、手工清理）时用 runs.jsonl
   * 最近一条兜底，避免把跑过的 Worker 显示成“未运行”。
   */
  private lastRunFromLog(worker: WorkerDefinition): {
    lastRunAt: string | null
    lastOutcome: WorkerOutcome | null
    lastNote: string | null
    lastDurationMs: number | null
  } {
    const record = readRunRecords(worker.directory, 1).runs[0]
    if (record === undefined) {
      return { lastRunAt: null, lastOutcome: null, lastNote: null, lastDurationMs: null }
    }
    const endedAt = Date.parse(record.ts)
    const startedAt = record.durationMs !== null && Number.isFinite(endedAt)
      ? new Date(endedAt - record.durationMs).toISOString()
      : record.ts
    return {
      lastRunAt: startedAt,
      lastOutcome: record.outcome,
      lastNote: record.note === '' ? null : record.note,
      lastDurationMs: record.durationMs,
    }
  }

  private tick(): void {
    if (!this.started) return
    // 非 leader 连 prepare 都不做：prepare 会推进已消费的触发状态并写回 state.json，
    // 两个宿主同时写会把对方的时间线改乱。
    if (this.isLeader !== undefined && !this.isLeader()) return
    try {
      // 设置可能由另一个宿主写入；即使本进程没收到通知，也在下一轮及时收尾。
      for (const [key, controller] of this.cancelers) {
        if (!this.isWorkspaceEnabled(workspaceOf(key))) controller.abort('所属工作区已停用')
      }
      const workers = this.reload()
      const now = new Date()
      const targets = workers.map((worker) => this.targetOf(worker))
      this.engine.prepare(targets, now)
      this.engine.dispatch(targets, now)
    } catch {
      // 单个 tick 失败不影响下一次。
    }
  }

  private targetOf(worker: WorkerDefinition): TriggerTarget<WorkerTargetData> {
    const key = keyOf(worker.workspace, worker.name)
    const store: TriggerStateStore = {
      read: () => this.entryOf(key).trigger,
      write: (state) => {
        this.entryOf(key).trigger = state
      },
      save: () => this.save(worker.workspace),
    }
    return {
      id: worker.name,
      workspace: worker.workspace,
      trigger: worker.trigger,
      enabled: worker.enabled,
      runnable: worker.enabled && worker.problems.length === 0 && triggerRunnable(worker),
      store,
      data: { worker },
    }
  }

  private canStartWorker(target: TriggerTarget<WorkerTargetData>, now: Date): boolean {
    const worker = target.data.worker
    const key = keyOf(worker.workspace, worker.name)
    if (this.running.has(key) || this.deleting.has(key)) return false
    const entry = this.entryOf(key)
    const today = localDate(now)
    const count = entry.daily.date === today ? entry.daily.count : 0
    return worker.maxRunsPerDay <= 0 || count < worker.maxRunsPerDay
  }

  private startWorkerTrigger(target: TriggerTarget<WorkerTargetData>, signal: TriggerSignal): boolean {
    const worker = target.data.worker
    const key = keyOf(worker.workspace, worker.name)
    if (this.running.has(key) || this.deleting.has(key)) return false
    let wakeNotice: WorkerWakeNotice | undefined
    if (signal.kind === 'self-wake' && signal.selfWake !== undefined) {
      wakeNotice = {
        reason: signal.reason ?? '',
        at: signal.at,
        source: signal.selfWake,
        ...(signal.upstreamRunId === undefined ? {} : { upstreamRunId: signal.upstreamRunId }),
      }
    } else if (signal.kind === 'job-done' && signal.job !== undefined) {
      wakeNotice = {
        reason: `上游 job ${signal.job.name} 完成`,
        at: signal.at,
        job: signal.job,
        upstreamRunId: signal.job.runId,
      }
    }
    void this.runWorkerNow(worker, worker.trigger.kind, '', wakeNotice).catch(() => {
      // runWorkerNow 内部已经写运行记录；这里只保证不产生未处理的 rejection。
    })
    return true
  }

  private async runWorkerNow(
    worker: WorkerDefinition,
    trigger: RunTrigger,
    taskInput = '',
    wakeNotice?: WorkerWakeNotice,
  ): Promise<WorkerRunResult> {
    const key = keyOf(worker.workspace, worker.name)
    if (this.running.has(key)) throw new Error(`Worker ${worker.name} 正在运行`)
    if (this.deleting.has(key)) throw new Error(`Worker ${worker.name} 正在删除`)
    const state = this.entryOf(key)
    const runId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    const startedAt = new Date()
    state.lastRunId = runId
    state.lastTrigger = trigger
    state.lastRunAt = startedAt.toISOString()
    state.lastMinute = localMinute(startedAt)
    this.consumeCurrentMinute(worker, startedAt)
    if (state.daily.date !== localDate(startedAt)) state.daily = { date: localDate(startedAt), count: 0 }
    state.daily.count += 1

    const plan = planConversation(worker.conversation, state.conversation, startedAt)
    const archived = plan.action === 'reuse'
      && plan.sessionId !== null
      && this.isArchivedSession(plan.sessionId)
    const conversation: WorkerConversationRun = plan.action === 'reuse' && !archived
      ? { sessionId: plan.sessionId as string, resume: true }
      : {
          sessionId: `worker-${worker.name}-${runId}`,
          resume: false,
          ...(archived ? { fallback: '会话已归档，已新建会话' } : {}),
        }
    if (plan.action === 'reuse' && !archived) {
      const previous = state.conversation as WorkerConversationState
      state.conversation = {
        sessionId: previous.sessionId,
        startedAt: previous.startedAt,
        runs: previous.runs + 1,
      }
    } else {
      state.conversation = {
        sessionId: conversation.sessionId,
        startedAt: startedAt.toISOString(),
        runs: 1,
      }
    }
    const triggerDetail = triggerDetailOf(worker, trigger, wakeNotice)
    state.active = {
      runId,
      startedAt: startedAt.toISOString(),
      sessionId: conversation.sessionId,
      conversationMode: conversation.resume ? 'reuse' : 'new',
      freshOnFailure: worker.conversation.onFailure === 'fresh',
      ...triggerDetail,
    }
    this.save()

    const controller = new AbortController()
    this.cancelers.set(key, controller)
    const task = runWorker(
      this.ctx,
      worker,
      runId,
      taskInput,
      this.memoryDir,
      conversation,
      controller.signal,
      (action) => {
        this.latestActions.set(key, action)
      },
      this,
      wakeNotice,
    )
      .then((outcome) => this.finishRun(worker, runId, trigger, outcome, taskInput, triggerDetail))
      .catch((error: unknown) => {
        const outcome: WorkerRunOutcome = {
          outcome: 'error',
          text: '',
          reply: '',
          reported: false,
          note: error instanceof Error ? error.message : String(error),
          sessionId: conversation.sessionId,
          conversationId: conversation.sessionId,
          conversationMode: conversation.resume ? 'reuse' : 'new',
          durationMs: Date.now() - startedAt.getTime(),
          usage: null,
          model: null,
          deliverables: [],
        }
        return this.finishRun(worker, runId, trigger, outcome, taskInput, triggerDetail)
      })
      .finally(() => {
        this.running.delete(key)
        this.cancelers.delete(key)
        this.latestActions.delete(key)
      })

    this.running.set(key, task)
    return {
      workspace: worker.workspace,
      file: runsFile(worker.directory),
      record: await task,
    }
  }

  private buildSelfWakePlan(worker: WorkerDefinition, request: WorkerWakeRequest, now: Date): SelfWakePlan {
    const reason = normalizeWakeReason(request.reason)
    const hasDelay = request.afterSeconds !== undefined
    const hasWorker = request.afterWorker !== undefined
    if (hasDelay === hasWorker) {
      throw new Error('after_seconds 和 after_worker 必须二选一')
    }

    if (hasDelay) {
      const seconds = request.afterSeconds as number
      if (!Number.isInteger(seconds) || seconds < SELF_WAKE_MIN_SECONDS || seconds > SELF_WAKE_MAX_SECONDS) {
        throw new Error(`after_seconds 必须是 ${SELF_WAKE_MIN_SECONDS}-${SELF_WAKE_MAX_SECONDS} 的整数`)
      }
      return {
        mode: 'delay',
        at: new Date(now.getTime() + seconds * 1_000).toISOString(),
        reason,
      }
    }

    const after = request.afterWorker?.trim() ?? ''
    if (after === '') throw new Error('after_worker 必须是非空字符串')
    if (!isValidWorkerName(after)) throw new Error('after_worker 不是合法的 Worker 名')
    if (after === worker.name) throw new Error('不能等待自己完成')
    const upstream = this.findActiveWorker( after, worker.workspace)
    if (upstream === undefined) throw new Error(`after_worker 找不到上游 Worker：${after}`)

    const expires = request.expiresInSeconds ?? SELF_WAKE_EXPIRES_DEFAULT_SECONDS
    if (!Number.isInteger(expires) || expires < SELF_WAKE_MIN_SECONDS || expires > SELF_WAKE_MAX_SECONDS) {
      throw new Error(`expires_in_seconds 必须是 ${SELF_WAKE_MIN_SECONDS}-${SELF_WAKE_MAX_SECONDS} 的整数`)
    }
    const on = request.on ?? 'success'
    if (on !== 'success' && on !== 'failure' && on !== 'any') {
      throw new Error('on 只能是 success / failure / any')
    }

    const latest = readRunRecords(upstream.directory, 1).runs[0]
    const plan: SelfWakeWorkerPlan = {
      mode: 'worker',
      after,
      on,
      workerDir: upstream.directory,
      baseline: latest?.runId ?? '',
      baselineTs: latest?.ts ?? null,
      setAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + expires * 1_000).toISOString(),
      reason,
    }
    return plan
  }

  /** 手动/当前分钟启动时也算消费掉这一分钟，保持旧 lastMinute 的去重语义。 */
  private consumeCurrentMinute(worker: WorkerDefinition, at: Date): void {
    if (worker.cron === null) return
    const entry = this.entryOf(keyOf(worker.workspace, worker.name))
    const trigger = workerTrigger(worker)
    const signature = triggerSignature(trigger)
    const state = entry.trigger !== null && entry.trigger.signature === signature
      ? entry.trigger
      : emptyTriggerState(signature)
    state.delivered = minuteKey(at)
    state.deliveredAt = at.toISOString()
    state.pending = null
    entry.trigger = state
  }

  /** 运行收尾：更新调度状态，并把这次运行写进 Worker 目录的 runs.jsonl。 */
  private finishRun(
    worker: WorkerDefinition,
    runId: string,
    trigger: RunTrigger,
    outcome: WorkerRunOutcome,
    input: string,
    triggerDetail: WorkerTriggerDetail = {},
  ): WorkerRunRecord {
    const state = this.entryOf(keyOf(worker.workspace, worker.name))
    const startedAt = state.active?.startedAt ?? new Date().toISOString()
    const failed = outcome.outcome === 'failure'
      || outcome.outcome === 'timeout'
      || outcome.outcome === 'error'
      || outcome.outcome === 'interrupted'
    state.conversation = settleConversation(worker.conversation, state.conversation, startedAt, {
      sessionId: outcome.sessionId,
      mode: outcome.conversationMode,
      failed,
    })
    const text = limitRunText(outcome.text)
    const reply = limitRunText(outcome.reply)
    const note = limitRunText(outcome.note)
    state.lastOutcome = outcome.outcome
    state.lastNote = note.text === '' ? null : note.text
    state.lastDurationMs = outcome.durationMs
    if (outcome.sessionId !== '') state.lastSessionId = outcome.sessionId
    state.active = null
    this.save()

    const record: WorkerRunRecord = {
      v: 1,
      runId,
      ts: new Date().toISOString(),
      trigger,
      ...triggerDetail,
      outcome: outcome.outcome,
      durationMs: outcome.durationMs,
      sessionId: outcome.sessionId,
      ...(outcome.sessionId === '' ? {} : { conversationId: outcome.sessionId }),
      conversationMode: outcome.conversationMode,
      ...(outcome.conversationFallback === undefined ? {} : { conversationFallback: outcome.conversationFallback }),
      ...(outcome.conversationFallbackKind === undefined
        ? {}
        : { conversationFallbackKind: outcome.conversationFallbackKind }),
      text: text.text,
      reply: reply.text,
      ...(input === '' ? {} : { input }),
      reported: outcome.reported,
      note: note.text,
      usage: outcome.usage,
      model: outcome.model,
      deliverables: outcome.deliverables,
      ...(outcome.seqStart === undefined ? {} : { seqStart: outcome.seqStart }),
      ...(outcome.seqEnd === undefined ? {} : { seqEnd: outcome.seqEnd }),
      truncated: text.truncated || reply.truncated || note.truncated,
    }
    try {
      appendRunRecord(worker.directory, record)
    } catch (error) {
      // 写运行记录失败不影响 Worker 本身。
    }
    return record
  }

  // ---- 状态 ----

  /** 归档只表示“用户收起来了”，不表示会话被删除；复用前单独检查。 */
  private isArchivedSession(sessionId: string): boolean {
    const registry = this.workspaceRegistry?.()
    return registry?.archivedSessionIds?.includes(sessionId) === true
  }

  private statePath(workspace: string): string {
    return join(workerDirs(workspace, this.memoryDir).runtime, 'state.json')
  }

  private entryOf(key: string): WorkerStateEntry {
    // entryOf 是所有状态操作的入口：先保证这个工作区的 state.json 已经读进来，
    // 否则“还没加载”会被当成“确实没有”，会话和触发状态都会从零开始。
    this.ensureLoaded(workspaceOf(key))
    const existing = this.state.workers[key]
    if (existing !== undefined) return existing
    const entry: WorkerStateEntry = {
      lastRunAt: null,
      lastRunId: null,
      lastTrigger: null,
      lastSessionId: null,
      lastOutcome: null,
      lastNote: null,
      lastDurationMs: null,
      lastMinute: null,
      trigger: null,
      conversation: null,
      active: null,
      daily: { date: '', count: 0 },
    }
    this.state.workers[key] = entry
    return entry
  }

  /** 启动时先读已知工作区的状态；之后 reload()/entryOf() 会按需补齐。 */
  private reconcile(): void {
    for (const workspace of this.workspaces()) {
      this.ensureLoaded(workspace)
    }
  }

  /**
   * 保证某个工作区的 state.json 已经读进内存，并把上次没结束的运行补记成 interrupted。
   *
   * 读盘只在第一次碰到这个工作区时做：插件启动时工作区注册表可能还没就绪，
   * 之后才打开的工作区不会再有第二次全量读盘的机会，所以“用到哪个读哪个”。
   * 中断补记跟着加载一起做，每个工作区只做一次。
   */
  private ensureLoaded(workspace: string): void {
    if (workspace === '' || this.loaded.has(workspace)) return
    this.loaded.add(workspace)
    this.loadState(workspace)
    let changed = false
    for (const [key, entry] of Object.entries(this.state.workers)) {
      if (workspaceOf(key) !== workspace) continue
      const active = entry.active
      if (active === null) continue
      entry.active = null
      entry.lastOutcome = 'interrupted'
      entry.lastNote = INTERRUPTED_NOTE
      changed = true
      this.appendInterrupted(key, entry, active)
    }
    if (changed) this.save(workspace)
  }

  /** 补记中断的运行：会话 id 由 Worker 名和 runId 推出，所以记录自带会话索引。 */
  private appendInterrupted(
    key: string,
    entry: WorkerStateEntry,
    active: NonNullable<WorkerStateEntry['active']>,
  ): void {
    const workspace = workspaceOf(key)
    if (workspace === '') return
    const name = key.slice(workspace.length + 1)
    const directory = join(workersDir(workspace, this.memoryDir), name)
    if (!existsSync(directory)) return
    if (active.freshOnFailure === true && entry.conversation !== null) {
      entry.conversation = { ...entry.conversation, resetOnNextRun: true }
    }
    const sessionId = active.sessionId ?? `worker-${name}-${active.runId}`
    const record: WorkerRunRecord = {
      v: 1,
      runId: active.runId,
      ts: new Date().toISOString(),
      trigger: entry.lastTrigger ?? 'cron',
      ...(active.triggerAfter === undefined ? {} : { triggerAfter: active.triggerAfter }),
      ...(active.triggerOn === undefined ? {} : { triggerOn: active.triggerOn }),
      outcome: 'interrupted',
      durationMs: null,
      sessionId,
      ...(sessionId === '' ? {} : { conversationId: sessionId }),
      ...(active.conversationMode === undefined ? {} : { conversationMode: active.conversationMode }),
      text: '',
      reply: '',
      reported: false,
      note: INTERRUPTED_NOTE,
      usage: null,
      model: null,
      deliverables: [],
      truncated: false,
    }
    try {
      appendRunRecord(directory, record)
    } catch (error) {
      // 补记失败不影响启动。
    }
  }

  /** 读一个工作区的状态；内存里已有的条目优先，不让旧文件盖掉刚发生的改动。 */
  private loadState(workspace: string): void {
    const entryPath = this.statePath(workspace)
    const file = readStateFile(entryPath)
    if (file.missing) return
    const raw = file.value as Partial<WorkerState> | null
    if (raw === null || typeof raw !== 'object' || raw.schema !== 1 || typeof raw.workers !== 'object' || raw.workers === null) {
      // 读不懂的状态文件改名留证，下一次写盘会重建。
      markStateBroken(entryPath)
      return
    }
    const prefix = `${workspace}\u0000`
    for (const [key, value] of Object.entries(raw.workers)) {
      // 只认这个工作区自己的条目；内存里已有更新的值时不覆盖。
      if (!key.startsWith(prefix) || this.state.workers[key] !== undefined) continue
      if (typeof value !== 'object' || value === null) continue
      const entry = value as WorkerStateEntry
      entry.trigger = normalizeTriggerState(entry.trigger, entry.lastMinute)
      entry.conversation = normalizeConversationState(entry.conversation)
      this.state.workers[key] = entry
    }
  }

  private save(extraWorkspace?: string): void {
    const workspaces = new Set<string>()
    for (const key of Object.keys(this.state.workers)) {
      const workspace = workspaceOf(key)
      if (workspace !== '') workspaces.add(workspace)
    }
    if (extraWorkspace !== undefined && extraWorkspace !== '') workspaces.add(extraWorkspace)
    for (const workspace of workspaces) {
      const path = this.statePath(workspace)
      const prefix = `${workspace}\u0000`
      // 先读盘再写：内存里只有已经加载过的条目，磁盘上这个工作区的其它条目要原样保留。
      // 这样“某个工作区还没加载”最多是多一次读，不会把别的 Worker 的状态抹掉。
      const scoped: WorkerState = { schema: 1, workers: {} }
      for (const [key, value] of Object.entries(this.stateWorkersOnDisk(path))) {
        if (!key.startsWith(prefix) || this.removed.has(key)) continue
        scoped.workers[key] = value
      }
      for (const [key, value] of Object.entries(this.state.workers)) {
        if (key.startsWith(prefix)) scoped.workers[key] = value
      }
      try {
        writeStateFile(path, scoped)
        for (const key of [...this.removed]) {
          if (key.startsWith(prefix)) this.removed.delete(key)
        }
      } catch {
        // 状态写入失败不影响调度。
      }
    }
  }

  /** 合并写用的轻量读：不规范化，原样保留磁盘上已有的条目。 */
  private stateWorkersOnDisk(path: string): Record<string, WorkerStateEntry> {
    const file = readStateFile(path)
    if (file.missing || file.value === null) return {}
    const raw = file.value as Partial<WorkerState>
    if (raw.schema !== 1 || typeof raw.workers !== 'object' || raw.workers === null) return {}
    const workers: Record<string, WorkerStateEntry> = {}
    for (const [key, value] of Object.entries(raw.workers)) {
      if (typeof value === 'object' && value !== null) workers[key] = value as WorkerStateEntry
    }
    return workers
  }

  private assertWorkspaceEnabled(workspace: string): void {
    if (!this.isWorkspaceEnabled(workspace)) {
      throw new Error('WORKSPACE_DISABLED: 当前工作区未启用 Super Lemon，不能管理或运行其中的 Worker')
    }
  }

  /** 带显式工作区的读取/管理方法统一经过这里；不传工作区时只会在已启用列表里按名字查找。 */
  private findActiveWorker(name: string, workspace?: string): WorkerDefinition | undefined {
    if (workspace !== undefined && workspace !== '') this.assertWorkspaceEnabled(workspace)
    return findWorker(this.reload(), name, workspace)
  }

  private pickWorkspace(requested?: string): string {
    const list = this.workspaces()
    if (requested !== undefined && requested !== '') {
      this.assertWorkspaceEnabled(requested)
      const found = list.find((item) => item === requested)
      if (found === undefined) throw new Error(`没有找到工作区：${requested}`)
      return found
    }
    if (list.length === 1) return list[0] as string
    if (list.length === 0) throw new Error('还没有打开的工作区')
    throw new Error(`有多个工作区，请用 workspace 指定：${list.join(', ')}`)
  }

}

function workerTrigger(worker: WorkerDefinition): Trigger {
  return worker.trigger
}

function describeDeliverable(item: WorkerDeliverable): WorkerDeliverableFile {
  try {
    const stat = statSync(item.path)
    return {
      path: item.path,
      description: item.description ?? '',
      exists: true,
      directory: stat.isDirectory(),
      bytes: stat.isDirectory() ? null : stat.size,
    }
  } catch {
    return {
      path: item.path,
      description: item.description ?? '',
      exists: false,
      directory: false,
      bytes: null,
    }
  }
}

function triggerRunnable(worker: WorkerDefinition): boolean {
  switch (worker.trigger.kind) {
    case 'cron':
      return worker.trigger.cron !== null
    case 'file-change':
      return worker.trigger.watch.path !== ''
    case 'worker-done':
      return worker.trigger.after !== '' && worker.trigger.workerDir !== ''
    case 'job-done':
      return worker.trigger.after !== '' && worker.trigger.runtimeDir !== ''
    case 'self-wake':
      return true
  }
}

function keyOf(workspace: string, name: string): string {
  return `${workspace}\u0000${name}`
}

/** keyOf 的反向：状态条目的 key 里取工作区；没有分隔符时返回空串。 */
function workspaceOf(key: string): string {
  const separator = key.indexOf('\u0000')
  return separator < 0 ? '' : key.slice(0, separator)
}

function localDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function localMinute(date: Date): string {
  return `${localDate(date)}T${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function toIso(date: Date): string {
  return date.toISOString()
}

function rmSyncRecursive(path: string): void {
  rmSync(path, { recursive: true, force: true })
}

function normalizeWorkerDone(input: WorkerCreateInput): { after: string; on: 'success' | 'failure' | 'any' } {
  const after = input.workerDone?.after.trim() ?? ''
  if (!isValidWorkerName(after)) throw new Error('worker_done.after 必须是合法的 Worker 名')
  const on = input.workerDone?.on ?? 'success'
  if (on !== 'success' && on !== 'failure' && on !== 'any') throw new Error('worker_done.on 只能是 success / failure / any')
  return { after, on }
}

function normalizeJobDone(input: WorkerCreateInput): { after: string; on: JobDoneCondition[] } {
  const after = input.jobDone?.after.trim() ?? ''
  if (!isValidWorkerName(after)) throw new Error('job_done.after 必须是合法的 job 名')
  const problems: string[] = []
  const on = normalizeJobDoneOn(input.jobDone?.on, problems)
  if (problems.length > 0) throw new Error(problems.join('；'))
  return { after, on }
}

function normalizeWatch(input: WorkerCreateInput): {
  path: string
  recursive: boolean
  patterns: string[]
  ignore: string[]
  settleSeconds: number
} {
  const path = input.watch?.path.trim() ?? ''
  if (path === '') throw new Error('file-change 必须提供 watch.path')
  const recursive = input.watch?.recursive ?? false
  const patterns = [...(input.watch?.patterns ?? [])].map((item) => item.trim()).filter((item) => item !== '')
  const ignore = [...(input.watch?.ignore ?? [])].map((item) => item.trim()).filter((item) => item !== '')
  const settleSeconds = input.watch?.settleSeconds ?? 60
  if (!Number.isInteger(settleSeconds) || settleSeconds < 0 || settleSeconds > 3600) {
    throw new Error('watch.settle_seconds 必须是 0-3600 的整数')
  }
  return { path, recursive, patterns, ignore, settleSeconds }
}

function workerTemplate(input: {
  name: string
  description: string
  trigger: TriggerKind
  schedule: string
  workerDone: { after: string; on: 'success' | 'failure' | 'any' } | null
  jobDone: { after: string; on: readonly JobDoneCondition[] } | null
  watch: { path: string; recursive: boolean; patterns: string[]; ignore: string[]; settleSeconds: number } | null
  conversation: { reuse: boolean; maxAgeHours: number | null; maxRuns: number | null; onFailure: 'reuse' | 'fresh' }
  timeout: number
  memory: 'read' | 'readwrite' | 'off'
  space: 'autonomous' | 'project'
}): string {
  const triggerBlock = input.trigger === 'cron'
    ? `# cron 表达式（5 段：分 时 日 月 周）；例：0 9 * * * 是每天 9 点。留空表示只手动运行。
schedule: ${JSON.stringify(input.schedule)}`
    : input.trigger === 'file-change'
      ? `# file-change：监听路径变化，稳定 settle_seconds 后运行。
watch:
  path: ${JSON.stringify(input.watch?.path ?? '')}
  recursive: ${input.watch?.recursive === true}
  patterns: ${JSON.stringify(input.watch?.patterns ?? [])}
  ignore: ${JSON.stringify(input.watch?.ignore ?? [])}
  settle_seconds: ${input.watch?.settleSeconds ?? 60}`
      : input.trigger === 'job-done'
        ? `# job-done：等上游脚本 job 的下一次完成。
job_done:
  after: ${JSON.stringify(input.jobDone?.after ?? '')}
  on: ${JSON.stringify(input.jobDone?.on ?? ['success'])}`
      : input.trigger === 'self-wake'
        ? `# self-wake：运行时用 lemon_work_worker_wake 给自己安排下一次唤醒。
# 创建后默认没有待唤醒计划；可以手动运行一次，或创建时传 initial_wake。`
        : `# worker-done：等上游 Worker 运行结束后再运行。
worker_done:
  after: ${JSON.stringify(input.workerDone?.after ?? '')}
  on: ${input.workerDone?.on ?? 'success'}`
  return `# Worker 配置。改完保存，调度器约 20 秒内发现变化。
# 目录约定：Worker.md 是系统提示词，task.md 是每次运行的任务，skills/ 是自己的技能。

# 一句话说明这个 Worker 做什么。
description: ${JSON.stringify(input.description)}

# 是否启用。false 时不会按计划运行，但仍可手动运行。
enabled: true

# 触发方式：cron / file-change / worker-done / job-done / self-wake；trigger 决定下面哪段配置生效。
trigger: ${input.trigger}

${triggerBlock}

# 单次运行上限（分钟），超时会取消并记为 timeout。
timeout_minutes: ${input.timeout}

# 每天最多运行次数，0 表示不限。
max_runs_per_day: 0

# 会话复用：默认每次新建会话。
# reuse: true 后，下一次运行接上同一个 dsh-agent 会话；上限任一达到就换新。
conversation:
  reuse: ${input.conversation.reuse}
  # 从会话创建时间算，单位小时；null 表示不限。
  max_age_hours: ${input.conversation.maxAgeHours === null ? 'null' : input.conversation.maxAgeHours}
  # 同一个会话最多运行多少次（含失败）；null 表示不限。
  max_runs: ${input.conversation.maxRuns === null ? 'null' : input.conversation.maxRuns}
  # 失败后下一次：reuse=继续接旧会话，fresh=新建。
  on_failure: ${input.conversation.onFailure}

# 执行空间：autonomous=Worker 自己的 workspace/；project=工作区根目录。
space: ${input.space}

# 会话归属：none=不挂工作区、真隐藏（默认，会话 id 记进 runs.jsonl）；auto=挂到执行空间对应的工作区、可打开。
session_workspace: none

# auto 模式新建工作区时的标题；留空表示自主空间用 Worker 名、项目空间用目录名。
# session_workspace_name: ""

# 工具权限：read-only / workspace-write / danger-full-access。
permission: workspace-write

# 记忆：read=只读（默认）；readwrite=可写；off=不提供记忆工具。
memory: ${input.memory}

# 系统提示词文件（相对 Worker 目录）。
system_prompt_file: Worker.md

# 每次运行的任务说明文件（相对 Worker 目录），支持 {{date}} {{time}} {{worker}} {{workspace}}。
task_file: task.md

# 自己的技能目录（相对 Worker 目录）。
skills_dir: skills

# 工具白名单/黑名单：allow 非空时只保留列表内的工具；否则 deny 里的工具被隐藏。
# tools:
#   allow: [read, write, bash]
#   deny: [lemon_memory_record]

# 可选：指定模型。不写就用宿主的默认模型。
# model:
#   provider: deepseek
#   model: deepseek-v4.1-flash
`
}

const AVATAR_TYPES: Record<string, { ext: WorkerAvatarExtension; limit: number }> = {
  'image/png': { ext: 'png', limit: WORKER_AVATAR_MAX_BYTES },
  'image/jpeg': { ext: 'jpg', limit: WORKER_AVATAR_MAX_BYTES },
  'image/webp': { ext: 'webp', limit: WORKER_AVATAR_MAX_BYTES },
  'image/gif': { ext: 'gif', limit: WORKER_AVATAR_MAX_BYTES },
  'image/svg+xml': { ext: 'svg', limit: WORKER_AVATAR_SVG_MAX_BYTES },
}

const AVATAR_FILE = /^worker\.(png|jpg|jpeg|webp|gif|svg)$/i

/** 解析上传的 data URL，并校验大小、MIME 与文件头；不信任客户端声明。 */
function parseAvatarDataUrl(dataUrl: string): { ext: WorkerAvatarExtension; bytes: Buffer } {
  const match = /^data:(image\/(?:png|jpeg|webp|gif|svg\+xml));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl.trim())
  if (match === null) throw new Error('头像必须是 png / jpeg / webp / gif / svg 的 base64 data URL')
  const mime = match[1] ?? ''
  const type = AVATAR_TYPES[mime]
  if (type === undefined) throw new Error('不支持的头像格式')
  const bytes = Buffer.from(match[2] ?? '', 'base64')
  if (bytes.length === 0) throw new Error('头像内容为空')
  if (bytes.length > type.limit) {
    throw new Error(`头像太大：最大 ${Math.floor(type.limit / 1024)} KB`)
  }
  if (!avatarBytesMatch(bytes, mime)) throw new Error('头像内容与文件格式不匹配')
  return { ext: type.ext, bytes }
}

function avatarBytesMatch(bytes: Buffer, mime: string): boolean {
  if (mime === 'image/png') {
    return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  }
  if (mime === 'image/jpeg') {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  }
  if (mime === 'image/gif') {
    const head = bytes.subarray(0, 6).toString('ascii')
    return head === 'GIF87a' || head === 'GIF89a'
  }
  if (mime === 'image/webp') {
    return bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  }
  const text = bytes.toString('utf8').replace(/^\uFEFF/, '').trimStart()
  if (!/<svg[\s>]/i.test(text.slice(0, 2048))) return false
  // 头像是通过 <img> 加载的，脚本本来不会执行；这里再拒绝明显危险内容，避免以后被别处复用。
  return !/<script\b|<foreignObject\b|javascript:|\son[a-z]+\s*=/i.test(text)
}

/** 删掉 Worker 目录里的头像文件；keepExt 为刚写入的格式。 */
function removeAvatarFiles(directory: string, keepExt?: WorkerAvatarExtension): void {
  let names: string[]
  try {
    names = readdirSync(directory)
  } catch {
    return
  }
  for (const name of names) {
    const match = AVATAR_FILE.exec(name)
    if (match === null) continue
    if (keepExt !== undefined && (match[1] ?? '').toLowerCase() === keepExt) continue
    try {
      unlinkSync(join(directory, name))
    } catch {
      // 删不掉就留给下次；不要因为旧文件阻塞头像更新。
    }
  }
}

function normalizeConversationState(value: unknown): WorkerConversationState | null {
  if (value === null || value === undefined || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (typeof raw.sessionId !== 'string' || raw.sessionId === '') return null
  if (typeof raw.startedAt !== 'string' || !Number.isFinite(Date.parse(raw.startedAt))) return null
  if (typeof raw.runs !== 'number' || !Number.isInteger(raw.runs) || raw.runs < 0) return null
  return {
    sessionId: raw.sessionId,
    startedAt: raw.startedAt,
    runs: raw.runs,
    ...(raw.resetOnNextRun === true ? { resetOnNextRun: true as const } : {}),
  }
}

function normalizeWakeReason(input: string | undefined): string {
  const reason = input?.trim() ?? ''
  if (reason.length > 200) throw new Error('唤醒原因最多 200 字')
  return reason
}

function normalizeTaskInput(input: string | undefined): string {
  const value = input?.trim() ?? ''
  if (value.length > WORKER_TASK_INPUT_LIMIT) {
    throw new Error(`task 太长：最多 ${WORKER_TASK_INPUT_LIMIT} 字，实际 ${value.length} 字`)
  }
  return value
}

function workerPromptTemplate(name: string, trigger: TriggerKind): string {
  const ending = trigger === 'self-wake'
    ? `## 本轮结束后

- 如果任务已经完成，或确认没有可做的事：按约定结束本轮，不要再安排唤醒。
- 如果还需要等待外部变化、稍后重试、继续观察：调用 lemon_work_worker_wake 给自己安排下一次醒来。
  - 等固定时间：{"after_seconds": 600, "reason": "等构建完成后再检查"}
  - 等上游 Worker：{"after_worker": "builder", "on": "success"}
- 一次只能安排一个唤醒；下一次醒来时先看 reason 和上次结果，再决定是否继续。
- 只有确实还需要下一次运行时才安排；本轮结束的那次不要再唤醒自己，否则只会反复空转。
- 只有 trigger 为 self-wake 的 Worker 才能调用 lemon_work_worker_wake。`
    : `## 结束

- 完成本轮就直接结束，不要安排后续任务；下一次什么时候来由触发配置决定。`
  return `# ${name}

你是宿主里的一个自动 Worker，按触发条件完成这个 Worker 约定的事。做完这一次的任务就结束。

## 这个 Worker 为什么存在

<创建时改写：写清没有它会漏掉或做错什么，结果给谁、对方拿它做什么决定，以及哪些事不归它管。>

## 什么结果算对

<创建时改写：写清要交付什么、什么样算做对、哪些错误不能接受、怎样核实；以及确实没有可做的事、无法确认或需要人决定时怎么办。写结果和判据，不必替 Worker 规定每一步做法。>

## 用户明确要求的做法和边界

<创建时改写：只写用户明确要求或正确性、安全必需的过程、顺序、边界，并说明真实原因。没有规定具体做法时，写清哪些判断和办法交给 Worker 根据实际证据决定。>

## 拿不准时怎么判断

<创建时改写：写清目标冲突先保住什么、哪些情况可以换办法继续、哪些必须停下问人。能依据目的合理决定的情况不必列举。>

## 本次任务与结果

- 本次任务正文已经由宿主注入到用户消息里；直接按它执行，不要再去读 task.md 或临时任务文件。它说明这一次的目标、范围和产出，上面的长期约定同样适用。
- 只有上面的约定明确要求时才调用 lemon_work_worker_report：用 done / no_work / failure / question 说明 status，在 summary 写清结论，在 detail 放必要的依据或过程。没有这种约定时直接以最终回复结束，不必为了汇报调用工具。
- 只有在需要产出或修改文件时才写文件；有文件产出且未约定其它位置时，放到自己的 workspace/out/（.lemon/workers/${name}/workspace/out/）。只有在需要交接文件清单时才把文件路径填进 deliverables（绝对路径），没有交付物约定就不必登记。
- 遇到真正需要人处理、授权或决定的事，调用 lemon_work_worker_raise_blocker 写清卡点、证据和需要什么，并在最终结果里说明仍卡住、引用 OL 编号；约定使用 report 时，再用 question 或 failure 汇报并引用编号。
- 如果需要使用其它 Worker 交付的文件，可以用 lemon_work_worker_deliverables 找到清单，再读实际文件核对。

${ending}
`
}

function workerTaskTemplate(name: string): string {
  return `# 默认任务

这是 ${name} 没有本次输入时执行的任务。创建时把下面改成这个 Worker 平时要做的具体工作，不写长期约定和调度时间。

- 日期：{{date}} {{time}}
- 工作区：{{workspace}}

## 工作目标

<写清要达成什么、结果给谁用。>

## 处理范围

<读哪些输入、处理哪些文件或时间窗口；什么情况算有活，什么情况可以正常报 no_work。>

## 产出

<这次要交付什么；有文件产出时写到哪里、怎样算完成；哪些情况需要说明缺口或等人决定。>
`
}

/** 从最近的运行记录里挑出值得人看一眼的问题；只读最近几条，不扫整个 jsonl。 */
function runProblems(directory: string): WorkerCheckProblem[] {
  const runs = readRunRecords(directory, 3).runs
  const latest = runs[0]
  if (latest === undefined) return []
  const issues: WorkerCheckProblem[] = []
  if (isFailedRun(latest)) {
    issues.push({ kind: 'run', message: `最近一次运行失败（${latest.outcome}）：${oneLine(latest.text)}` })
    if (runs.length === 3 && runs.every(isFailedRun)) {
      issues.push({ kind: 'run', message: `最近 ${runs.length} 次运行都没有成功，检查任务和输入` })
    }
  }
  return issues
}

function isFailedRun(run: WorkerRunRecord): boolean {
  return run.outcome === 'failure' || run.outcome === 'timeout' || run.outcome === 'error'
}

function oneLine(value: string): string {
  const line = value.split('\n').find((item) => item.trim() !== '') ?? ''
  return line.length > 80 ? `${line.slice(0, 80)}…` : line
}
