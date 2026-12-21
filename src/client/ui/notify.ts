/**
 * 插件级轻提示：模块级 store，任何客户端模块都可以调用 notify()。
 *
 * 不依赖 React，面板根部挂一次 <NoticeHost /> 即可；整个页面共享同一个队列，
 * 连续相同文案自动去重、最多同时显示 3 条、到点自动消失。
 */

export type NoticeTone = 'plain' | 'warning' | 'success'

export interface NoticeItem {
  id: number
  tone: NoticeTone
  text: string
  holdMs: number
}

export interface NoticeOptions {
  tone?: NoticeTone
  holdMs?: number
}

const HOLD_MS: Record<NoticeTone, number> = { plain: 3600, warning: 6000, success: 3600 }
const MAX_VISIBLE = 3
const MAX_TEXT_LENGTH = 300

let sequence = 0
let items: readonly NoticeItem[] = []
const listeners = new Set<() => void>()
const timers = new Map<number, ReturnType<typeof setTimeout>>()

function emit(): void {
  for (const listener of [...listeners]) listener()
}

/** 推一条轻提示；返回提示 id（空文案返回 0）。 */
export function notify(text: string, options: NoticeOptions = {}): number {
  const trimmed = text.trim()
  if (trimmed === '') return 0
  const tone = options.tone ?? 'plain'
  const last = items[items.length - 1]
  if (last !== undefined && last.text === trimmed && last.tone === tone) return last.id

  sequence += 1
  const id = sequence
  const item: NoticeItem = {
    id,
    tone,
    text: trimmed.length > MAX_TEXT_LENGTH ? `${trimmed.slice(0, MAX_TEXT_LENGTH)}…` : trimmed,
    holdMs: options.holdMs ?? HOLD_MS[tone],
  }
  items = [...items.slice(-(MAX_VISIBLE - 1)), item]
  const timer = setTimeout(() => {
    timers.delete(id)
    dismissNotice(id)
  }, item.holdMs)
  ;(timer as unknown as { unref?: () => void }).unref?.()
  timers.set(id, timer)
  emit()
  return id
}

/** 关闭一条提示。 */
export function dismissNotice(id: number): void {
  const timer = timers.get(id)
  if (timer !== undefined) {
    clearTimeout(timer)
    timers.delete(id)
  }
  const next = items.filter((item) => item.id !== id)
  if (next.length === items.length) return
  items = next
  emit()
}

export function getNotices(): readonly NoticeItem[] {
  return items
}

export function subscribeNotices(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** 清空队列（测试用）。 */
export function resetNotices(): void {
  for (const timer of timers.values()) clearTimeout(timer)
  timers.clear()
  items = []
  emit()
}
