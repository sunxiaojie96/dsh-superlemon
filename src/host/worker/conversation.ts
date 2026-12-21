/**
 * Worker 会话复用的决策层：只回答“这次新建还是恢复”，不碰 agent 生命周期。
 *
 * 状态存在工作区的 runtime/workers/state.json；会话本身由 dsh-agent 持久化。
 * 决策是纯函数，runner/service 只负责执行和落盘。
 */

import type {
  WorkerConversationConfig,
  WorkerConversationView,
} from '../../shared/worker.ts'

/** 持久化在每个 Worker state entry 里的会话快照。 */
export interface WorkerConversationState {
  sessionId: string
  /** 会话创建时间（ISO）；不是最后一次运行时间。 */
  startedAt: string
  /** 已经在这个会话里跑过多少次（含失败/超时）。 */
  runs: number
  /** 失败后标记：下一次必须新建。 */
  resetOnNextRun?: boolean
}

export type ConversationAction = 'new' | 'reuse'

export type ConversationReason =
  | 'off'
  | 'reset'
  | 'missing'
  | 'invalid'
  | 'age'
  | 'runs'
  | 'archived'
  | 'reuse'

export interface ConversationPlan {
  action: ConversationAction
  /** reuse 时是旧会话；new 时为 null（由 service 生成）。 */
  sessionId: string | null
  startedAt: string | null
  reason: ConversationReason
}

/** 时间/次数上限是否已经超过；reset 不算“过期”，单独处理。 */
export function conversationExpired(
  config: WorkerConversationConfig,
  state: WorkerConversationState | null,
  now: Date,
): boolean {
  if (state === null) return false
  if (config.maxAgeHours !== null) {
    const started = Date.parse(state.startedAt)
    if (!Number.isFinite(started)) return true
    if (now.getTime() - started >= config.maxAgeHours * 3_600_000) return true
  }
  if (config.maxRuns !== null && state.runs >= config.maxRuns) return true
  return false
}

/** 这次运行是新建还是复用；优先级：关闭 → 失败重置 → 无会话 → 时间/次数。 */
export function planConversation(
  config: WorkerConversationConfig,
  state: WorkerConversationState | null,
  now: Date,
  archived = false,
): ConversationPlan {
  if (!config.reuse) return { action: 'new', sessionId: null, startedAt: null, reason: 'off' }
  if (state === null || state.sessionId === '') return { action: 'new', sessionId: null, startedAt: null, reason: 'missing' }
  if (state.resetOnNextRun === true) return { action: 'new', sessionId: null, startedAt: null, reason: 'reset' }
  const started = Date.parse(state.startedAt)
  if (!Number.isFinite(started)) return { action: 'new', sessionId: null, startedAt: null, reason: 'invalid' }
  if (config.maxAgeHours !== null && now.getTime() - started >= config.maxAgeHours * 3_600_000) {
    return { action: 'new', sessionId: null, startedAt: null, reason: 'age' }
  }
  if (config.maxRuns !== null && state.runs >= config.maxRuns) {
    return { action: 'new', sessionId: null, startedAt: null, reason: 'runs' }
  }
  // 用户归档过的会话不再拿来跑：否则 Worker 会继续写一个用户以为已经收起来、
  // 左侧也看不到的会话。归档只影响“复用”，不会删除旧会话。
  if (archived) return { action: 'new', sessionId: null, startedAt: null, reason: 'archived' }
  return { action: 'reuse', sessionId: state.sessionId, startedAt: state.startedAt, reason: 'reuse' }
}

/** 面板/工具看到的视图；expired 只看时间/次数，reset 单独展示。 */
export function conversationView(
  config: WorkerConversationConfig,
  state: WorkerConversationState | null,
  now: Date,
): WorkerConversationView {
  const plan = planConversation(config, state, now)
  return {
    ...config,
    sessionId: state?.sessionId ?? null,
    startedAt: state?.startedAt ?? null,
    runs: state?.runs ?? 0,
    expired: conversationExpired(config, state, now),
    nextAction: plan.action,
    resetOnNextRun: state?.resetOnNextRun === true,
  }
}

/**
 * resume 失败是不是因为会话被别的写者占用。
 *
 * DSH 在宿主里已经有活跃写句柄时拒绝再次打开（`SessionAlreadyOwnedError`）。
 * 最常见的来源是用户在侧栏里打开了这个会话——GUI 的 agent 会把写句柄一直占着；
 * 这种占用不会自己释放，宿主重启前 Worker 都无法复用这个会话，只能新建。
 */
export function isSessionHeld(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  if (error.name === 'SessionAlreadyOwnedError') return true
  return error.message.includes('already owned by an active write handle')
}

export interface ConversationRunResult {
  sessionId: string
  mode: 'new' | 'reuse'
  failed: boolean
}

/** 一次运行结束后的会话快照；service 只负责调用和落盘。 */
export function settleConversation(
  config: WorkerConversationConfig,
  current: WorkerConversationState | null,
  startedAt: string,
  result: ConversationRunResult,
): WorkerConversationState {
  const fresh: WorkerConversationState = {
    sessionId: result.sessionId !== '' ? result.sessionId : (current?.sessionId ?? ''),
    startedAt,
    runs: 1,
    ...(result.failed && config.onFailure === 'fresh' ? { resetOnNextRun: true as const } : {}),
  }
  if (result.mode === 'new' || current === null) return fresh
  if (result.sessionId !== '' && result.sessionId !== current.sessionId) return fresh
  if (result.failed && config.onFailure === 'fresh') {
    return { ...current, resetOnNextRun: true }
  }
  const next = { ...current }
  delete next.resetOnNextRun
  return next
}
