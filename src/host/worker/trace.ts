/**
 * 会话事件归纳：把 DSH 的事件日志压成运行中的最新动作与一次运行的执行步骤。
 *
 * 只读事件，不碰会话本身；实时跟踪与历史回看共用同一套规则，保证两处看到的
 * 工具名、参数摘要和成功/失败状态一致。
 */

import type {
  WorkerLatestAction,
  WorkerProcessResult,
  WorkerProcessStep,
} from '../../shared/worker.ts'

export interface TraceEventData {
  callId?: string
  name?: string
  arguments?: string
  reason?: { kind?: string }
  error?: { name?: string; code?: string; reason?: string }
  usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number }
  message?: {
    content?: readonly { type?: string; text?: string }[]
    toolCallId?: string
    isError?: boolean
  }
}

export interface TraceEvent {
  type: string
  seq?: number
  /** DSH 事件时间，Unix epoch 毫秒。 */
  time?: number
  data?: TraceEventData
}

/** 实时跟踪只需要顺序读事件，不关心会话的实现细节。 */
export interface TraceSource {
  /** 下一个可用序号；当前可读区间是 [start, seq)。 */
  readonly seq: number
  eventAt(seq: number): TraceEvent | undefined
}

/** 一次运行最多保留的步骤数；更早的步骤被丢弃并标记 truncated。 */
export const PROCESS_STEP_LIMIT = 200

const ACTION_TEXT_LIMIT = 180
const TOOL_PREVIEW_LIMIT = 140
const STEP_TEXT_LIMIT = 4000
const STEP_ARGS_LIMIT = 2000
const STEP_RESULT_LIMIT = 2000

interface PendingCall {
  name: string
  preview: string
  stepIndex: number
  startedAtMs: number | undefined
}

export interface TraceState {
  cursor: number
  latest: WorkerLatestAction | null
  steps: WorkerProcessStep[]
  pending: Map<string, PendingCall>
  total: number
  truncated: boolean
  collectSteps: boolean
  /** 当前 latest 对应的工具 callId，用来匹配 tool/result。 */
  latestCallId: string | null
}

export function createTraceState(fromSeq: number, collectSteps: boolean): TraceState {
  return {
    cursor: fromSeq,
    latest: null,
    steps: [],
    pending: new Map(),
    total: 0,
    truncated: false,
    collectSteps,
    latestCallId: null,
  }
}

/**
 * 从 `state.cursor` 读到会话当前的结尾，推进最新动作；返回最新的动作。
 * 实时循环里每隔一小段时间调用一次，每次只处理新追加的事件。
 */
export function advanceTrace(state: TraceState, session: TraceSource): WorkerLatestAction | null {
  const end = session.seq
  while (state.cursor < end) {
    const seq = state.cursor
    state.cursor += 1
    const event = session.eventAt(seq)
    if (event !== undefined) applyTraceEvent(state, event, seq)
  }
  return state.latest
}

/** 两个最新动作是否应按“有变化”通知客户端。 */
export function actionKeyOf(action: WorkerLatestAction | null): string {
  if (action === null) return ''
  return [
    action.seq,
    action.phase,
    action.tool ?? '',
    action.ok === undefined ? '-' : action.ok ? '1' : '0',
    action.text,
  ].join('|')
}

/** 把一段按时间顺序排列的事件归纳成执行步骤。 */
export function collectProcessSteps(
  events: readonly TraceEvent[],
): Pick<WorkerProcessResult, 'steps' | 'total' | 'truncated'> {
  const state = createTraceState(0, true)
  events.forEach((event, index) => {
    applyTraceEvent(state, event, typeof event.seq === 'number' ? event.seq : index)
  })
  return { steps: state.steps, total: state.total, truncated: state.truncated }
}

function applyTraceEvent(state: TraceState, event: TraceEvent, seq: number): void {
  const at = isoTime(event.time)
  switch (event.type) {
    case 'turn/start':
    case 'step/start': {
      // “最新动作”保留上一条实质动作（工具调用或回复）。模型每步的 step/start
      // 很密集，工具调用/结果往往只隔几十毫秒；若这里覆盖成 thinking，轮询几乎
      // 永远只能采到“思考中”。只有开始运行或新一轮开始时才显示思考中。
      if (state.latest === null || state.latest.phase === 'ending') {
        state.latest = { seq, at, phase: 'thinking', text: '' }
      }
      state.latestCallId = null
      break
    }
    case 'assistant/message': {
      const thinking = reasoningText(event.data?.message?.content)
      if (thinking !== '' && state.collectSteps) {
        pushStep(state, {
          seq,
          at,
          kind: 'thinking',
          text: clip(thinking, STEP_TEXT_LIMIT),
        })
      }
      const text = contentText(event.data?.message?.content)
      if (text === '') break
      state.latest = { seq, at, phase: 'reply', text: clip(oneLine(text), ACTION_TEXT_LIMIT) }
      state.latestCallId = null
      if (state.collectSteps) {
        pushStep(state, {
          seq,
          at,
          kind: 'reply',
          text: clip(text, STEP_TEXT_LIMIT),
        })
      }
      break
    }
    case 'tool/call': {
      const name = typeof event.data?.name === 'string' && event.data.name !== ''
        ? event.data.name
        : 'tool'
      const rawArgs = typeof event.data?.arguments === 'string' ? event.data.arguments : ''
      const preview = clip(oneLine(rawArgs), TOOL_PREVIEW_LIMIT)
      state.latest = { seq, at, phase: 'tool', tool: name, text: preview }
      const callId = typeof event.data?.callId === 'string' && event.data.callId !== ''
        ? event.data.callId
        : null
      state.latestCallId = callId
      if (state.collectSteps) {
        const stepIndex = pushStep(state, {
          seq,
          at,
          kind: 'tool',
          tool: name,
          text: preview,
          args: clip(rawArgs, STEP_ARGS_LIMIT),
        })
        if (callId !== null) {
          state.pending.set(callId, {
            name,
            preview,
            stepIndex,
            startedAtMs: event.time,
          })
        }
      }
      break
    }
    case 'tool/result': {
      const message = event.data?.message
      const callId = typeof message?.toolCallId === 'string' ? message.toolCallId : ''
      const pending = callId !== '' ? state.pending.get(callId) : undefined
      const ok = message?.isError !== true
      const resultText = contentText(message?.content)
        || (typeof event.data?.error?.reason === 'string' ? event.data.error.reason : '')
      if (pending !== undefined && callId !== '') {
        state.pending.delete(callId)
        if (state.collectSteps) {
          const step = state.steps[pending.stepIndex]
          if (step !== undefined) {
            step.ok = ok
            step.result = clip(resultText, STEP_RESULT_LIMIT)
            if (
              pending.startedAtMs !== undefined
              && typeof event.time === 'number'
              && Number.isFinite(event.time)
            ) {
              step.durationMs = Math.max(0, event.time - pending.startedAtMs)
            }
          }
        }
      }
      if (
        state.latest !== null
        && state.latest.phase === 'tool'
        && state.latestCallId !== null
        && callId !== ''
        && state.latestCallId === callId
      ) {
        state.latest = { ...state.latest, seq, at, ok }
        state.latestCallId = null
      }
      break
    }
    case 'turn/end': {
      state.latest = { seq, at, phase: 'ending', text: '' }
      state.latestCallId = null
      break
    }
    default:
      break
  }
}

/** 追加一步并返回裁剪后它在 state.steps 里的真实下标。 */
function pushStep(state: TraceState, step: WorkerProcessStep): number {
  state.total += 1
  state.steps.push(step)
  if (state.steps.length <= PROCESS_STEP_LIMIT) return state.steps.length - 1
  const drop = state.steps.length - PROCESS_STEP_LIMIT
  state.steps.splice(0, drop)
  state.truncated = true
  for (const call of state.pending.values()) call.stepIndex -= drop
  return state.steps.length - 1
}

function isoTime(time: number | undefined): string {
  if (typeof time === 'number' && Number.isFinite(time)) {
    try {
      return new Date(time).toISOString()
    } catch {
      // 时间戳非法时退回当前时间。
    }
  }
  return new Date().toISOString()
}

function contentText(content: readonly { type?: string; text?: string }[] | undefined): string {
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n').trim()
}

function reasoningText(content: readonly { type?: string; text?: string }[] | undefined): string {
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue
    if (
      (block.type === 'reasoning' || block.type === 'thinking')
      && typeof block.text === 'string'
    ) {
      parts.push(block.text)
    }
  }
  return parts.join('\n').trim()
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function clip(value: string, limit: number): string {
  if (value.length <= limit) return value
  return `${value.slice(0, limit)}…`
}
