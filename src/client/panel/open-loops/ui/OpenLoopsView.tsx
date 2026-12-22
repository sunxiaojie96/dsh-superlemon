/**
 * Open-loops 模块外壳。
 *
 * 三栏：左栏搜索 + 分组筛选，中间条目列表（可换排序），右侧结构化详情。
 * 指标条回答「现在有多急」。列表不做视图切换：选中哪一组就看哪一组的全部条目，
 * 默认按分数从高到低排，也就是原来「最该看」的顺序。
 *
 * 数据由 ../containers/OpenLoopsPage.tsx 通过 useOpenLoops 注入：列表来自快照摘要，详情按 path 懒加载。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { AlarmClock, CalendarClock, Eye, ListChecks } from 'lucide-react'
import { StatsPanel } from '../../components/StatsPanel.tsx'
import { RefreshButton } from '../../components/RefreshButton.tsx'
import { notify } from '../../../ui/notify.ts'
import type { SectionProps } from '../../types.ts'
import { GROUP_META } from '../model/groups.ts'
import { fill } from '../../utils/format.ts'
import { GroupRail } from './GroupRail.tsx'
import { LoopDetail } from './LoopDetail.tsx'
import { LoopEditor } from './LoopEditor.tsx'
import { LoopList } from './LoopList.tsx'
import { DEFAULT_THRESHOLD, isDueSoon, isOverdue, scoreLoop, sortLoops, todayIso } from '../model/scoring.ts'
import type { LoopFilter, LoopGroup, LoopListItem, LoopSort } from '../model/types.ts'
import type { OpenLoopsState } from '../data/useOpenLoops.ts'
import { useFlashFocus } from '../../useFlashFocus.ts'
import { selectRankedItems } from '../../data/panel-search.ts'
import { usePanelSearch } from '../../data/usePanelSearch.ts'

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function emptyCounts(): Record<LoopFilter, number> {
  return { all: 0, W: 0, A: 0, C: 0, B: 0, D: 0, S: 0, N: 0 }
}

export interface OpenLoopsViewProps extends SectionProps {
  data: OpenLoopsState
}

export function OpenLoopsView({ t, data, focus, active: tabActive }: OpenLoopsViewProps) {
  const today = useMemo(() => todayIso(), [])
  const rootRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const appliedFocusTick = useRef<number | null>(null)
  const { flashId, flash } = useFlashFocus(rootRef, tabActive)
  const {
    items,
    loading,
    error,
    warning,
    reload,
    searchEntries,
    details,
    detailLoading,
    detailError,
    clearDetailError,
    loadLoop,
    deleteLoop,
    saveLoop,
  } = data

  const [filter, setFilter] = useState<LoopFilter>('all')
  const [sort, setSort] = useState<LoopSort>('score')
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detailAttempt, setDetailAttempt] = useState(0)
  const [editorOpen, setEditorOpen] = useState(false)

  const threshold = DEFAULT_THRESHOLD

  const scored = useMemo(() => items.map((item) => ({ item, score: scoreLoop(item, today) })), [items, today])

  const scoreById = useMemo(
    () => new Map<string, number>(scored.map((entry) => [entry.item.id, entry.score] as const)),
    [scored],
  )

  const counts = useMemo(() => {
    const next = emptyCounts()
    // 「全部」只算未决条目；N 是长期关注，单独走自己的入口。
    for (const item of items) {
      next[item.group] += 1
      if (item.group !== 'N') next.all += 1
    }
    return next
  }, [items])

  const attention = useMemo(
    () => scored.filter((entry) => entry.item.group !== 'N' && entry.score >= threshold),
    [scored, threshold],
  )

  // 左栏的小圆点：这一组里有达到阈值的条目。
  const hotGroups = useMemo(() => {
    const set = new Set<LoopGroup>()
    for (const entry of attention) set.add(entry.item.group)
    return set
  }, [attention])

  const searching = query.trim() !== ''
  const searchResult = usePanelSearch(searchEntries, 'openLoops', query, items)

  const visible = useMemo(() => {
    if (!searching) {
      const list = items.filter((item) => (filter === 'all' ? item.group !== 'N' : item.group === filter))
      return sortLoops(list, sort, today)
    }
    return selectRankedItems(
      items,
      searchResult.hitIds,
      (item) => item.id,
      (item) => (filter === 'all' ? item.group !== 'N' : item.group === filter),
    )
  }, [filter, items, searchResult.hitIds, searching, sort, today])

  const selected = visible.find((item) => item.id === selectedId) ?? visible[0] ?? null
  const selectedScore = selected ? (scoreById.get(selected.id) ?? 0) : 0
  const cached = selected ? details.get(selected.id) : undefined
  // 版本一致才敢用缓存；快照更新过就重新读一次。
  const detail =
    cached !== undefined && selected !== null && cached.version === selected.version ? cached : undefined

  // 面板跳转：N 组不在「全部」里，需要先切到它自己的分组；其余组都在「全部」下可见。
  const focusKey = focus?.key
  const focusTick = focus?.tick
  useEffect(() => {
    if (tabActive === false) return
    if (focusKey === undefined || focusTick === undefined) return
    if (appliedFocusTick.current === focusTick) return
    if (items.length === 0) return
    const target = items.find((item) => item.id === focusKey)
    if (target === undefined) return
    appliedFocusTick.current = focusTick
    setFilter(target.group === 'N' ? 'N' : 'all')
    setQuery('')
    setSelectedId(target.id)
    flash(target.id)
  }, [tabActive, focusKey, focusTick, items, flash])

  useEffect(() => {
    if (selected === null) return
    if (detail !== undefined) return
    if (detailLoading === selected.id) return
    if (detailError?.id === selected.id) return
    void loadLoop(selected)
  }, [detail, detailAttempt, detailError, detailLoading, loadLoop, selected])

  const retryDetail = (): void => {
    clearDetailError()
    setDetailAttempt((value) => value + 1)
  }

  const removeLoop = async (item: LoopListItem): Promise<void> => {
    try {
      await deleteLoop(item)
      // 删掉后选中项自动落到列表第一条。
      setSelectedId(null)
      notify(fill(t('notice.deletedItem'), item.title), { tone: 'success' })
    } catch (cause) {
      notify(fill(t('notice.failed'), messageOf(cause)), { tone: 'warning' })
    }
  }

  const scopeLabel = filter === 'all' ? t('openLoops.rail.all') : t(GROUP_META[filter].labelKey)

  const pending = useMemo(() => items.filter((item) => item.group !== 'N'), [items])
  const stats = [
    { label: t('openLoops.stats.pending'), hint: t('openLoops.stats.pending.hint'), value: String(pending.length), icon: ListChecks },
    { label: t('openLoops.stats.attention'), hint: t('openLoops.stats.attention.hint'), value: String(attention.length), icon: Eye },
    { label: t('openLoops.stats.overdue'), hint: t('openLoops.stats.overdue.hint'), value: String(pending.filter((item) => isOverdue(item, today)).length), icon: AlarmClock },
    { label: t('openLoops.stats.dueSoon'), hint: t('openLoops.stats.dueSoon.hint'), value: String(pending.filter((item) => isDueSoon(item, today, 3)).length), icon: CalendarClock },
  ]

  // `/` 聚焦搜索，Esc 清空；输入框里不抢键。
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const active = document.activeElement
    const typing =
      active instanceof HTMLInputElement ||
      active instanceof HTMLTextAreaElement ||
      (active instanceof HTMLElement && active.isContentEditable)
    if (event.key === '/' && !typing) {
      event.preventDefault()
      searchRef.current?.focus()
      return
    }
    if (event.key === 'Escape' && active === searchRef.current) {
      setQuery('')
    }
  }

  if (loading && items.length === 0) {
    return (
      <div className="dmp-ol">
        <p className="dmp-module-intro">{t('intro.openLoops')}</p>
        <div className="dmp-module-state">{t('modules.loading')}</div>
      </div>
    )
  }

  if (error !== null && items.length === 0) {
    return (
      <div className="dmp-ol">
        <p className="dmp-module-intro">{t('intro.openLoops')}</p>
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
    <div className="dmp-ol" ref={rootRef} onKeyDown={onKeyDown}>
      <p className="dmp-module-intro">{t('intro.openLoops')}</p>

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

      {/* 工具栏和其它模块同构：左 scope 文案，右搜索 + 刷新。 */}
      <div className="dmp-mem-toolbar">
        <span className="dmp-mem-scope">
          {scopeLabel} · {fill(t('openLoops.list.count'), visible.length)}
        </span>
        <input
          ref={searchRef}
          type="search"
          className="dmp-mem-search"
          value={query}
          placeholder={t('modules.search')}
          aria-label={t('modules.search')}
          onChange={(event) => setQuery(event.target.value)}
        />
        <RefreshButton label={t('modules.refresh')} busy={loading} onClick={reload} />
      </div>

      <div className="dmp-ol-body">
        <GroupRail
          counts={counts}
          hotGroups={hotGroups}
          active={filter}
          onSelect={setFilter}
          t={t}
        />

        <LoopList
          items={visible}
          selectedId={selected?.id ?? null}
          onSelect={setSelectedId}
          today={today}
          sort={sort}
          onSort={setSort}
          query={query}
          t={t}
          onDelete={(item) => void removeLoop(item)}
          flashId={flashId}
          searching={searchResult.loading}
          sortDisabled={searching}
        />

        {selected === null ? (
          <LoopDetail item={null} score={0} threshold={threshold} today={today} t={t} />
        ) : detailError?.id === selected.id ? (
          <div className="dmp-ol-detail">
            <div className="dmp-module-state is-error">
              <p className="dmp-module-state-text">{t('modules.detailFailed')}</p>
              <p className="dmp-module-detail-error">{detailError.message}</p>
              <button type="button" className="dmp-mem-action" onClick={retryDetail}>
                {t('modules.retry')}
              </button>
            </div>
          </div>
        ) : detail === undefined ? (
          <div className="dmp-ol-detail">
            <div className="dmp-module-state">{t('modules.detailLoading')}</div>
          </div>
        ) : (
          <LoopDetail
            item={detail}
            score={selectedScore}
            threshold={threshold}
            today={today}
            t={t}
            onDelete={() => void removeLoop(detail)}
            onEdit={() => setEditorOpen(true)}
          />
        )}
      </div>

      {editorOpen && detail !== undefined ? (
        <LoopEditor
          key={`${detail.id}-${detail.version}`}
          item={detail}
          t={t}
          onSave={async (patch) => {
            await saveLoop(detail, patch)
            notify(t('notice.saved'), { tone: 'success' })
          }}
          onClose={() => setEditorOpen(false)}
          onReload={() => {
            setEditorOpen(false)
            reload()
          }}
        />
      ) : null}
    </div>
  )
}
