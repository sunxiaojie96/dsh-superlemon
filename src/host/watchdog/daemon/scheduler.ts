/**
 * 脚本任务调度器：跑在后台 daemon 里，而不是 DSH 宿主里。
 *
 * daemon 进程生命周期独立于任何一个宿主：宿主连上后把工作区列表和并发配置送过来，
 * 这里只负责按 cron / 文件变化 / 上游 Worker 完成去触发，宿主断开不影响已经排上的任务。
 * 语义保持简单：cron 分钟级触发、file-change 按稳定窗口触发、同事件只跑一次、
 * 上一轮未结束跳过、并发和可用内存有上限、不补跑、退出码 0 算成功、每次运行写台账和日志。
 *
 * 同一个 daemon 独占所有工作区的调度，所以不再需要跨宿主的 lock 文件。
 */

import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { freemem } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'

import { parseCron } from '../cron.ts'
import { isValidJobName, jobRunnable, loadWorkspaceJobs, loadWorkspaceJobsDetailed, watchdogDirs, type WatchdogJob } from '../jobs.ts'
import { isValidWorkerName } from '../../worker/workers.ts'
import {
  appendLedger,
  appendLogHeader,
  formatLocalTime,
  latestLogFile,
  logFile,
  pruneLedger,
  pruneLogs,
  tailLog,
} from '../ledger.ts'
import { killChild, runScript, type RunScriptOptions, type ScriptExecution, type ScriptOutcome, type ScriptResult } from '../runner.ts'
import {
  emptyJobState,
  readState,
  writeState,
  type ActiveRun,
  type WatchdogJobState,
  type WatchdogState,
} from '../state.ts'
import { TriggerEngine, type TriggerStateStore, type TriggerTarget } from '../../triggers/engine.ts'
import { cronMinuteStarted, minuteKey } from '../../triggers/cron.ts'
import { emptyTriggerState, triggerDriver, triggerSignature } from '../../triggers/registry.ts'
import { normalizeJobDoneOn } from '../../triggers/parse.ts'
import type { TriggerSignal } from '../../triggers/types.ts'
import type { JobDoneCondition } from '../../../shared/trigger.ts'
import type {
  WatchdogCheckReport,
  WatchdogCreateInput,
  WatchdogCreateResult,
  WatchdogDeleteResult,
  WatchdogJobRow,
  WatchdogLogsResult,
  WatchdogRunTrigger,
  WatchdogStatus,
  WatchdogStopResult,
} from '../../../shared/watchdog.ts'

export type {
  WatchdogCheckReport,
  WatchdogCreateInput,
  WatchdogCreateResult,
  WatchdogDeleteResult,
  WatchdogJobRow,
  WatchdogLogsResult,
  WatchdogRunResult,
  WatchdogStatus,
  WatchdogStopResult,
} from '../../../shared/watchdog.ts'

const TIMER_MIN_DELAY_MS = 250
const TIMER_MAX_DELAY_MS = 60_000
const LEDGER_KEEP_DAYS = 30
/** 判定「state 里的旧进程可能被 pid 复用」的宽限：超时之后再放这么久。 */
const RECOVER_GRACE_MS = 60_000
/** 重启后还在跟踪的进程，每隔这么久看一眼是否已经结束。 */
const RECOVER_POLL_MS = 5_000

const SCRIPT_TEMPLATE = [
  '#!/bin/sh',
  '# 任务脚本：工作区根是当前目录（cwd），把任务逻辑写在这里。',
  '# 环境变量：LEMON_WATCHDOG_JOB / RUN_ID / TRIGGER / WORKSPACE / LOG',
  '# 产物默认写到 jobs/<任务名>/output/，中间文件写到 jobs/<任务名>/work/；不写到工作区根或 .lemon/runtime/',
  'set -eu',
  'echo "watchdog job: ${LEMON_WATCHDOG_JOB:-unknown} at $(date \'+%Y-%m-%d %H:%M:%S\')"',
  '',
].join('\n')

export interface WatchdogPluginConfig {
  enabled: boolean
  maxConcurrent: number
  minAvailableMb: number
}

export interface WatchdogOptions {
  /** 当前需要调度的全部工作区（绝对路径）；daemon 用所有已连接宿主的并集。 */
  workspaces: () => readonly string[]
  memoryDir: string
  config: WatchdogPluginConfig
  now?: () => Date
  /** 可用内存（MB）；返回 null 表示未知，不拦。默认读 /proc/meminfo。 */
  availableMb?: () => number | null
  /** 测试注入点；默认真实 spawn。 */
  run?: (options: RunScriptOptions) => ScriptExecution
}

interface WorkspaceEntry {
  workspace: string
  jobsDir: string
  runtimeDir: string
  jobsMtime: number
  jobs: WatchdogJob[]
  /** 上次扫描任务目录失败的原因；失败时不缓存空结果，下一次刷新继续重试。 */
  jobsError: string | null
  /** 上次清理台账/日志的本地日期；换天时再清一次。 */
  pruneDate: string | null
}

interface RecoveredJob {
  workspace: string
  name: string
  runId: string
  pid: number
  trigger: WatchdogRunTrigger | null
  startedAt: Date
  log: string
}

interface RunningJob {
  workspace: string
  runtimeDir: string
  job: WatchdogJob
  runId: string
  trigger: WatchdogRunTrigger
  signal: TriggerSignal | null
  startedAt: Date
  pid: number | null
  log: string
  /** 本次运行专属的业务信号文件；收尾时清理，避免日志目录堆积。 */
  signalFile: string
  /** 进程是否真的起来了；engine 用它决定事件是否消费。 */
  started: boolean
  /** 用户手动停止或工作区停用：进程收尾后落 interrupted。 */
  canceled?: boolean
  /** 取消原因，写进运行记录与台账。 */
  cancelNote?: string
  /** 子进程句柄；stop() 用它杀进程组。 */
  child?: ChildProcess
}

/** 收尾结果：手动停止时 outcome 是 interrupted，其余同 ScriptResult。 */
type JobFinishResult = Omit<ScriptResult, 'outcome'> & { outcome: ScriptOutcome | 'interrupted' }

interface WatchdogTargetData {
  entry: WorkspaceEntry
  job: WatchdogJob
}

export class WatchdogScheduler {
  private readonly options: WatchdogOptions
  private readonly now: () => Date
  private readonly run: (options: RunScriptOptions) => ScriptExecution
  private readonly entries = new Map<string, WorkspaceEntry>()
  private readonly states = new Map<string, WatchdogState>()
  private readonly running = new Map<string, RunningJob>()
  private readonly recovered = new Map<string, RecoveredJob>()
  private readonly engine: TriggerEngine<WatchdogTargetData>
  private timer: NodeJS.Timeout | null = null
  private armed = false
  private dispatching = false
  private lastDispatchAt: string | null = null
  private skipNote: string | null = null
  /** 一次 dispatch 内复用内存检查结果。 */
  private memoryChecked = false
  private memoryMb: number | null | undefined

  constructor(options: WatchdogOptions) {
    this.options = options
    this.now = options.now ?? (() => new Date())
    this.run = options.run ?? runScript
    this.engine = new TriggerEngine<WatchdogTargetData>({
      canStart: (target) => this.canStart(target),
      start: (target, signal, now) => {
        const running = this.startJob(
          target.data.entry,
          target.data.job,
          target.data.job.trigger.kind,
          now,
          signal,
        )
        return running.started
      },
      prepare: (target, state, now) => this.prepareTarget(target, state, now),
    })
  }

  /** 开始调度；宿主卸载时调用 stop()。 */
  start(): void {
    if (!this.options.config.enabled || this.armed) return
    this.armed = true
    this.refresh()
    this.reconcile()
    this.scheduleNext()
  }

  stop(): void {
    this.armed = false
    this.clearTimer()
  }

  /** 还有没跑完的任务（含重启后仍在跟踪的进程）；daemon 退出前用它决定是否再等一会。 */
  busy(): boolean {
    return this.running.size + this.recovered.size > 0
  }

  /** 正在跑的任务名，退出日志里给一句交代。 */
  busyNames(): string[] {
    return [...this.running.keys()].map((key) => key.split('\u0000')[1] ?? key)
  }

  isEnabled(): boolean {
    return this.options.config.enabled
  }

  /** 重新读 job 定义并重算下一次触发时间。 */
  reload(): { workspaces: number; jobs: number } {
    const hadWorkspaces = this.entries.size > 0
    this.refresh()
    // daemon 先起来、宿主后注册工作区：首轮拿到工作区时补一次对账，否则重启前
    // 遗留的 active 永远不会被判死，台账里也不会补 interrupted。
    if (!hadWorkspaces && this.entries.size > 0) this.reconcile()
    this.scheduleNext()
    let jobs = 0
    for (const entry of this.entries.values()) jobs += entry.jobs.length
    return { workspaces: this.entries.size, jobs }
  }

  list(): WatchdogJobRow[] {
    this.refreshIfChanged()
    const now = this.now()
    const rows: WatchdogJobRow[] = []
    for (const entry of this.entries.values()) {
      const state = this.stateOf(entry.workspace)
      for (const job of entry.jobs) {
        const record = state.jobs[job.name]
        const runnable = jobRunnable(job)
        const triggerState = record?.trigger ?? emptyTriggerState(triggerSignature(job.trigger))
        const nextRunAt =
          runnable && job.trigger.kind === 'cron'
            ? triggerDriver(job.trigger).nextWake(job.trigger, triggerState, now)
            : null
        const fileChange =
          job.trigger.kind === 'file-change'
            ? {
                path: job.trigger.watch.rawPath,
                recursive: job.trigger.watch.recursive,
                patterns: job.trigger.watch.patterns,
                ignore: job.trigger.watch.ignore,
                settleSeconds: job.trigger.watch.settleSeconds,
              }
            : null
        const workerDone =
          job.trigger.kind === 'worker-done'
            ? { after: job.trigger.rawAfter, on: job.trigger.on }
            : null
        const jobDone =
          job.trigger.kind === 'job-done'
            ? { after: job.trigger.after, on: job.trigger.on }
            : null
        rows.push({
          workspace: entry.workspace,
          name: job.name,
          description: job.description,
          trigger: job.trigger.kind,
          schedule: job.trigger.kind === 'cron' ? job.trigger.schedule : '',
          fileChange,
          workerDone,
          jobDone,
          command: job.command,
          timeoutMinutes: job.timeoutMinutes,
          enabled: job.enabled,
          runnable,
          problems: job.problems,
          nextRunAt: nextRunAt === null ? null : nextRunAt.toISOString(),
          lastRunAt: record?.lastRunAt ?? null,
          lastOutcome: record?.lastOutcome ?? null,
          lastSignal: record?.lastSignal ?? null,
          lastNote: record?.lastNote ?? null,
          lastLog: record?.lastLog ?? null,
          lastDurationMs: record?.lastDurationMs ?? null,
          running: this.isRunning(entry.workspace, job.name),
        })
      }
    }
    return rows.sort((a, b) => a.name.localeCompare(b.name) || a.workspace.localeCompare(b.workspace))
  }

  status(): WatchdogStatus {
    this.refreshIfChanged()
    return {
      enabled: this.options.config.enabled,
      armed: this.armed,
      lastDispatchAt: this.lastDispatchAt,
      skipNote: this.skipNote,
      workspaces: [...this.entries.values()].map((entry) => ({
        workspace: entry.workspace,
        jobsDir: entry.jobsDir,
        error: entry.jobsError,
      })),
      running: [
        ...[...this.running.values()].map((running) => ({
          workspace: running.workspace,
          name: running.job.name,
          runId: running.runId,
          trigger: running.trigger,
          startedAt: running.startedAt.toISOString(),
          pid: running.pid,
        })),
        ...[...this.recovered.values()].map((recovered) => ({
          workspace: recovered.workspace,
          name: recovered.name,
          runId: recovered.runId,
          trigger: recovered.trigger,
          startedAt: recovered.startedAt.toISOString(),
          pid: recovered.pid,
        })),
      ],
    }
  }

  /** 手动立即运行一次（不受 cron 约束，仍受并发/运行中检查约束）。 */
  runManual(name: string, workspace?: string): { runId: string; log: string } {
    this.refreshIfChanged()
    let match = this.findJob(name, workspace)
    if (match === undefined && this.entries.size === 0) {
      // daemon 刚启动时工作区列表可能还是空的；先 reload 一次再找。
      this.reload()
      match = this.findJob(name, workspace)
    }
    if (match === undefined) throw new Error(`没有名为 ${name} 的任务`)
    const { entry, job } = match
    if (job.problems.length > 0) throw new Error(`任务 ${name} 配置有问题：${job.problems.join('；')}`)
    if (!job.enabled) throw new Error(`任务 ${name} 在 job.yml 里是停用的`)
    if (this.isRunning(entry.workspace, name)) throw new Error(`任务 ${name} 正在运行`)
    if (this.busyCount() >= this.options.config.maxConcurrent) throw new Error('并发已满，稍后再试')
    const running = this.startJob(entry, job, 'manual', this.now())
    return { runId: running.runId, log: running.log }
  }

  /** 停止正在运行的任务：杀掉整个进程组，运行记录落 interrupted（用户手动停止）。 */
  stopJob(name: string, workspace?: string): WatchdogStopResult {
    this.refreshIfChanged()
    const match = this.findJob(name, workspace)
    if (match === undefined) throw new Error(`没有名为 ${name} 的任务`)
    const key = runningKey(match.entry.workspace, name)
    const running = this.running.get(key)
    if (running === undefined) throw new Error(`任务 ${name} 没有在运行`)
    running.canceled = true
    running.cancelNote = '用户手动停止'
    if (running.child !== undefined) killChild(running.child)
    return { name, runId: running.runId }
  }

  /**
   * 工作区被停用：取消该工作区正在跑的任务，并把重启后遗留的进程一并停掉。
   * 调用时条目还在（随后 reload 才移除），这样同步落盘的状态有地方可写；
   * 活着的子进程在异步退出后由 finishJob 用 running.runtimeDir 补写最终结果。
   */
  cancelWorkspace(workspace: string, note = '所属工作区已停用'): void {
    for (const running of this.running.values()) {
      if (running.workspace !== workspace) continue
      running.canceled = true
      running.cancelNote = note
      if (running.child !== undefined) killChild(running.child)
    }
    for (const [key, recovered] of [...this.recovered.entries()]) {
      if (recovered.workspace !== workspace) continue
      try {
        if (process.platform !== 'win32') process.kill(-recovered.pid, 'SIGKILL')
        else process.kill(recovered.pid, 'SIGKILL')
      } catch {
        try {
          process.kill(recovered.pid, 'SIGKILL')
        } catch {
          // 已经退出。
        }
      }
      this.recovered.delete(key)
      const entry = this.entries.get(workspace)
      if (entry === undefined) continue
      const state = this.stateOf(workspace)
      const record = state.jobs[recovered.name]
      if (record !== undefined && record.active?.runId === recovered.runId) {
        record.active = null
        record.lastOutcome = 'interrupted'
        record.lastNote = note
        this.saveState(workspace)
      }
      appendLedger(entry.runtimeDir, dateKey(recovered.startedAt), {
        ts: new Date().toISOString(),
        kind: 'script',
        workspace,
        job: recovered.name,
        runId: recovered.runId,
        trigger: recovered.trigger ?? 'cron',
        triggerKey: null,
        triggerVersion: null,
        outcome: 'interrupted',
        durationMs: Math.max(0, Date.now() - recovered.startedAt.getTime()),
        exitCode: null,
        signal: 'SIGKILL',
        log: recovered.log,
        note,
      })
    }
  }

  /** 某个任务最近一次运行的日志尾部。 */
  logs(name: string, workspace?: string, lines = 50): string {
    this.refreshIfChanged()
    const match = this.findJob(name, workspace)
    if (match === undefined) throw new Error(`没有名为 ${name} 的任务`)
    const file = latestLogFile(match.entry.runtimeDir, name)
    if (file === null) return `任务 ${name} 还没有运行日志。`
    return tailLog(file, lines)
  }

  /** 最近一次运行的日志：路径和尾部内容一起给视图用。 */
  logsDetail(name: string, workspace?: string, lines = 50): WatchdogLogsResult {
    this.refreshIfChanged()
    const match = this.findJob(name, workspace)
    if (match === undefined) throw new Error(`没有名为 ${name} 的任务`)
    const file = latestLogFile(match.entry.runtimeDir, name)
    if (file === null) return { path: null, text: `任务 ${name} 还没有运行日志。` }
    return { path: file, text: tailLog(file, lines) }
  }

  /** 改 job.yml 里的 enabled 行来启停任务：保留注释与其它字段，写回后立即重载。 */
  setJobEnabled(name: string, workspace: string, enabled: boolean): WatchdogJobRow {
    const match = this.findJob(name, workspace)
    if (match === undefined) throw new Error(`没有名为 ${name} 的任务`)
    const file = join(match.job.directory, 'job.yml')
    const text = readFileSync(file, 'utf8')
    const line = `enabled: ${enabled ? 'true' : 'false'}`
    const next = /^enabled:[^\n]*$/m.test(text)
      ? text.replace(/^enabled:[^\n]*$/m, line)
      : `${text.replace(/\s*$/, '')}\n${line}\n`
    const tmp = `${file}.tmp`
    writeFileSync(tmp, next, 'utf8')
    renameSync(tmp, file)
    this.refresh()
    const row = this.list().find(
      (candidate) => candidate.workspace === match.entry.workspace && candidate.name === name,
    )
    if (row === undefined) throw new Error(`任务 ${name} 更新后读取失败，检查 job.yml`)
    return row
  }

  /** 删除任务：任务目录、job.yml 和运行记录一起删掉；运行中的任务拒绝删除。 */
  deleteJob(name: string, workspace?: string): WatchdogDeleteResult {
    const match = this.findJob(name, workspace)
    if (match === undefined) throw new Error(`没有名为 ${name} 的任务`)
    if (this.isRunning(match.entry.workspace, match.job.name)) {
      throw new Error(`任务 ${name} 正在运行，不能删除`)
    }
    const rel = relative(match.entry.jobsDir, match.job.directory)
    if (rel.startsWith('..') || isAbsolute(rel)) {
      throw new Error(`任务目录不在任务根目录下，拒绝删除：${match.job.directory}`)
    }
    rmSync(match.job.directory, { recursive: true, force: false })
    const state = this.stateOf(match.entry.workspace)
    delete state.jobs[match.job.name]
    this.saveState(match.entry.workspace)
    this.refresh()
    return { name: match.job.name, directory: match.job.directory }
  }

  /** 按规范创建任务目录、job.yml 和可选的脚本模板；校验失败时回滚目录。 */
  createJob(input: WatchdogCreateInput): WatchdogCreateResult {
    this.refreshIfChanged()
    const workspace = this.pickWorkspace(input.workspace)
    const name = input.name.trim()
    if (!isValidJobName(name)) {
      throw new Error('任务名只能包含字母、数字、点、下划线和短横线，且不能以符号开头')
    }
    const trigger = input.trigger ?? 'cron'
    let schedule = ''
    let watch: {
      path: string
      recursive: boolean
      patterns: readonly string[]
      ignore: readonly string[]
      settleSeconds: number
    } | null = null
    let workerDone: { after: string; on: 'success' | 'failure' | 'any' } | null = null
    let jobDone: { after: string; on: readonly JobDoneCondition[] } | null = null
    if (trigger === 'cron') {
      schedule = (input.schedule ?? '').trim()
      if (schedule === '') throw new Error('trigger 是 cron 时 schedule 必填')
      try {
        parseCron(schedule)
      } catch (error) {
        throw new Error(`schedule 无效：${errorMessage(error)}`)
      }
    } else if (trigger === 'file-change') {
      if (input.watch === undefined) throw new Error('trigger 是 file-change 时必须提供 watch.path')
      const rawPath = input.watch.path.trim()
      if (rawPath === '') throw new Error('watch.path 必须是非空字符串')
      const settleSeconds = input.watch.settleSeconds ?? 60
      if (!Number.isFinite(settleSeconds) || settleSeconds < 0 || settleSeconds > 3600) {
        throw new Error('watch.settle_seconds 必须在 0 到 3600 之间')
      }
      watch = {
        path: rawPath,
        recursive: input.watch.recursive ?? false,
        patterns: input.watch.patterns ?? [],
        ignore: input.watch.ignore ?? [],
        settleSeconds: Math.floor(settleSeconds),
      }
    } else if (trigger === 'worker-done') {
      const after = (input.workerDone?.after ?? '').trim()
      if (after === '') throw new Error('trigger 是 worker-done 时必须提供 workerDone.after')
      if (!isValidWorkerName(after)) throw new Error(`workerDone.after 不是合法的 Worker 名：${after}`)
      const on = input.workerDone?.on ?? 'success'
      if (on !== 'success' && on !== 'failure' && on !== 'any') {
        throw new Error('workerDone.on 只能是 success / failure / any')
      }
      workerDone = { after, on }
    } else if (trigger === 'job-done') {
      const after = (input.jobDone?.after ?? '').trim()
      if (after === '') throw new Error('trigger 是 job-done 时必须提供 jobDone.after')
      if (!isValidJobName(after)) throw new Error(`jobDone.after 不是合法的 job 名：${after}`)
      if (after === name) throw new Error('jobDone.after 不能指向任务自己')
      const problems: string[] = []
      const on = normalizeJobDoneOn(input.jobDone?.on, problems)
      if (problems.length > 0) throw new Error(problems.join('；'))
      jobDone = { after, on }
    } else {
      // 用 never 兜底：以后新增触发方式却漏了分支时，编译期就能发现。
      const unknown: never = trigger
      throw new Error(`未知的触发方式：${String(unknown)}`)
    }
    const timeoutMinutes = input.timeoutMinutes ?? 10
    if (!Number.isFinite(timeoutMinutes) || timeoutMinutes < 1 || timeoutMinutes > 1440) {
      throw new Error('timeout_minutes 必须在 1 到 1440 之间')
    }
    const dirs = watchdogDirs(workspace, this.options.memoryDir)
    const directory = join(dirs.jobs, name)
    if (existsSync(directory)) throw new Error(`任务 ${name} 已经存在`)
    const yml = join(directory, 'job.yml')
    const script = join(directory, 'run.sh')
    const command =
      input.command === undefined || input.command.trim() === ''
        ? `bash ${relative(workspace, script)}`
        : input.command.trim()
    const createScript = input.createScript ?? (input.command === undefined || input.command.trim() === '')
    const description =
      input.description?.trim() === undefined || input.description.trim() === ''
        ? `${name} 脚本任务`
        : input.description.trim()
    const triggerTitle =
      trigger === 'cron'
        ? '# 触发方式：cron 定时'
        : trigger === 'file-change'
          ? '# 触发方式：监听文件/目录变化'
          : trigger === 'worker-done'
            ? '# 触发方式：上游 Worker 运行完成'
            : '# 触发方式：上游 job 运行完成'
    const triggerLines: string[] = [triggerTitle, `trigger: ${trigger}`, '']
    if (trigger === 'cron' && workerDone === null && watch === null) {
      triggerLines.push(
        '# cron 表达式（5 段：分 时 日 月 周）；例：*/5 * * * * 是每 5 分钟',
        `schedule: ${yamlValue(schedule)}`,
        '',
      )
    } else if (watch !== null) {
      triggerLines.push(
        '# 监听配置：path 相对于工作区根；recursive 默认 false；settle_seconds 默认 60',
        'watch:',
        `  path: ${yamlValue(watch.path)}`,
        `  recursive: ${watch.recursive}`,
        `  patterns: [${watch.patterns.map(yamlValue).join(', ')}]`,
        `  ignore: [${watch.ignore.map(yamlValue).join(', ')}]`,
        `  settle_seconds: ${watch.settleSeconds}`,
        '',
      )
    } else if (workerDone !== null) {
      triggerLines.push(
        '# 上游 Worker 完成后触发：after 是 Worker 名；on 可取 success / failure / any',
        'worker_done:',
        `  after: ${yamlValue(workerDone.after)}`,
        `  on: ${workerDone.on}`,
        '',
      )
    } else if (jobDone !== null) {
      triggerLines.push(
        '# 上游 job 完成后触发：after 是 job 名；on 可取 success / failure / timeout / error / interrupted / unsuccessful / any，可写数组',
        'job_done:',
        `  after: ${yamlValue(jobDone.after)}`,
        `  on: [${jobDone.on.join(', ')}]`,
        '',
      )
    }
    try {
      mkdirSync(directory, { recursive: true })
      writeFileSync(
        yml,
        [
          '# 脚本任务定义：改完保存即可，调度器会按触发方式自动发现',
          '',
          '# 任务说明（可选）：一句话描述这个任务做什么',
          `description: ${yamlValue(description)}`,
          '',
          ...triggerLines,
          '# 要执行的命令：不经过 shell，按空格/引号切分；相对路径相对于工作区根目录',
          '# 需要 shell 特性时写成 bash <脚本相对路径>，不要在这里写管道或重定向',
          '# 运行时注入的环境变量：',
          '#   LEMON_WATCHDOG_JOB        当前任务名',
          '#   LEMON_WATCHDOG_RUN_ID     本次运行的 id',
          '#   LEMON_WATCHDOG_TRIGGER    触发方式：cron / file-change / worker-done / job-done / manual',
          '#   LEMON_WATCHDOG_TRIGGER_KEY / VERSION / DETAIL / PATH  本次事件',
          '#   LEMON_WATCHDOG_WORKSPACE  工作区绝对路径',
          '#   LEMON_WATCHDOG_LOG        本次运行的日志文件路径',
          `command: ${yamlValue(command)}`,
          '',
          '# 超时分钟数（1-1440），超时会杀掉整个进程组',
          `timeout_minutes: ${timeoutMinutes}`,
          '',
          '# 是否启用；false 时仍会出现在任务列表里，但不会触发',
          'enabled: true',
          '',
          '# 失败是否写进运行台账（后续接入通知）',
          'alert_on_failure: true',
          '',
        ].join('\n'),
        'utf8',
      )
      if (createScript) {
        writeFileSync(script, SCRIPT_TEMPLATE, 'utf8')
        chmodSync(script, 0o755)
      }
      const created = loadWorkspaceJobs(workspace, this.options.memoryDir).find((job) => job.name === name)
      if (created === undefined) throw new Error('任务定义没有生成成功')
      if (created.problems.length > 0) throw new Error(`任务定义校验失败：${created.problems.join('；')}`)
      this.refresh()
      const row = this.list().find((candidate) => candidate.name === name && candidate.workspace === workspace)
      return {
        workspace,
        directory,
        yml,
        script: createScript ? script : null,
        trigger,
        nextRunAt: row?.nextRunAt ?? null,
      }
    } catch (error) {
      rmSync(directory, { recursive: true, force: true })
      this.refresh()
      throw error
    }
  }

  /** 定义级检查：每个任务能不能被解析和运行，不执行命令。 */
  check(): WatchdogCheckReport {
    this.refreshIfChanged()
    const rows = this.list()
    const problems = rows
      .filter((row) => row.problems.length > 0)
      .map((row) => ({ workspace: row.workspace, name: row.name, problems: row.problems }))
    return { total: rows.length, ok: rows.length - problems.length, problems }
  }

  private pickWorkspace(workspace?: string): string {
    if (workspace !== undefined) {
      if (!this.entries.has(workspace)) throw new Error(`没有这个工作区：${workspace}`)
      return workspace
    }
    const workspaces = [...this.entries.keys()]
    if (workspaces.length === 0) throw new Error('没有可调度的 DSH 工作区')
    if (workspaces.length > 1) throw new Error(`有多个工作区，请用 workspace 指定：${workspaces.join('、')}`)
    return workspaces[0] as string
  }

  /** 到点检查一次；也可以由测试直接调用。 */
  async dispatch(): Promise<void> {
    if (this.dispatching) return
    this.dispatching = true
    try {
      this.refreshIfChanged()
      this.reconcile()
      const now = this.now()
      this.lastDispatchAt = now.toISOString()
      this.skipNote = null
      this.memoryChecked = false
      this.memoryMb = undefined
      const targets: TriggerTarget<WatchdogTargetData>[] = []
      const today = dateKey(now)

      for (const entry of this.entries.values()) {
        if (entry.pruneDate !== today) {
          pruneLedger(entry.runtimeDir, LEDGER_KEEP_DAYS)
          pruneLogs(entry.runtimeDir, LEDGER_KEEP_DAYS)
          entry.pruneDate = today
        }
        for (const job of entry.jobs) targets.push(this.targetOf(entry, job))
      }

      this.engine.dispatch(targets, now)
    } finally {
      this.dispatching = false
      this.scheduleNext()
    }
  }

  private refreshIfChanged(): void {
    const workspaces = [...new Set(this.options.workspaces())]
    let changed = workspaces.length !== this.entries.size
    if (!changed) {
      for (const workspace of workspaces) {
        const entry = this.entries.get(workspace)
        if (entry === undefined) {
          changed = true
          break
        }
        if (entry.jobsError !== null || jobsMtimeOf(entry) !== entry.jobsMtime) {
          changed = true
          break
        }
      }
    }
    if (changed) this.refresh()
  }

  private refresh(): void {
    const workspaces = [...new Set(this.options.workspaces())]
    const seen = new Set<string>()
    const now = this.now()
    for (const workspace of workspaces) {
      seen.add(workspace)
      let entry = this.entries.get(workspace)
      let fresh = false
      const dirs = watchdogDirs(workspace, this.options.memoryDir)
      if (entry === undefined) {
        // 不预先建 runtime 目录：没有任务的工作区不该留下任何东西，
        // 真正要写状态或日志时 writeState / appendLogHeader 会自己建。
        entry = {
          workspace,
          jobsDir: dirs.jobs,
          runtimeDir: dirs.runtime,
          jobsMtime: -1,
          jobs: [],
          jobsError: null,
          pruneDate: null,
        }
        this.entries.set(workspace, entry)
        fresh = true
      } else if (entry.jobsDir !== dirs.jobs || entry.runtimeDir !== dirs.runtime) {
        // 旧布局迁移后目录会变，把缓存跟着挪，否则会继续盯着已经不存在的旧目录。
        entry.jobsDir = dirs.jobs
        entry.runtimeDir = dirs.runtime
        entry.jobsMtime = -1
        entry.jobsError = null
        fresh = true
      }

      const mtime = jobsMtimeOf(entry)
      if (fresh || entry.jobsError !== null || mtime !== entry.jobsMtime) {
        const loaded = loadWorkspaceJobsDetailed(workspace, this.options.memoryDir)
        entry.jobsError = loaded.error
        if (loaded.error === null) {
          entry.jobs = loaded.jobs
          entry.jobsMtime = jobsMtimeOf(entry)
          this.pruneState(entry)
        }
      }

      const targets = entry.jobs.map((job) => this.targetOf(entry, job))
      this.engine.prepare(targets, now)
    }
    for (const workspace of [...this.entries.keys()]) {
      if (seen.has(workspace)) continue
      this.entries.delete(workspace)
      this.states.delete(workspace)
    }
  }

  private scheduleNext(): void {
    this.clearTimer()
    if (!this.armed || !this.options.config.enabled) return
    const now = this.now()
    const targets: TriggerTarget<WatchdogTargetData>[] = []
    for (const entry of this.entries.values()) {
      for (const job of entry.jobs) targets.push(this.targetOf(entry, job))
    }
    const next = this.engine.nextWake(targets, now)
    // 重启后还在跟踪的进程没有自己的定时器；不主动醒来就只能等到下一个 cron，
    // 期间任务会一直占着“运行中”。
    const recoverAt = this.recovered.size > 0 ? new Date(now.getTime() + RECOVER_POLL_MS) : null
    const wake = next === null ? recoverAt : recoverAt === null ? next : new Date(Math.min(next.getTime(), recoverAt.getTime()))
    const delay = wake === null
      ? TIMER_MAX_DELAY_MS
      : Math.min(TIMER_MAX_DELAY_MS, Math.max(TIMER_MIN_DELAY_MS, wake.getTime() - now.getTime()))
    this.timer = setTimeout(() => {
      this.timer = null
      void this.dispatch()
    }, delay)
    this.timer.unref?.()
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private startJob(
    entry: WorkspaceEntry,
    job: WatchdogJob,
    trigger: WatchdogRunTrigger,
    now: Date,
    signal: TriggerSignal | null = null,
  ): RunningJob {
    const state = this.stateOf(entry.workspace)
    const record = state.jobs[job.name] ?? emptyJobState()
    const runId = `${sanitizeName(job.name)}-${compactStamp(now)}-${randomUUID().slice(0, 8)}`
    const log = logFile(entry.runtimeDir, job.name, dateKey(now))
    // 每次运行一个独立文件，避免上一次的信号被下一次运行误读。
    const signalFile = `${log}.${runId}.signal`
    record.lastRunAt = now.toISOString()
    record.lastRunId = runId
    record.lastTrigger = trigger
    record.lastLog = log
    record.active = { runId, pid: null, startedAt: now.toISOString(), log, timeoutMs: job.timeoutMinutes * 60_000 }
    state.jobs[job.name] = record
    this.saveState(entry.workspace)

    const running: RunningJob = {
      workspace: entry.workspace,
      runtimeDir: entry.runtimeDir,
      job,
      runId,
      trigger,
      signal,
      startedAt: now,
      pid: null,
      log,
      signalFile,
      started: false,
    }
    this.running.set(runningKey(entry.workspace, job.name), running)
    appendLogHeader(
      log,
      `===== ${formatLocalTime(now)} ${runId} trigger=${trigger} key=${signal?.stream ?? '-'} =====`,
    )

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LEMON_WATCHDOG_JOB: job.name,
      LEMON_WATCHDOG_RUN_ID: runId,
      LEMON_WATCHDOG_TRIGGER: trigger,
      LEMON_WATCHDOG_TRIGGER_KEY: signal?.stream ?? '',
      LEMON_WATCHDOG_TRIGGER_VERSION: signal?.version ?? '',
      LEMON_WATCHDOG_TRIGGER_DETAIL: signal?.detail ?? '',
      LEMON_WATCHDOG_TRIGGER_PATH: signal?.path ?? '',
      LEMON_WATCHDOG_WORKSPACE: entry.workspace,
      LEMON_WATCHDOG_LOG: log,
      LEMON_WATCHDOG_SIGNAL_FILE: signalFile,
    }
    let execution: ScriptExecution
    try {
      execution = this.run({
        argv: job.argv,
        cwd: entry.workspace,
        env,
        logFile: log,
        signalFile,
        timeoutMs: Math.max(1_000, Math.round(job.timeoutMinutes * 60_000)),
      })
    } catch (error) {
      // 进程都没起来：不消费事件，pending 留着下一轮重试。
      this.finishJob(running, {
        outcome: 'error',
        exitCode: null,
        signal: null,
        durationMs: 0,
        note: errorMessage(error),
      })
      return running
    }
    // 进程已经起来；事件由 TriggerEngine 在 start 返回 true 后统一消费。
    running.started = true
    running.child = execution.child
    running.pid = execution.child.pid ?? null
    if (running.pid !== null) {
      record.active = { runId, pid: running.pid, startedAt: now.toISOString(), log, timeoutMs: job.timeoutMinutes * 60_000 }
      this.saveState(entry.workspace)
    }
    execution.promise
      .then((result) => {
        if (running.canceled === true) {
          this.finishJob(running, { ...result, outcome: 'interrupted', note: running.cancelNote ?? '用户手动停止' })
          return
        }
        this.finishJob(running, result)
      })
      .catch((error: unknown) => {
        this.finishJob(running, {
          outcome: 'error',
          exitCode: null,
          signal: null,
          durationMs: 0,
          note: errorMessage(error),
        })
      })
    return running
  }

  private finishJob(running: RunningJob, result: JobFinishResult): void {
    this.running.delete(runningKey(running.workspace, running.job.name))
    const state = this.stateOf(running.workspace)
    const record = state.jobs[running.job.name] ?? emptyJobState()
    record.lastOutcome = result.outcome
    // 只有成功运行才携带业务信号；失败、超时、中断一律视为未声明。
    const jobSignal = result.outcome === 'success' ? result.jobSignal ?? null : null
    record.lastSignal = jobSignal
    record.lastNote = result.note
    record.lastDurationMs = result.durationMs
    record.active = null
    state.jobs[running.job.name] = record
    this.saveState(running.workspace, running.runtimeDir)

    appendLedger(running.runtimeDir, dateKey(running.startedAt), {
      ts: new Date().toISOString(),
      kind: 'script',
      workspace: running.workspace,
      job: running.job.name,
      runId: running.runId,
      trigger: running.trigger,
      triggerKey: running.signal?.stream ?? null,
      triggerVersion: running.signal?.version ?? null,
      outcome: result.outcome,
      durationMs: result.durationMs,
      exitCode: result.exitCode,
      signal: result.signal,
      jobSignal,
      log: running.log,
      note: result.note,
    })
    try {
      rmSync(running.signalFile, { force: true })
    } catch {
      // 清理失败不影响运行结果落账。
    }
  }

  private findJob(name: string, workspace?: string): { entry: WorkspaceEntry; job: WatchdogJob } | undefined {
    for (const entry of this.entries.values()) {
      if (workspace !== undefined && entry.workspace !== workspace) continue
      const job = entry.jobs.find((candidate) => candidate.name === name)
      if (job !== undefined) return { entry, job }
    }
    return undefined
  }

  /** 把一个脚本任务适配成通用触发目标；状态仍存在 WatchdogJobState.trigger 里。 */
  private targetOf(entry: WorkspaceEntry, job: WatchdogJob): TriggerTarget<WatchdogTargetData> {
    const store: TriggerStateStore = {
      read: () => this.stateOf(entry.workspace).jobs[job.name]?.trigger ?? null,
      write: (trigger) => {
        const state = this.stateOf(entry.workspace)
        const record = state.jobs[job.name] ?? emptyJobState()
        record.trigger = trigger
        state.jobs[job.name] = record
      },
      save: () => {
        this.saveState(entry.workspace)
      },
    }
    return {
      id: job.name,
      workspace: entry.workspace,
      trigger: job.trigger,
      enabled: job.enabled,
      runnable: jobRunnable(job),
      store,
      data: { entry, job },
    }
  }

  /** 执行层策略：并发、同任务重入、可用内存。和 trigger 类型无关。 */
  private canStart(target: TriggerTarget<WatchdogTargetData>): boolean {
    const { entry, job } = target.data
    if (this.busyCount() >= this.options.config.maxConcurrent) {
      this.skipNote = `并发已满（${this.options.config.maxConcurrent}），跳过 ${job.name}`
      return false
    }
    if (this.isRunning(entry.workspace, job.name)) {
      this.skipNote = `${job.name} 上一轮还没结束，跳过本轮`
      return false
    }
    if (this.options.config.minAvailableMb > 0) {
      if (!this.memoryChecked) {
        this.memoryMb = this.options.availableMb?.() ?? defaultAvailableMb()
        this.memoryChecked = true
      }
      if (
        this.memoryMb !== null &&
        this.memoryMb !== undefined &&
        this.memoryMb < this.options.config.minAvailableMb
      ) {
        this.skipNote = `可用内存不足（${this.memoryMb}MB），跳过 ${job.name}`
        return false
      }
    }
    return true
  }

  /**
   * 启动/重载时的 cron 修正：当前分钟已经到点，或任务暂时不可运行，都把这一分钟记为已处理。
   * 只在 delivered 落后时前进，避免测试或时钟回拨把水位改小。
   */
  private prepareTarget(
    target: TriggerTarget<WatchdogTargetData>,
    state: { delivered: string | null; deliveredAt: string | null },
    now: Date,
  ): boolean {
    const { entry, job } = target.data
    if (job.trigger.kind !== 'cron') return false
    if (jobRunnable(job) && !cronMinuteStarted(job.trigger, now)) return false
    const minute = minuteKey(now)
    if (state.delivered !== null && state.delivered >= minute) return false
    state.delivered = minute
    state.deliveredAt = now.toISOString()
    return true
  }

  /**
   * 任务目录被删除或改名后，state 里会留下再也用不到的条目。
   * 重载任务列表时顺手清理；仍在运行、或重启后可能还活着的进程要保留，避免丢失进程追踪。
   */
  private pruneState(entry: WorkspaceEntry): void {
    const names = new Set(entry.jobs.map((job) => job.name))
    const state = this.stateOf(entry.workspace)
    let changed = false
    for (const [name, record] of Object.entries(state.jobs)) {
      if (names.has(name)) continue
      if (this.isRunning(entry.workspace, name)) continue
      if (record.active !== null && this.activeStillRunning(record.active)) continue
      delete state.jobs[name]
      changed = true
    }
    if (changed) this.saveState(entry.workspace)
  }

  private stateOf(workspace: string, runtimeDir?: string): WatchdogState {
    let state = this.states.get(workspace)
    if (state === undefined) {
      const entry = this.entries.get(workspace)
      const dir = entry?.runtimeDir ?? runtimeDir
      state = dir === undefined ? emptyStateValue() : readState(dir)
      this.states.set(workspace, state)
    }
    return state
  }

  private saveState(workspace: string, runtimeDir?: string): void {
    const entry = this.entries.get(workspace)
    const dir = entry?.runtimeDir ?? runtimeDir
    if (dir === undefined) return
    writeState(dir, this.stateOf(workspace, dir))
  }

  private isRunning(workspace: string, name: string): boolean {
    const key = runningKey(workspace, name)
    return this.running.has(key) || this.recovered.has(key)
  }

  private busyCount(): number {
    return this.running.size + this.recovered.size
  }

  /**
   * 宿主重启后，state 里可能还留着重启前启动的进程。
   * 进程还活着就按“运行中”处理，避免同一任务被再拉起一次；
   * 已经不在的按中断处理，结果未知。
   */
  /**
   * state 里记的进程是否还算「还在跑」。
   *
   * 光看 pid 会误判：重启后 pid 可能被别的进程复用，任务会永久占着并发名额。
   * 记了 timeoutMs 的，超过「开始时间 + 超时 + 宽限」就不认了。
   */
  private activeStillRunning(active: ActiveRun): boolean {
    if (active.pid === null) return false
    if (!isProcessAlive(active.pid)) return false
    if (active.timeoutMs === null) return true
    const started = Date.parse(active.startedAt)
    if (!Number.isFinite(started)) return true
    return Date.now() - started <= active.timeoutMs + RECOVER_GRACE_MS
  }

  private reconcile(): void {
    this.recovered.clear()
    for (const entry of this.entries.values()) {
      const state = this.stateOf(entry.workspace)
      let changed = false
      for (const [name, record] of Object.entries(state.jobs)) {
        if (record.active === null) continue
        const key = runningKey(entry.workspace, name)
        if (this.running.has(key)) continue
        const activePid = record.active.pid
        if (activePid !== null && this.activeStillRunning(record.active)) {
          this.recovered.set(key, {
            workspace: entry.workspace,
            name,
            runId: record.active.runId,
            pid: activePid,
            trigger: record.lastTrigger,
            startedAt: new Date(record.active.startedAt),
            log: record.active.log,
          })
          continue
        }
        record.active = null
        record.lastOutcome = 'interrupted'
        record.lastNote = '宿主重启时任务还没结束，结果未知'
        changed = true
      }
      if (changed) this.saveState(entry.workspace)
    }
  }

}

export function dateKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function compactStamp(date: Date): string {
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  )
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function runningKey(workspace: string, name: string): string {
  return `${workspace}\u0000${name}`
}

function sanitizeName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]/g, '_')
}

function emptyStateValue(): WatchdogState {
  return { schema: 1, jobs: {} }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function defaultAvailableMb(): number | null {
  try {
    const text = readFileSync('/proc/meminfo', 'utf8')
    const match = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(text)
    if (match !== null) return Math.floor(Number(match[1]) / 1024)
  } catch {
    // macOS 等没有 /proc/meminfo。
  }
  try {
    const free = freemem()
    return free > 0 ? Math.floor(free / (1024 * 1024)) : null
  } catch {
    return null
  }
}

/** YAML 双引号字符串：描述或命令里带特殊字符时也不会破坏格式。 */
function yamlValue(value: string): string {
  return JSON.stringify(value)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 任务定义的“最新修改时间”：目录结构、任务目录和 job.yml 里最新的一个。 */
function jobsMtimeOf(entry: WorkspaceEntry): number {
  let newest = -1
  try {
    newest = statSync(entry.jobsDir).mtimeMs
  } catch {
    newest = -1
  }
  for (const job of entry.jobs) {
    for (const file of [job.directory, join(job.directory, 'job.yml')]) {
      try {
        const stat = statSync(file)
        if (stat.mtimeMs > newest) newest = stat.mtimeMs
      } catch {
        // 文件被删了就靠目录 mtime 兜底。
      }
    }
  }
  return newest
}
