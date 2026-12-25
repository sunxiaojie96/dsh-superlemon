/**
 * 脚本任务（watchdog）的共享类型：Host 侧调度器和 Client 侧视图共用。
 *
 * 只放数据结构，不放实现；Host 的 service.ts 从这里导入并再导出，
 * Client 只依赖本文件，避免把宿主模块打进浏览器包。
 */

import type { JobDoneCondition, JobSignal, RunTrigger, TriggerKind } from './trigger.ts'

/** 任务配置里的触发方式；通用判别字段见 shared/trigger.ts。 */
export type WatchdogTriggerKind = Exclude<TriggerKind, 'self-wake'>

/** 一次运行的实际触发原因；manual 只来自手动执行。 */
export type WatchdogRunTrigger = RunTrigger

/** file-change 任务在界面上要展示的 watch 配置。 */
export interface WatchdogFileChangeView {
  path: string
  recursive: boolean
  patterns: readonly string[]
  ignore: readonly string[]
  settleSeconds: number
}

export interface WatchdogWorkerDoneView {
  /** 上游 Worker 名（同工作区）。 */
  after: string
  on: 'success' | 'failure' | 'any'
}

/** job-done 任务在界面上要展示的上游 job 配置。 */
export interface WatchdogJobDoneView {
  /** 上游 job 名（同工作区）。 */
  after: string
  on: readonly JobDoneCondition[]
}

export interface WatchdogJobRow {
  workspace: string
  name: string
  description: string
  /** 触发方式；旧任务没有 trigger 字段时按 cron 处理。 */
  trigger: WatchdogTriggerKind
  /** cron 表达式；非 cron 触发时为空。 */
  schedule: string
  /** file-change 的 watch 配置；其它触发为 null。 */
  fileChange: WatchdogFileChangeView | null
  /** worker-done 的上游 Worker 配置；其它触发为 null。 */
  workerDone: WatchdogWorkerDoneView | null
  /** job-done 的上游 job 配置；其它触发为 null。 */
  jobDone: WatchdogJobDoneView | null
  command: string
  timeoutMinutes: number
  enabled: boolean
  runnable: boolean
  problems: readonly string[]
  nextRunAt: string | null
  lastRunAt: string | null
  lastOutcome: string | null
  /** 上次成功运行时脚本声明的业务信号；旧状态或未声明时为 null。 */
  lastSignal?: JobSignal | null
  lastNote: string | null
  lastLog: string | null
  lastDurationMs: number | null
  running: boolean
}

/** 后台调度进程（daemon）的连接情况，给视图和状态工具看。 */
export interface WatchdogDaemonView {
  /** 宿主是否连上了 daemon。 */
  connected: boolean
  pid: number | null
  /** daemon 的构建标记，和插件不一致时说明还没换掉旧进程。 */
  version: string | null
  /** 当前连着的宿主数。 */
  clients: number | null
  /** 本宿主是不是调度 leader；worker 的定时调度只在 leader 上跑。 */
  leader: boolean
  socket: string
  log: string
  /** 连不上时的原因，连上时为 null。 */
  note: string | null
}

export interface WatchdogStatus {
  enabled: boolean
  armed: boolean
  lastDispatchAt: string | null
  skipNote: string | null
  /** daemon 的连接情况；调度器自身的状态不带它，由宿主侧补上。 */
  daemon?: WatchdogDaemonView | undefined
  workspaces: {
    workspace: string
    jobsDir: string
    /** 扫描这个工作区时的读取错误；目录不存在不算错误，为 null。 */
    error: string | null
  }[]
  running: {
    workspace: string
    name: string
    runId: string
    trigger: WatchdogRunTrigger | null
    startedAt: string
    pid: number | null
  }[]
}

export interface WatchdogCreateWatchInput {
  path: string
  recursive?: boolean | undefined
  patterns?: readonly string[] | undefined
  ignore?: readonly string[] | undefined
  settleSeconds?: number | undefined
}

export interface WatchdogCreateWorkerDoneInput {
  after: string
  on?: 'success' | 'failure' | 'any' | undefined
}

export interface WatchdogCreateJobDoneInput {
  after: string
  /** success / failure / timeout / error / interrupted / ready / idle / unsuccessful / any；可写数组。默认 success。 */
  on?: JobDoneCondition | readonly JobDoneCondition[] | undefined
}

export interface WatchdogCreateInput {
  name: string
  description?: string | undefined
  /** 触发方式，默认 cron。 */
  trigger?: WatchdogTriggerKind | undefined
  /** cron 必填；file-change 下可省略，写了也不生效。 */
  schedule?: string | undefined
  /** file-change 必填；其它触发忽略。 */
  watch?: WatchdogCreateWatchInput | undefined
  /** worker-done 必填；其它触发忽略。 */
  workerDone?: WatchdogCreateWorkerDoneInput | undefined
  /** job-done 必填；其它触发忽略。 */
  jobDone?: WatchdogCreateJobDoneInput | undefined
  command?: string | undefined
  timeoutMinutes?: number | undefined
  workspace?: string | undefined
  createScript?: boolean | undefined
}

export interface WatchdogCreateResult {
  workspace: string
  directory: string
  yml: string
  script: string | null
  trigger: WatchdogTriggerKind
  nextRunAt: string | null
}

export interface WatchdogCheckReport {
  total: number
  ok: number
  problems: { workspace: string; name: string; problems: readonly string[] }[]
}

export interface WatchdogRunResult {
  runId: string
  log: string
}

export interface WatchdogStopResult {
  name: string
  runId: string
}

export interface WatchdogLogsResult {
  path: string | null
  text: string
}

/** 台账里的一条历史运行；字段和 LedgerEntry 一致，只暴露视图需要的部分。 */
export interface WatchdogRunRow {
  ts: string
  workspace: string
  job: string
  runId: string
  trigger: WatchdogRunTrigger
  triggerKey: string | null
  triggerVersion: string | null
  outcome: 'success' | 'failure' | 'timeout' | 'error' | 'interrupted'
  durationMs: number
  exitCode: number | null
  signal: string | null
  log: string
  note: string | null
}

export interface WatchdogHistoryResult {
  runs: WatchdogRunRow[]
  /** 本次返回的最早一条；没有历史时为 null。 */
  oldest: string | null
  total: number
}

export interface WatchdogDeleteResult {
  name: string
  directory: string
}
