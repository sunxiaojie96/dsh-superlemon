/** 面板外部的入口（侧边栏运行状态、模块之间互相跳转）用来请求打开某个顶层 tab。 */

import type { TabId } from './types.ts'

export const TAB_STORAGE_KEY = 'dsh-superlemon.memory.tab'
export const OPEN_TAB_EVENT = 'dsh-superlemon:open-tab'

export interface OpenTabDetail {
  tab: TabId
  /** 跳转时要聚焦的对象：泳道 key 或关系图节点 key。 */
  focus?: string
  /** 记忆条目所属工作区；面板据此先切换工作区，再聚焦目标。 */
  workspace?: { id: string; title?: string }
}

export interface PanelFocusRequest {
  key: string
  workspace?: { id: string; title?: string }
}

let pendingFocus: (PanelFocusRequest & { tab: TabId }) | null = null

/** 先写存储，保证面板尚未挂载时也能在首次渲染恢复到目标 tab。 */
export function requestPanelTab(
  tab: TabId,
  focus?: string,
  workspace?: { id: string; title?: string },
): void {
  pendingFocus =
    focus === undefined
      ? null
      : {
          tab,
          key: focus,
          ...(workspace === undefined ? {} : { workspace }),
        }
  try {
    globalThis.localStorage?.setItem(TAB_STORAGE_KEY, tab)
  } catch {
    // 隐私模式下只依赖事件；面板已挂载时仍然能切换。
  }

  if (typeof window === 'undefined') return
  // 放到下一轮事件循环：layout 选中面板后 React 可能还没来得及挂载监听。
  window.setTimeout(() => {
    const detail: OpenTabDetail =
      focus === undefined
        ? { tab }
        : { tab, focus, ...(workspace === undefined ? {} : { workspace }) }
    window.dispatchEvent(new CustomEvent<OpenTabDetail>(OPEN_TAB_EVENT, { detail }))
  }, 0)
}

/** 目标 tab 刚挂载时取一次挂起的聚焦目标；取过就清空，避免重复闪烁。 */
/** 把泳道 key（`worker:ws\0name` / `job:ws\0name`）里的行名取出来：'
 * Worker 列表按名字定位卡片，脚本任务列表同理。 */
export function focusRowName(focus: string): string {
  const body = focus.replace(/^(?:job|worker):/, '')
  const cut = Math.max(body.lastIndexOf('\u0000'), body.lastIndexOf('|'))
  return cut === -1 ? body : body.slice(cut + 1)
}

export function consumePanelFocus(tab: TabId): string | null {
  if (pendingFocus === null || pendingFocus.tab !== tab) return null
  const key = pendingFocus.key
  pendingFocus = null
  return key
}

/** 取走挂起的聚焦请求，连同它要求的工作区。 */
export function consumePanelFocusRequest(tab: TabId): PanelFocusRequest | null {
  if (pendingFocus === null || pendingFocus.tab !== tab) return null
  const { key, workspace } = pendingFocus
  pendingFocus = null
  return workspace === undefined ? { key } : { key, workspace }
}
