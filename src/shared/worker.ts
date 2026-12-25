/** Worker（AI 任务）的客户端/工具共用类型。 */

import type { JobDoneCondition, RunTrigger, TriggerKind } from './trigger.ts'

/** 手动运行时 `task` 的最大长度；只限制入口，不限制 runs.jsonl 里的落盘内容。 */
export const WORKER_TASK_INPUT_LIMIT = 8000

/** 一次运行的结果；interrupted 只在宿主重启后补记出现。 */
export type WorkerOutcome =
  | 'success'
  | 'no_work'
  | 'question'
  | 'failure'
  | 'timeout'
  | 'error'
  | 'interrupted'
  /** 被用户手动停止（stop 工具或面板按钮），不算失败。 */
  | 'canceled'

export interface WorkerUsage {
  inputTokens: number
  outputTokens: number
  totalTokens: number
}

/** Worker 产出的文件；只记绝对路径和一句说明，不保存文件内容。 */
export interface WorkerDeliverable {
  path: string
  description?: string | undefined
}

/** Worker 通过 lemon_work_worker_report 汇报的结构化结果。 */
export interface WorkerReport {
  status: 'done' | 'no_work' | 'failure' | 'question'
  summary: string
  detail?: string | undefined
  /** 本次运行产出或修改的文件；路径必须是绝对路径。 */
  deliverables?: WorkerDeliverable[] | undefined
}

/**
 * `runs.jsonl` 的一行：一次运行的完整记录。
 *
 * 文件放在 Worker 定义目录（`<workspace>/.lemon/workers/<name>/runs.jsonl`），
 * 只保留最近若干条；面板和 lemon_work_worker_run_history 读的就是它。
 * `outcome` 已经合并了汇报里的 status（done→success、no_work、failure、question），
 * `text` 是汇报摘要（没有汇报时是最后一轮回复），`note` 是补充说明或失败原因。
 */
export interface WorkerRunRecord {
  v: 1
  runId: string
  /** 运行结束（或判定中断）的时间。 */
  ts: string
  trigger: RunTrigger
  /** 触发这次运行的上游名称；旧记录没有该字段。 */
  triggerAfter?: string | undefined
  /** 触发条件（job-done 可能是逗号串）；旧记录没有该字段。 */
  triggerOn?: string | undefined
  outcome: WorkerOutcome
  /** 开始时间由 ts - durationMs 得到；中断时无法计算，为 null。 */
  durationMs: number | null
  sessionId: string
  /**
   * 本次运行对应会话事件的序号范围：[seqStart, seqEnd)。
   * 旧记录没有这两个字段，面板只能按运行时间近似定位执行过程。
   */
  seqStart?: number | undefined
  seqEnd?: number | undefined
  /** 这次运行属于哪个会话；旧记录没有该字段。 */
  conversationId?: string | undefined
  /** 这次运行是新建还是复用会话；旧记录没有该字段。 */
  conversationMode?: 'new' | 'reuse' | undefined
  /** resume 失败后回退新建时的原因；正常复用没有该字段。 */
  conversationFallback?: string | undefined
  /**
   * 回退原因的分类；旧记录没有该字段。
   *
   * `session-held`：会话正被别的写者占用（通常是在界面里打开了它），resume 被
   * 拒绝。和“归档/超上限”不同，这种占用不会自己消失，要等宿主重启；面板据此把
   * 这条记录标成警告，并在设置里说明“放进工作区”的会话会被打开占用。
   */
  conversationFallbackKind?: 'session-held' | undefined
  text: string
  /** Worker 最后一轮回复的原文；调用 report 时 text 是汇报摘要，这里仍保留回复。 */
  reply: string
  /** 本次运行手动替换的默认任务（task.md）原文；旧记录没有该字段。 */
  input?: string | undefined
  /** 这次运行是否调用过 lemon_work_worker_report；旧记录没有该字段。 */
  reported?: boolean
  note: string
  usage: WorkerUsage | null
  model: { provider: string; model: string } | null
  /** 本次运行产出的文件；旧记录没有该字段。 */
  deliverables?: WorkerDeliverable[] | undefined
  /** text、reply 或 note 因为过长被截断。 */
  truncated: boolean
}

/** 运行中最新动作的阶段。 */
export type WorkerActionPhase = 'thinking' | 'tool' | 'reply' | 'ending'

/**
 * 运行中最新动作：宿主从当前回合的会话事件里归纳出来，只在内存中保留。
 * `text` 是单行摘要：工具调用的入参摘要，或回复片段。
 */
export interface WorkerLatestAction {
  seq: number
  at: string
  phase: WorkerActionPhase
  tool?: string | undefined
  text: string
  /** 工具结果是否失败；尚未返回时没有该字段。 */
  ok?: boolean | undefined
}

/** 执行过程的一步：一段思考、一段回复或一次工具调用（工具结果合并到同一步）。 */
export interface WorkerProcessStep {
  seq: number
  at: string
  kind: 'thinking' | 'reply' | 'tool'
  /** 思考或回复正文，或工具入参的单行摘要。 */
  text: string
  tool?: string | undefined
  /** 工具入参原始 JSON（截断后）；仅 kind='tool'。 */
  args?: string | undefined
  /** 工具结果文本摘要（截断后）；还没返回时没有该字段。 */
  result?: string | undefined
  /** 工具是否成功；还没返回时没有该字段。 */
  ok?: boolean | undefined
  durationMs?: number | undefined
}

/** 一次运行从会话事件里归纳出的执行过程。 */
export interface WorkerProcessResult {
  sessionId: string
  /** exact=按运行记录里的回合序号切片；time-window=旧记录按运行时间近似。 */
  mode: 'exact' | 'time-window'
  steps: WorkerProcessStep[]
  /** 截断前的步骤总数。 */
  total: number
  /** steps 只保留了最近的若干步。 */
  truncated: boolean
  /** 补充说明：近似定位、没有可展示步骤等。 */
  note?: string | undefined
}

export interface WorkerRunsResult {
  path: string
  /** 最近的在前。 */
  runs: WorkerRunRecord[]
  /** 文件里的总行数。 */
  total: number
  /** 解析失败被跳过的行数。 */
  skipped: number
}

export interface WorkerModelRef {
  provider: string
  model: string
}

/** Agent 预设选择项；面板只读宿主当前可用的预设。 */
export interface WorkerAgentPresetOption {
  id: string
  name?: string | undefined
  description?: string | undefined
  /** 预设加载失败的原因；可用时没有此字段。 */
  broken?: string | undefined
}

/** 允许放在 Worker 目录里的头像文件后缀；优先级从高到低。 */
export type WorkerAvatarExtension = 'png' | 'jpg' | 'jpeg' | 'webp' | 'gif' | 'svg'

/** 头像文件的存在信息；数据本身由 Worker 的 avatar() 方法按需读取。 */
export interface WorkerAvatarFile {
  ext: WorkerAvatarExtension
  mime: string
  /** 文件内容版本；用于客户端缓存失效。 */
  version: string
}

/** 头像数据；dataUrl 只在这一个响应里出现，不写进 runs/state。 */
export interface WorkerAvatarResult {
  dataUrl: string
  mime: string
  version: string
}

export const WORKER_AVATAR_MAX_BYTES = 2 * 1024 * 1024
export const WORKER_AVATAR_SVG_MAX_BYTES = 512 * 1024

export interface WorkerRow {
  workspace: string
  name: string
  description: string
  /** 内置头像 id（worker.yml 的 avatar）；用户上传的文件头像在 avatarFile。 */
  avatar: string
  /** Worker 目录里的 worker.* 头像文件；没有则为 null。 */
  avatarFile: WorkerAvatarFile | null
  /** 触发方式；旧 Worker 没有 trigger 字段时按 cron 处理。 */
  trigger: TriggerKind
  /** cron 表达式；非 cron 触发时为空。 */
  schedule: string
  /** worker-done 的上游 Worker 配置；其它触发为 null。 */
  workerDone: { after: string; on: 'success' | 'failure' | 'any' } | null
  /** job-done 的上游 job 配置；其它触发为 null。 */
  jobDone: { after: string; on: readonly JobDoneCondition[] } | null
  /** file-change 的监听配置；其它触发为 null。 */
  fileChange: { path: string; recursive: boolean; patterns: readonly string[]; ignore: readonly string[]; settleSeconds: number } | null
  /** self-wake 的待唤醒计划；其它触发为 null。 */
  selfWake: WorkerSelfWakeView | null
  /** 会话复用状态；reuse 关闭时也会给出默认值。 */
  conversation: WorkerConversationView
  enabled: boolean
  runnable: boolean
  problems: readonly string[]
  space: 'autonomous' | 'project'
  sessionWorkspace: 'auto' | 'none'
  /** auto 模式新建工作区时的标题；空字符串用默认名。 */
  sessionWorkspaceName: string
  permission: 'read-only' | 'workspace-write' | 'danger-full-access'
  memory: 'read' | 'readwrite' | 'off'
  timeoutMinutes: number
  maxRunsPerDay: number
  agentPreset: string
  model: WorkerModelRef | null
  nextRunAt: string | null
  lastRunAt: string | null
  lastOutcome: WorkerOutcome | null
  lastNote: string | null
  lastDurationMs: number | null
  running: boolean
}

/** self-wake 的展示状态：未安排 / 定时 / 等上游 Worker。 */
export interface WorkerSelfWakeView {
  mode: 'idle' | 'delay' | 'worker'
  /** delay 模式的唤醒时间；其它模式为 null。 */
  at: string | null
  /** worker 模式的上游 Worker。 */
  after: string | null
  on: 'success' | 'failure' | 'any' | null
  expiresAt: string | null
  reason: string | null
}

/** 会话复用配置；整段不写时 reuse=false、上限不限、失败默认 reuse。 */
export interface WorkerConversationConfig {
  reuse: boolean
  /** 从会话创建时间算，单位小时；null 表示不限。 */
  maxAgeHours: number | null
  /** 同一个会话最多运行多少次；null 表示不限。 */
  maxRuns: number | null
  /** 本次运行失败后，下一次是否还接这个会话。 */
  onFailure: 'reuse' | 'fresh'
}

/** 面板/工具看到的会话复用状态。 */
export interface WorkerConversationView extends WorkerConversationConfig {
  sessionId: string | null
  /** 会话创建时间；没有会话时为 null。 */
  startedAt: string | null
  /** 已经在这个会话里跑过多少次（含失败）。 */
  runs: number
  /** 按当前时间判断，下一次是否会因时间/次数上限换新。 */
  expired: boolean
  /** 下一次计划：new=新建，reuse=恢复。 */
  nextAction: 'new' | 'reuse'
  /** 失败后已标记下一次必须新建。 */
  resetOnNextRun: boolean
}

/** 新建 Worker 或面板编辑时的 conversation 配置；没传的字段保持默认/不变。 */
export interface WorkerConversationInput {
  reuse?: boolean | undefined
  maxAgeHours?: number | null | undefined
  maxRuns?: number | null | undefined
  onFailure?: 'reuse' | 'fresh' | undefined
}

/** 默认行为：每次新建会话，不设上限，失败后仍按配置决定下一次。 */
export function defaultWorkerConversation(): WorkerConversationConfig {
  return { reuse: false, maxAgeHours: null, maxRuns: null, onFailure: 'reuse' }
}

/** 设置 self-wake 的请求；afterSeconds 和 afterWorker 二选一。 */
export interface WorkerWakeRequest {
  afterSeconds?: number | undefined
  afterWorker?: string | undefined
  on?: 'success' | 'failure' | 'any' | undefined
  expiresInSeconds?: number | undefined
  reason?: string | undefined
  cancel?: boolean | undefined
}

/** 面板状态摘要。 */
export interface WorkerStatus {
  enabled: boolean
  started: boolean
  workers: number
  /** 有定义问题的 Worker 数；仅手动运行、暂停之类不算问题。 */
  problems: number
  running: {
    name: string
    workspace: string
    startedAt: string
    /** 当前回合的最新动作；刚启动或拿不到事件时为 null。 */
    latestAction: WorkerLatestAction | null
  }[]
}

/** 面板编辑器可改的字段；没传的字段保持不变。 */
export interface WorkerConfigPatch {
  avatar?: string | undefined
  description?: string | undefined
  enabled?: boolean | undefined
  trigger?: TriggerKind | undefined
  schedule?: string | undefined
  workerDone?: WorkerCreateWorkerDoneInput | undefined
  /** job-done 必填；其它触发忽略。 */
  jobDone?: WorkerCreateJobDoneInput | undefined
  watch?: WorkerCreateWatchInput | undefined
  timeoutMinutes?: number | undefined
  maxRunsPerDay?: number | undefined
  conversation?: WorkerConversationInput | undefined
  space?: 'autonomous' | 'project' | undefined
  sessionWorkspace?: 'auto' | 'none' | undefined
  sessionWorkspaceName?: string | undefined
  memory?: 'read' | 'readwrite' | 'off' | undefined
  permission?: 'read-only' | 'workspace-write' | 'danger-full-access' | undefined
  model?: WorkerModelRef | null | undefined
  agentPreset?: string | undefined
}

/**
 * 一条检查发现的问题。
 *
 * `config` 来自 worker.yml / Worker.md / task.md 等定义，定义不改它就一直存在；
 * `run` 来自 runs.jsonl 里最近的运行记录，下一次成功运行自然会消失。
 */
export interface WorkerCheckProblem {
  kind: 'config' | 'run'
  message: string
}

export interface WorkerCheckReport {
  total: number
  ok: number
  problems: { workspace: string; name: string; problems: readonly WorkerCheckProblem[] }[]
}

export interface WorkerCreateWorkerDoneInput {
  after: string
  on?: 'success' | 'failure' | 'any' | undefined
}

export interface WorkerCreateJobDoneInput {
  after: string
  /** 精确结果或 unsuccessful/any；可以写单值或数组。 */
  on?: JobDoneCondition | readonly JobDoneCondition[] | undefined
}

export interface WorkerCreateWatchInput {
  path: string
  recursive?: boolean | undefined
  patterns?: readonly string[] | undefined
  ignore?: readonly string[] | undefined
  settleSeconds?: number | undefined
}

export interface WorkerCreateInput {
  name: string
  description?: string | undefined
  /** 触发方式，默认 cron。 */
  trigger?: TriggerKind | undefined
  schedule?: string | undefined
  /** worker-done 必填；其它触发忽略。 */
  workerDone?: WorkerCreateWorkerDoneInput | undefined
  /** job-done 必填；其它触发忽略。 */
  jobDone?: WorkerCreateJobDoneInput | undefined
  /** file-change 必填；其它触发忽略。 */
  watch?: WorkerCreateWatchInput | undefined
  /** self-wake 创建后的初始计划；不传则先保持未安排。 */
  initialWake?: WorkerWakeRequest | undefined
  /** 会话复用配置。 */
  conversation?: WorkerConversationInput | undefined
  workspace?: string | undefined
  space?: 'autonomous' | 'project' | undefined
  sessionWorkspace?: 'auto' | 'none' | undefined
  sessionWorkspaceName?: string | undefined
  timeoutMinutes?: number | undefined
  memory?: 'read' | 'readwrite' | 'off' | undefined
}

export interface WorkerCreateResult {
  workspace: string
  directory: string
  yml: string
  task: string
  trigger: TriggerKind
  nextRunAt: string | null
}

export interface WorkerDeleteResult {
  workspace: string
  name: string
  /** 被删除的 Worker 定义目录。 */
  directory: string
  /** 是否顺带删掉了对应的 DSH 工作区记录。 */
  workspaceDeleted: boolean
}

export interface WorkerStopResult {
  name: string
  runId: string | null
}

/** Worker 定义文件（默认 Worker.md）的只读内容。 */
export interface WorkerDefinitionResult {
  /** 实际读取的定义文件名，通常是 Worker.md。 */
  file: string
  content: string
}

export interface WorkerRunResult {
  workspace: string
  /** 这个 Worker 的 runs.jsonl 路径。 */
  file: string
  record: WorkerRunRecord
}

/** 交付物查询的展示项：文件是否还在、大小多少在查询时现算。 */
export interface WorkerDeliverableFile {
  path: string
  description: string
  exists: boolean
  directory: boolean
  bytes: number | null
}

export interface WorkerDeliverableRun {
  worker: string
  ts: string
  outcome: WorkerOutcome
  summary: string
  deliverables: WorkerDeliverableFile[]
}

export interface WorkerDeliverablesResult {
  workspace: string
  runs: WorkerDeliverableRun[]
  /** 匹配到的运行记录总数（runs 可能被 limit 截断）。 */
  total: number
}
