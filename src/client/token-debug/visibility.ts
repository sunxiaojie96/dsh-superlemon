/**
 * 「分词检索」tab 的显隐状态。
 *
 * 默认关闭，避免对话检索关闭时「分词检索」tab 闪现或残留。
 * 设置页读取/保存后，memory client 会把对话检索与 `showTokenDebug` 的合成结果写进这里；
 * 聊天入口订阅它，动态注册/注销 `conversation.view`，不重载宿主。
 */

let visible = false
const listeners = new Set<() => void>()

export function isTokenDebugVisible(): boolean {
  return visible
}

export function setTokenDebugVisible(value: boolean): void {
  if (visible === value) return
  visible = value
  for (const listener of listeners) listener()
}

export function subscribeTokenDebugVisible(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
