/**
 * 对话内检索卡片（含历史消息上已落盘的检索摘要）的显隐状态。
 *
 * 默认关闭，只有对话检索开启且 `retrieval.showCard` 打开时才展示。
 * 设置页读取/保存后由 memory client 同步到这里，卡片订阅它实时显隐。
 */

let visible = false
const listeners = new Set<() => void>()

export function isRetrievalCardVisible(): boolean {
  return visible
}

export function setRetrievalCardVisible(value: boolean): void {
  if (visible === value) return
  visible = value
  for (const listener of listeners) listener()
}

export function subscribeRetrievalCardVisible(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
