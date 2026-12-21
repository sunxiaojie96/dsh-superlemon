/**
 * 对话尾部「本轮记忆活动」卡片的显隐状态。
 *
 * 设置页读取/保存设置后，memory client 会把最新的 `showMemoryActivity` 写进这里；
 * 卡片订阅它实时显隐，不重载宿主。
 */

let visible = true
const listeners = new Set<() => void>()

export function isMemoryActivityVisible(): boolean {
  return visible
}

export function setMemoryActivityVisible(value: boolean): void {
  if (visible === value) return
  visible = value
  for (const listener of listeners) listener()
}

export function subscribeMemoryActivityVisible(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
