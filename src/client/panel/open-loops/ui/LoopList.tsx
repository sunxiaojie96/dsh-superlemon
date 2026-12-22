/** 中间栏：条目列表。第二行是宿主按组算好的预览句。 */

import type { KeyboardEvent } from 'react'
import { DeleteAction } from '../../components/DeleteAction.tsx'
import { fill } from '../../utils/format.ts'
import { dueBadge, priorityLabel, priorityTone, staleLabel } from '../model/format.ts'
import type { LoopListItem, LoopSort } from '../model/types.ts'

interface LoopListProps {
  items: readonly LoopListItem[]
  selectedId: string | null
  onSelect: (id: string) => void
  today: string
  sort: LoopSort
  onSort: (sort: LoopSort) => void
  query: string
  t: (key: string) => string
  onDelete?: (item: LoopListItem) => void
  flashId?: string | null
  searching?: boolean
  sortDisabled?: boolean
}

const SORTS: readonly LoopSort[] = ['score', 'review', 'due', 'updated']

export function LoopList({
  items,
  selectedId,
  onSelect,
  today,
  sort,
  onSort,
  query,
  t,
  onDelete,
  flashId = null,
  searching = false,
  sortDisabled = false,
}: LoopListProps) {
  // ↑↓ 在条目之间移动，聚焦和选中一起走，跟随现有列表的键盘习惯。
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-loop-id]'),
    )
    const index = buttons.findIndex((button) => button === document.activeElement)
    if (index < 0) return
    event.preventDefault()
    const next = buttons[event.key === 'ArrowDown' ? Math.min(index + 1, buttons.length - 1) : Math.max(index - 1, 0)]
    next?.focus()
    next?.click()
  }

  const empty =
    query.trim() === ''
      ? t('openLoops.list.empty')
      : searching
        ? t('modules.searching')
        : t('openLoops.list.emptySearch')

  return (
    <div className="dmp-ol-list">
      <div className="dmp-ol-list-head">
        <label className="dmp-ol-sort">
          <span>{t('openLoops.sort.label')}</span>
          <select
            value={sort}
            disabled={sortDisabled}
            onChange={(event) => onSort(event.target.value as LoopSort)}
          >
            {SORTS.map((mode) => (
              <option key={mode} value={mode}>
                {t(`openLoops.sort.${mode}`)}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="dmp-ol-rows" role="listbox" aria-label={t('openLoops.list.aria')} onKeyDown={onKeyDown}>
        {items.length === 0 ? (
          <div className="dmp-ol-list-empty">
            <p>{empty}</p>
          </div>
        ) : (
          items.map((item) => {
            const active = item.id === selectedId
            const due = dueBadge(item, today, t)
            const stale = staleLabel(item, today, t)
            return (
              <div
                key={item.id}
                className={onDelete === undefined ? 'dmp-row-wrap' : 'dmp-row-wrap has-actions'}
                role="presentation"
              >
                <button
                  type="button"
                  role="option"
                  data-loop-id={item.id}
                  data-flash-id={item.id}
                  aria-selected={active}
                  aria-current={active ? 'true' : undefined}
                  className={`dmp-ol-row${active ? ' is-active' : ''}${flashId === item.id ? ' is-flash' : ''}`}
                  onClick={() => onSelect(item.id)}
                >
                  <span className="dmp-ol-row-top">
                    <span className="dmp-ol-badge" data-group={item.group}>
                      {item.group}
                    </span>
                    <span className="dmp-ol-row-title">{item.title}</span>
                  </span>
                  <span className="dmp-ol-row-preview">{item.preview}</span>
                  <span className="dmp-ol-row-meta">
                    <span className="dmp-ol-id">{item.id}</span>
                    {due ? <span className={`dmp-ol-due is-${due.tone}`}>{due.label}</span> : null}
                    {item.priority ? <span className="dmp-ol-pri" data-pri={priorityTone(item.priority)}>{priorityLabel(item, t)}</span> : null}
                    {item.reporter ? <span className="dmp-ol-reporter">{item.reporter}</span> : null}
                    {stale ? <span className="dmp-ol-stale">{stale}</span> : null}
                  </span>
                </button>
                {onDelete === undefined ? null : (
                  <div className="dmp-row-delete">
                    <DeleteAction
                      label={t('action.delete')}
                      message={fill(t('delete.openLoop'), item.title)}
                      onConfirm={() => onDelete(item)}
                      t={t}
                    />
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
