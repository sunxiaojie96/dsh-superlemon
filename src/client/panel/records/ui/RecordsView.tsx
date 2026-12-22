/**
 * 日记录：按月份筛，左侧列表一天一条，右侧是当天的摘要和按时间排的条目。
 * 结构来自 rules/records/日记录.md：标题 + 今日摘要 + ## 记录 下的 ### HH:MM。
 *
 * 数据由 ../containers/RecordsPage.tsx 通过 useRecords 注入：列表用快照摘要，
 * 详情按 path 懒加载，写操作（摘要 / 条目 / 整天内容）都落到宿主文件。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { CalendarDays, CalendarRange, Check, Clock, Copy, Layers, ListChecks, MessageSquare, Pencil, Plus } from 'lucide-react'
import { DeleteAction } from '../../components/DeleteAction.tsx'
import { Markdown } from '../../components/Markdown.tsx'
import { RefreshButton } from '../../components/RefreshButton.tsx'
import { notify } from '../../../ui/notify.ts'
import { StatsPanel } from '../../components/StatsPanel.tsx'
import type { SectionProps } from '../../types.ts'
import { fill, shortDate } from '../../utils/format.ts'
import { RecordEditor } from './RecordEditor.tsx'
import { RecordQuickEditor } from './RecordQuickEditor.tsx'
import type { RecordsState } from '../data/useRecords.ts'
import type { LoadedRecord, RecordListItem } from '../model/types.ts'
import { useFlashFocus } from '../../useFlashFocus.ts'
import { selectRankedItems } from '../../data/panel-search.ts'
import { usePanelSearch } from '../../data/usePanelSearch.ts'

function weekdayIndex(date: string): number {
  const parsed = new Date(`${date}T00:00:00Z`)
  return Number.isNaN(parsed.getTime()) ? 0 : parsed.getUTCDay()
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function RecordDetail({
  record,
  t,
  onEdit,
  onEditSummary,
  onEditEntry,
  onDeleteEntry,
  onAddEntry,
  onDeleteDay,
}: {
  record: LoadedRecord
  t: (key: string) => string
  onEdit: () => void
  onEditSummary: () => void
  onEditEntry: (index: number) => void
  onDeleteEntry: (index: number) => void
  onAddEntry: () => void
  onDeleteDay: () => void
}) {
  const [copied, setCopied] = useState(false)
  const weekday = t(`records.weekday.${weekdayIndex(record.date)}`)

  const copyPath = (): void => {
    const clipboard = navigator.clipboard
    if (!clipboard) return
    void clipboard
      .writeText(record.path)
      .then(() => {
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1500)
        notify(t('modules.copied'))
      })
      .catch(() => notify(t('notice.copyFailed'), { tone: 'warning' }))
  }

  return (
    <div className="dmp-mem-detail">
      <header className="dmp-mem-detail-head">
        <div className="dmp-mem-detail-title-wrap">
          <h2 className="dmp-mem-detail-title">{record.date}</h2>
        </div>
        <div className="dmp-mem-actions">
          <button type="button" className="dmp-mem-action" onClick={onEdit}>
            <Pencil size={13} strokeWidth={1.8} aria-hidden="true" />
            <span>{t('action.edit')}</span>
          </button>
          <button type="button" className="dmp-mem-action" onClick={copyPath}>
            {copied ? <Check size={13} strokeWidth={2} aria-hidden="true" /> : <Copy size={13} strokeWidth={1.8} aria-hidden="true" />}
            <span>{copied ? t('modules.copied') : t('modules.copyPath')}</span>
          </button>
          <DeleteAction
            label={t('action.delete')}
            message={fill(t('delete.day'), record.date)}
            onConfirm={onDeleteDay}
            t={t}
          />
        </div>
      </header>

      <div className="dmp-mem-chips">
        <span className="dmp-mem-chip">{weekday}</span>
        <span className="dmp-mem-chip is-metric">
          <span className="dmp-mem-chip-label">{t('records.stats.entries')}</span>
          <strong>{record.entries.length}</strong>
        </span>
        {record.sessions.length > 0 ? (
          <span className="dmp-mem-chip">{fill(t('records.sessions'), record.sessions.length)}</span>
        ) : null}
        {record.tags.length > 0 ? (
          <span className="dmp-mem-chip-divider" aria-hidden="true" />
        ) : null}
        {record.tags.map((tag) => (
          <span className="dmp-mem-chip is-tag" key={`tag-${tag}`}>
            {tag}
          </span>
        ))}
      </div>

      <div className="dmp-rec-summary">
        <div className="dmp-rec-block-head">
          <span className="dmp-mem-metric-label">{t('records.summary')}</span>
          <button type="button" className="dmp-rec-block-action" onClick={onEditSummary}>
            <Pencil size={12} strokeWidth={1.8} aria-hidden="true" />
            <span>{t('action.edit')}</span>
          </button>
        </div>
        <p>{record.summary}</p>
      </div>

      {record.sessions.length > 0 ? (
        <div className="dmp-rec-sessions">
          <span className="dmp-mem-metric-label">{t('records.sessionsLabel')}</span>
          {record.sessions.map((session) => (
            <code key={session}>{session}</code>
          ))}
        </div>
      ) : null}

      <div className="dmp-rec-entries-head">
        <span className="dmp-mem-metric-label">{t('records.entriesHeading')}</span>
        <button type="button" className="dmp-rec-block-action is-accent" onClick={onAddEntry}>
          <Plus size={12} strokeWidth={1.8} aria-hidden="true" />
          <span>{t('records.editor.add')}</span>
        </button>
      </div>

      {record.entries.length === 0 ? (
        <div className="dmp-mem-empty">{t('records.editor.empty')}</div>
      ) : null}

      <div className="dmp-rec-timeline">
        {record.entries.map((entry, index) => (
          <article className="dmp-rec-entry" key={`${entry.time}-${entry.title}`}>
            <time>{entry.time}</time>
            <div className="dmp-rec-entry-body">
              <div className="dmp-rec-entry-head">
                <h4>{entry.title}</h4>
                <div className="dmp-rec-entry-actions">
                  <button
                    type="button"
                    className="dmp-rec-block-action"
                    onClick={() => onEditEntry(index)}
                  >
                    <Pencil size={12} strokeWidth={1.8} aria-hidden="true" />
                    <span>{t('action.edit')}</span>
                  </button>
                  <DeleteAction
                    label={t('action.delete')}
                    message={fill(t('delete.entry'), entry.title)}
                    onConfirm={() => onDeleteEntry(index)}
                    t={t}
                  />
                </div>
              </div>
              <Markdown source={entry.body} />
            </div>
          </article>
        ))}
      </div>
    </div>
  )
}

export interface RecordsViewProps extends SectionProps {
  data: RecordsState
}

export function RecordsView({ t, data, focus, active: tabActive }: RecordsViewProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const appliedFocusTick = useRef<number | null>(null)
  const { flashId, flash } = useFlashFocus(rootRef, tabActive)
  const {
    records,
    loading,
    error,
    warning,
    reload,
    searchEntries,
    details,
    detailLoading,
    detailError,
    clearDetailError,
    loadRecord,
    saveSummary,
    saveEntry,
    addEntry,
    deleteEntry,
    deleteRecord,
    saveRecord,
  } = data
  const [month, setMonth] = useState('all')
  const [query, setQuery] = useState('')
  const [selectedDate, setSelectedDate] = useState<string | null>(null)
  const [editorOpen, setEditorOpen] = useState(false)
  const [quickEdit, setQuickEdit] = useState<
    { kind: 'summary' } | { kind: 'entry'; index: number } | { kind: 'add' } | null
  >(null)
  const [detailAttempt, setDetailAttempt] = useState(0)

  const months = useMemo(() => {
    const map = new Map<string, number>()
    for (const record of records) {
      const key = record.date.slice(0, 7)
      map.set(key, (map.get(key) ?? 0) + 1)
    }
    return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]))
  }, [records])

  const searchResult = usePanelSearch(searchEntries, 'records', query, records)

  const visible = useMemo(() => {
    if (query.trim() === '') {
      const list = month === 'all' ? [...records] : records.filter((record) => record.date.startsWith(month))
      return list.sort((a, b) => b.date.localeCompare(a.date))
    }
    return selectRankedItems(
      records,
      searchResult.hitIds,
      (record) => record.date,
      (record) => month === 'all' || record.date.startsWith(month),
    )
  }, [month, query, records, searchResult.hitIds])

  const selected = visible.find((record) => record.date === selectedDate) ?? visible[0] ?? null
  const cached = selected ? details.get(selected.date) : undefined
  // 版本一致才敢用缓存；快照更新过就重新读一次。
  const detail = cached !== undefined && selected !== null && cached.version === selected.version ? cached : undefined

  // 面板跳转：回到「全部月份」并清掉搜索词，选中目标日期并高亮。
  const focusKey = focus?.key
  const focusTick = focus?.tick
  useEffect(() => {
    if (tabActive === false) return
    if (focusKey === undefined || focusTick === undefined) return
    if (appliedFocusTick.current === focusTick) return
    if (records.length === 0) return
    const target = records.find((record) => record.date === focusKey)
    if (target === undefined) return
    appliedFocusTick.current = focusTick
    setMonth('all')
    setQuery('')
    setSelectedDate(target.date)
    setEditorOpen(false)
    setQuickEdit(null)
    flash(target.date)
  }, [tabActive, focusKey, focusTick, records, flash])

  useEffect(() => {
    if (selected === null) return
    if (detail !== undefined) return
    if (detailLoading === selected.date) return
    if (detailError?.date === selected.date) return
    void loadRecord(selected)
  }, [detail, detailAttempt, detailError, detailLoading, loadRecord, selected])

  const stats = useMemo(() => {
    const entries = records.reduce((sum, record) => sum + record.entryCount, 0)
    const sessions = new Set(records.flatMap((record) => [...record.sessions])).size
    const latest = records.map((record) => record.date).sort((a, b) => b.localeCompare(a))[0]
    return [
      { label: t('records.stats.days'), hint: t('records.stats.days.hint'), value: String(records.length), icon: CalendarRange },
      { label: t('records.stats.entries'), hint: t('records.stats.entries.hint'), value: String(entries), icon: ListChecks },
      { label: t('records.stats.sessions'), hint: t('records.stats.sessions.hint'), value: String(sessions), icon: MessageSquare },
      { label: t('records.stats.latest'), hint: t('records.stats.latest.hint'), value: latest ? shortDate(latest) : '—', icon: Clock },
    ]
  }, [records, t])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const element = document.activeElement
    const typing =
      element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement ||
      (element instanceof HTMLElement && element.isContentEditable)
    if (event.key === '/' && !typing) {
      event.preventDefault()
      searchRef.current?.focus()
      return
    }
    if (event.key === 'Escape' && element === searchRef.current) setQuery('')
  }

  const retryDetail = (): void => {
    clearDetailError()
    setDetailAttempt((value) => value + 1)
  }

  const removeEntry = async (record: LoadedRecord, index: number): Promise<void> => {
    try {
      await deleteEntry(record, index)
      notify(fill(t('notice.deletedItem'), record.entries[index]?.title ?? record.title), { tone: 'success' })
    } catch (cause) {
      notify(fill(t('notice.failed'), messageOf(cause)), { tone: 'warning' })
    }
  }

  const removeDay = async (record: LoadedRecord): Promise<void> => {
    try {
      await deleteRecord(record)
      setSelectedDate(null)
      setEditorOpen(false)
      setQuickEdit(null)
      notify(fill(t('notice.deletedDay'), record.date), { tone: 'success' })
    } catch (cause) {
      notify(fill(t('notice.failed'), messageOf(cause)), { tone: 'warning' })
    }
  }

  const removeDayRow = async (record: RecordListItem): Promise<void> => {
    try {
      await deleteRecord(record)
      if (selectedDate === record.date) {
        setSelectedDate(null)
        setEditorOpen(false)
        setQuickEdit(null)
      }
      notify(fill(t('notice.deletedDay'), record.date), { tone: 'success' })
    } catch (cause) {
      notify(fill(t('notice.failed'), messageOf(cause)), { tone: 'warning' })
    }
  }

  if (loading && records.length === 0) {
    return (
      <div className="dmp-mem">
        <p className="dmp-module-intro">{t('intro.facts')}</p>
        <div className="dmp-module-state">{t('modules.loading')}</div>
      </div>
    )
  }

  if (error !== null && records.length === 0) {
    return (
      <div className="dmp-mem">
        <p className="dmp-module-intro">{t('intro.facts')}</p>
        <div className="dmp-module-state is-error">
          <p className="dmp-module-state-text">{error}</p>
          <button type="button" className="dmp-mem-action" onClick={reload}>
            {t('modules.retry')}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="dmp-mem" ref={rootRef} onKeyDown={onKeyDown}>
      <p className="dmp-module-intro">{t('intro.facts')}</p>

      {error !== null ? (
        <div className="dmp-module-banner is-danger">
          <span>{error}</span>
          <button type="button" className="dmp-mem-action" onClick={reload}>
            {t('modules.retry')}
          </button>
        </div>
      ) : null}
      {warning !== null ? <div className="dmp-module-banner is-warning">{warning}</div> : null}
      {searchResult.error !== null ? (
        <div className="dmp-module-banner is-danger">
          <span>{fill(t('modules.searchFailed'), searchResult.error)}</span>
          <button type="button" className="dmp-mem-action" onClick={searchResult.retry}>
            {t('modules.retry')}
          </button>
        </div>
      ) : null}

      <StatsPanel items={stats} />

      <div className="dmp-mem-toolbar">
        <span className="dmp-mem-scope">
          {month === 'all' ? t('records.filter.all') : month} · {fill(t('modules.count'), visible.length)}
        </span>
        <input
          ref={searchRef}
          type="search"
          className="dmp-mem-search"
          value={query}
          placeholder={t('records.search')}
          aria-label={t('records.search')}
          onChange={(event) => setQuery(event.target.value)}
        />
        <RefreshButton label={t('modules.refresh')} busy={loading} onClick={reload} />
      </div>

      <div className="dmp-mem-body">
        <nav className="dmp-mem-rail" aria-label={t('records.filter.aria')}>
          <div className="dmp-mem-rail-group">
            <button
              type="button"
              className={month === 'all' ? 'dmp-mem-rail-item is-active' : 'dmp-mem-rail-item'}
              onClick={() => setMonth('all')}
            >
              <Layers size={13} strokeWidth={1.8} className="dmp-mem-rail-icon" aria-hidden="true" />
              <span className="dmp-mem-rail-name">{t('records.filter.all')}</span>
              <span className="dmp-mem-rail-count">{records.length}</span>
            </button>
          </div>
          <div className="dmp-mem-rail-group">
            <div className="dmp-mem-rail-label">
              <CalendarDays size={12} strokeWidth={1.8} className="dmp-mem-rail-icon" aria-hidden="true" />
              {t('records.filter.months')}
            </div>
            {months.map(([key, count]) => (
              <button
                key={key}
                type="button"
                className={month === key ? 'dmp-mem-rail-item is-active' : 'dmp-mem-rail-item'}
                onClick={() => setMonth(key)}
              >
                <span className="dmp-mem-rail-name">{key}</span>
                <span className="dmp-mem-rail-count">{count}</span>
              </button>
            ))}
          </div>
        </nav>

        <div className="dmp-mem-list">
          <div className="dmp-mem-rows" role="listbox" aria-label={t('modules.list')}>
            {visible.length === 0 ? (
              <div className="dmp-mem-empty">
                <p>
                  {query.trim() === ''
                    ? t('records.empty')
                    : searchResult.loading
                      ? t('modules.searching')
                      : t('modules.emptySearch')}
                </p>
              </div>
            ) : (
              visible.map((record) => {
                const isActive = record.date === selected?.date
                return (
                  <div key={record.date} className="dmp-row-wrap has-actions" role="presentation">
                    <button
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      className={`dmp-mem-row${isActive ? ' is-active' : ''}${flashId === record.date ? ' is-flash' : ''}`}
                      data-flash-id={record.date}
                      onClick={() => setSelectedDate(record.date)}
                    >
                      <span className="dmp-mem-row-title">{record.date}</span>
                      <span className="dmp-mem-row-sub">{record.summary}</span>
                      <span className="dmp-mem-row-meta">
                        <span className="dmp-rec-tag">{t(`records.weekday.${weekdayIndex(record.date)}`)}</span>
                        <span>{fill(t('modules.count'), record.entryCount)}</span>
                        <span>{fill(t('records.sessions'), record.sessions.length)}</span>
                      </span>
                    </button>
                    <div className="dmp-row-delete">
                      <DeleteAction
                        label={t('action.delete')}
                        message={fill(t('delete.day'), record.date)}
                        onConfirm={() => void removeDayRow(record)}
                        t={t}
                      />
                    </div>
                  </div>
                )
              })
            )}
          </div>
        </div>

        {selected === null ? (
          <div className="dmp-mem-detail">
            <div className="dmp-empty">{t('records.detailEmpty')}</div>
          </div>
        ) : detailError?.date === selected.date ? (
          <div className="dmp-mem-detail">
            <div className="dmp-module-state is-error">
              <p className="dmp-module-state-text">{t('modules.detailFailed')}</p>
              <p className="dmp-module-detail-error">{detailError.message}</p>
              <button type="button" className="dmp-mem-action" onClick={retryDetail}>
                {t('modules.retry')}
              </button>
            </div>
          </div>
        ) : detail === undefined ? (
          <div className="dmp-mem-detail">
            <div className="dmp-module-state">{t('modules.detailLoading')}</div>
          </div>
        ) : (
          <RecordDetail
            key={`${detail.date}-${detail.version}`}
            record={detail}
            t={t}
            onEdit={() => setEditorOpen(true)}
            onEditSummary={() => setQuickEdit({ kind: 'summary' })}
            onEditEntry={(index) => setQuickEdit({ kind: 'entry', index })}
            onDeleteEntry={(index) => void removeEntry(detail, index)}
            onAddEntry={() => setQuickEdit({ kind: 'add' })}
            onDeleteDay={() => void removeDay(detail)}
          />
        )}
      </div>

      {quickEdit !== null && detail !== undefined ? (
        <RecordQuickEditor
          key={`${detail.date}-${detail.version}-${quickEdit.kind}-${quickEdit.kind === 'entry' ? quickEdit.index : ''}`}
          record={detail}
          mode={quickEdit}
          t={t}
          onSaveSummary={async (summary) => {
            await saveSummary(detail, summary)
            notify(t('notice.saved'), { tone: 'success' })
          }}
          onSaveEntry={async (index, entry) => {
            await saveEntry(detail, index, entry)
            notify(t('notice.saved'), { tone: 'success' })
          }}
          onSaveAdd={async (entry) => {
            await addEntry(detail, entry)
            notify(t('notice.saved'), { tone: 'success' })
          }}
          onClose={() => setQuickEdit(null)}
        />
      ) : null}

      {editorOpen && detail !== undefined ? (
        <RecordEditor
          key={`${detail.date}-${detail.version}`}
          record={detail}
          t={t}
          onSave={async (next) => {
            await saveRecord(detail, next)
            notify(t('notice.saved'), { tone: 'success' })
          }}
          onClose={() => setEditorOpen(false)}
        />
      ) : null}
    </div>
  )
}
