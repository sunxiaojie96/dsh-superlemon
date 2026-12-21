/** 对话尾部的本轮记忆活动卡片：按模块列出 Agent 查看/更新了什么，点击跳转并高亮。 */

import { useCallback, useMemo, useState, useSyncExternalStore } from 'react'
import { ChevronDown, Eye, Pencil, Sparkles } from 'lucide-react'
import type { TabId } from '../panel/types.ts'
import {
  groupMemoryActivity,
  selectMemoryActivityFromEvents,
  type MemoryActivityGroup,
  type MemoryActivityEventFeed,
  type MemoryActivityEventWindowLike,
  type MemoryActivityTurnLocation,
  type MemoryTabId,
} from './memory-activity.ts'
import {
  isMemoryActivityVisible,
  subscribeMemoryActivityVisible,
} from './visibility.ts'

export interface MemoryActivityCardProps {
  /** ui-chat TurnTailOwnerProps 的 turn 字段。 */
  turn?: MemoryActivityTurnLocation
  /** TurnTailOwnerProps 的 seq 字段；Turn 没有记录结束位置时兜底。 */
  seq?: number
  t: (key: string) => string
  onOpen?: (tab: TabId, key?: string) => void
  /** 会话事件窗口来源；PTC 内嵌工具调用只在这里可见，由对话槽注入。 */
  getEventFeed?: () => MemoryActivityEventFeed | undefined
}

const EMPTY_WINDOW: MemoryActivityEventWindowLike = { entries: [] }

const TAB_LABEL_KEYS: Record<MemoryTabId, string> = {
  'open-loops': 'tabs.openLoops',
  knowledge: 'tabs.knowledge',
  experience: 'tabs.experience',
  'user-cognition': 'tabs.userCognition',
  facts: 'tabs.facts',
}

function countAction(groups: readonly MemoryActivityGroup[], action: 'viewed' | 'updated'): number {
  let count = 0
  for (const group of groups) {
    for (const item of group.items) {
      if (item[action]) count += 1
    }
  }
  return count
}

export function MemoryActivityCard({ turn, seq, t, onOpen, getEventFeed }: MemoryActivityCardProps) {
  const [collapsed, setCollapsed] = useState(false)
  const visible = useSyncExternalStore(
    subscribeMemoryActivityVisible,
    isMemoryActivityVisible,
    isMemoryActivityVisible,
  )
  const feed = getEventFeed?.()
  const subscribe = useCallback(
    (listener: () => void) => (feed === undefined ? () => {} : feed.subscribe(listener)),
    [feed],
  )
  const getSnapshot = useCallback(() => feed?.getSnapshot() ?? EMPTY_WINDOW, [feed])
  const eventWindow = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const endSeq = turn?.end?.seq ?? seq
  const records = useMemo(
    () => selectMemoryActivityFromEvents(eventWindow.entries, turn?.turn, endSeq),
    [eventWindow.entries, turn?.turn, endSeq],
  )
  if (!visible || turn === undefined || records.length === 0) return null
  const groups = groupMemoryActivity(records)
  const viewedCount = countAction(groups, 'viewed')
  const updatedCount = countAction(groups, 'updated')
  const toggleLabel = collapsed ? t('memoryActivity.expand') : t('memoryActivity.collapse')

  return (
    <div className="dma-card" data-lemon-memory-activity="">
      <button
        type="button"
        className="dma-head"
        aria-expanded={!collapsed}
        aria-label={toggleLabel}
        title={toggleLabel}
        onClick={() => setCollapsed((value) => !value)}
      >
        <span className="dma-mark" aria-hidden="true">
          <Sparkles size={13} strokeWidth={1.9} />
        </span>
        <span className="dma-title">{t('memoryActivity.title')}</span>
        <span className="dma-counts">
          {viewedCount > 0 ? (
            <span
              className="dma-count is-view"
              title={t('memoryActivity.viewCount').replace('{n}', String(viewedCount))}
              aria-label={t('memoryActivity.viewCount').replace('{n}', String(viewedCount))}
            >
              <Eye size={12} strokeWidth={1.9} aria-hidden="true" />
              <span>{t('memoryActivity.viewCount').replace('{n}', String(viewedCount))}</span>
            </span>
          ) : null}
          {updatedCount > 0 ? (
            <span
              className="dma-count is-update"
              title={t('memoryActivity.updateCount').replace('{n}', String(updatedCount))}
              aria-label={t('memoryActivity.updateCount').replace('{n}', String(updatedCount))}
            >
              <Pencil size={12} strokeWidth={1.9} aria-hidden="true" />
              <span>{t('memoryActivity.updateCount').replace('{n}', String(updatedCount))}</span>
            </span>
          ) : null}
        </span>
        <ChevronDown
          size={13}
          strokeWidth={1.9}
          className={collapsed ? 'dma-chevron is-collapsed' : 'dma-chevron'}
          aria-hidden="true"
        />
      </button>

      {collapsed ? null : (
        <div className="dma-groups">
          {groups.map((group) => (
              <div className="dma-group" key={group.tab}>
                <div className="dma-group-label">
                  <span className="dma-group-name">{t(TAB_LABEL_KEYS[group.tab])}</span>
                  <span className="dma-group-count">{group.items.length}</span>
                </div>
                <div className="dma-items">
                  {group.items.map((item) => {
                    const label = item.title === item.id ? item.id : `${item.id} ${item.title}`
                    const content = (
                      <>
                        <span className="dma-badges">
                          {item.viewed ? (
                            <span
                              className="dma-action is-view"
                              role="img"
                              title={t('memoryActivity.view')}
                              aria-label={t('memoryActivity.view')}
                            >
                              <Eye size={12} strokeWidth={1.9} aria-hidden="true" />
                            </span>
                          ) : null}
                          {item.updated ? (
                            <span
                              className="dma-action is-update"
                              role="img"
                              title={t('memoryActivity.update')}
                              aria-label={t('memoryActivity.update')}
                            >
                              <Pencil size={12} strokeWidth={1.9} aria-hidden="true" />
                            </span>
                          ) : null}
                          {item.unchanged ? (
                            <span className="dma-badge is-muted">{t('memoryActivity.unchanged')}</span>
                          ) : null}
                          {item.deleted ? (
                            <span className="dma-badge is-deleted">{t('memoryActivity.deleted')}</span>
                          ) : null}
                        </span>
                        <span className="dma-item-text" title={label}>
                          {label}
                        </span>
                      </>
                    )
                    const key = `${item.id}:${item.title}`
                    if (onOpen === undefined || item.key === undefined) {
                      return (
                        <span className="dma-item is-static" key={key}>
                          {content}
                        </span>
                      )
                    }
                    return (
                      <button
                        type="button"
                        className="dma-item"
                        key={key}
                        title={t('memoryActivity.openHint')}
                        onClick={() => onOpen(group.tab, item.key)}
                      >
                        {content}
                      </button>
                    )
                  })}
                </div>
              </div>
          ))}
        </div>
      )}
    </div>
  )
}
