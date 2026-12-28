/** Lemon Memory 的宿主/客户端共享数据契约。 */

import type { OpenLoopGroup, OpenLoopPriority } from './open-loops.ts'
import type { UserDimension, UserKind, UserStatus } from './user-cognition.ts'
import type { WorkspaceActivationState } from './workspace-activation.ts'

export type LemonMemoryModule =
  | 'records'
  | 'knowledge'
  | 'experience'
  | 'openLoops'
  | 'userCognition'

/** 面板搜索入参；省略 modules 表示搜索全部记忆模块。 */
export interface LemonMemorySearchInput {
  query: string
  modules?: readonly LemonMemoryModule[]
}

/** 面板搜索命中；按宿主返回顺序即相关度从高到低。 */
export interface LemonMemorySearchHit {
  id: string
  module: LemonMemoryModule
  score: number
}

export interface LemonMemorySearchResult {
  hits: LemonMemorySearchHit[]
  total: number
}

export interface LemonMemoryWorkspace {
  id: string
  title: string
  root: string
}

/** 面板把一个会话定位到它所属的工作区；目录不可用时不能退回会话 cwd。 */
export interface LemonSessionWorkspaceResult {
  status: 'resolved' | 'unowned' | 'unsupported' | 'unavailable'
  workspace: LemonMemoryWorkspace | null
  /** 宿主解析到的原始工作区 id，或者只读面板不支持归属解析时的说明。 */
  workspaceId?: string
  reason?: string
}

export interface LemonMemoryDiagnostic {
  module?: LemonMemoryModule | 'root' | 'tags'
  code: string
  message: string
}

/** 一个可切换的工作区及其记忆库位置与启用状态。 */
export interface LemonMemoryWorkspaceOption {
  workspace: LemonMemoryWorkspace
  /** 该工作区的记忆库根目录；未启用或没有记忆库时为 null。 */
  memoryRoot: string | null
  /** 宿主设置里的启用状态；只有 enabled 才使用这个工作区。 */
  activation: WorkspaceActivationState
  /** 非启用状态的原因，或启用时遗留的数据异常说明。 */
  activationDiagnostic?: string
}

/** 工作区选择弹窗里展示的记忆条目数量。 */
export interface LemonMemoryWorkspaceCounts {
  records: number
  knowledge: number
  experience: number
  openLoops: number
  userCognition: number
  total: number
}

/** 工作区选择弹窗的一行：工作区 + 记忆库 + 数量。 */
export interface LemonMemoryWorkspaceOverview extends LemonMemoryWorkspaceOption {
  counts: LemonMemoryWorkspaceCounts | null
  error?: string
}

export interface LemonMemoryStatus {
  ok: boolean
  workspace: LemonMemoryWorkspace | null
  memoryRoot: string | null
  /** 宿主配置的记忆目录名，默认 `.lemon`。 */
  memoryDir: string
  /** 可切换的工作区；面板选择器用。 */
  workspaces: LemonMemoryWorkspaceOption[]
  /** 选中工作区的启用状态；没有选中时缺省。 */
  activation?: WorkspaceActivationState
  diagnostic?: string
}

export interface LemonMemoryEntrySummary {
  module: LemonMemoryModule
  id: string
  title: string
  status: string
  preview: string
  tags: string[]
  sources: string[]
  path: string
  version: string
  createTime: string
  updateTime: string
  pinned: boolean
  pinnedReason?: string
  /** 智能体读取详情的次数；知识和经验都可能为 0，面板查看不会增加。 */
  views?: number
  /** 经验最后一次核对日期。 */
  lastVerified?: string
  /** 废弃日期；只有 Expired 里有。 */
  expiredAt?: string
  /** 日记录日期。 */
  date?: string
  /** 日记录条目数。 */
  entryCount?: number
  /** 日记录的来源会话。 */
  sessions?: string[]
  /** 日记录最后一条的 HH:MM。 */
  lastEntryAt?: string
  /** Open-loops 组别。 */
  group?: OpenLoopGroup
  /** Open-loops 上报者，只有 W 组有。 */
  reporter?: string
  priority?: OpenLoopPriority
  due?: string
  dueReason?: string
  nextReview?: string
  /** 用户认知的 kind / 维度 / 状态流转信息。 */
  userStatus?: UserStatus
  kind?: UserKind
  dimension?: UserDimension
  sourceDays?: number
  /** 用户认知汇总的来源数。 */
  sourceCount?: number
  confirmedAt?: string
}

export interface LemonMemoryRecordEntry {
  time: string
  title: string
  body: string
}

export interface LemonMemoryEntryDetail extends LemonMemoryEntrySummary {
  meta: Record<string, unknown>
  sections: Record<string, string>
  body: string
  /** 日记录的条目；其它模块没有。 */
  entries?: LemonMemoryRecordEntry[]
}

/** 编辑条目；只传要改的字段，改内容时必须带 changeNote。 */
export interface LemonMemoryUpdatePatch {
  title?: string
  tags?: string[]
  sources?: string[]
  sections?: Record<string, string>
  changeNote?: string
  /** 置顶时会永久注入上下文；必须有 pinnedReason。 */
  pinned?: boolean
  pinnedReason?: string
}

export interface LemonMemoryRemoveResult {
  module: LemonMemoryModule
  id: string
  path: string
  version: string
  deleted: true
}

export interface LemonRecordCreateInput {
  date: string
  title: string
  summary: string
  tags: string[]
}

export interface LemonRecordAppendInput {
  date: string
  topic: string
  body: string
  at?: string
}

export interface LemonRecordEditInput {
  date: string
  version: string
  title?: string
  summary?: string
  tags?: string[]
  entryHeading?: string
  content?: string
  newHeading?: string
}

export interface LemonRecordSessionInput {
  date: string
  session: string
  version?: string
}

export interface LemonRecordRemoveInput {
  date: string
  version: string
}

export interface LemonRecordEntryRemoveInput {
  date: string
  heading: string
  version: string
}

export interface LemonOpenLoopCreatePayload {
  title: string
  summary: string
  priority?: OpenLoopPriority
  due?: string | null
  dueReason?: string | null
  nextReview?: string | null
  reporter?: string
  tags: string[]
  sections: Record<string, string>
}

export interface LemonOpenLoopCreateInput extends LemonOpenLoopCreatePayload {
  group: OpenLoopGroup
}

export interface LemonOpenLoopUpdateInput {
  id: string
  version: string
  title?: string
  summary?: string
  priority?: OpenLoopPriority
  due?: string | null
  dueReason?: string | null
  nextReview?: string | null
  reporter?: string
  tags?: string[]
  sections?: Record<string, string>
  changeNote?: string
}

export interface LemonOpenLoopReviewInput {
  id: string
  version: string
  note: string
  nextReview?: string | null
}

export interface LemonOpenLoopRemoveInput {
  id: string
  version: string
}

export interface LemonOpenLoopMoveInput {
  id: string
  version: string
  targetGroup: OpenLoopGroup
  create: LemonOpenLoopCreatePayload
}

export interface LemonUserCreateInput {
  kind: UserKind
  dimension: UserDimension
  title: string
  tags: string[]
  sources: string[]
  sourceDate?: string | null
  sections: Record<string, string>
}

export interface LemonUserUpdateInput {
  id: string
  version: string
  title?: string
  dimension?: UserDimension
  tags?: string[]
  sections?: Record<string, string>
  changeNote?: string
}

export interface LemonUserSourceInput {
  id: string
  version: string
  source: string
  sourceDate?: string | null
  note?: string
}

export interface LemonUserConfirmInput {
  id: string
  version: string
  source: string
  sourceDate?: string | null
  note?: string
  dimension?: UserDimension
}

export interface LemonUserExpireInput {
  id: string
  version: string
  reason: string
}

export interface LemonRecordMutation {
  date: string
  path: string
  version: string
  changed: boolean
  created?: boolean
  entryAt?: string
}

export interface LemonMemoryMetric {
  key: string
  value: string | number
}

/** 面板用的模块清单；不是旧 runtime 的上下文 snapshot。 */
export interface LemonMemoryCatalog {
  status: LemonMemoryStatus
  generatedAt: string
  modules: Record<LemonMemoryModule, LemonMemoryEntrySummary[]>
  metrics: Record<LemonMemoryModule, LemonMemoryMetric[]>
  diagnostics: LemonMemoryDiagnostic[]
}

/** 分词检索结果里的一条检索词；channel 是分词来源，仅用于展示。 */
export interface LemonTokenDebugTerm {
  text: string
  weight: number
  tf: number
  channel?: string
}

/** 被分词器丢弃的词及原因。 */
export interface LemonTokenDebugDropped {
  text: string
  reason: string
}

/** 一条用户消息及其分词结果。 */
export interface LemonTokenDebugMessage {
  query: string
  updatedAt: number
  terms: LemonTokenDebugTerm[]
  dropped: LemonTokenDebugDropped[]
  posMode: boolean
}

/** 聊天视图「分词检索」tab 的数据：最近若干条用户消息。 */
export interface LemonTokenDebugResult {
  messages: LemonTokenDebugMessage[]
  segmenter: string
}
