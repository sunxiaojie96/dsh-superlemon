/**
 * 知识 / 经验 / 用户认知的通用视图。
 *
 * 三套规则的小节名不同，但详情结构同构：
 *   身份行 → 状态与提示 → 三个计数 → 按小节渲染正文 → 日志折叠。
 * 差异通过 ModuleConfig 的数据表达，布局和交互共用一套。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { Check, Copy, Pencil, Star } from 'lucide-react'
import { DeleteAction } from '../../components/DeleteAction.tsx'
import { RefreshButton } from '../../components/RefreshButton.tsx'
import { notify } from '../../../ui/notify.ts'
import { EntryEditor } from './EntryEditor.tsx'
import { PinAction } from './PinAction.tsx'
import { Markdown, renderInline } from '../../components/Markdown.tsx'
import { StatsPanel } from '../../components/StatsPanel.tsx'
import type { SectionProps } from '../../types.ts'
import type {
  LemonMemoryModule,
  LemonMemoryUpdatePatch,
} from '../../../../shared/memory.ts'
import type { PanelSearchFn } from '../../data/panel-search.ts'
import { selectRankedItems } from '../../data/panel-search.ts'
import { usePanelSearch } from '../../data/usePanelSearch.ts'
import { fill, shortDate } from '../../utils/format.ts'
import type { ModuleConfig, ModuleFilter, ModuleItem, ModuleSection } from '../model/types.ts'
import { hasFlag } from '../model/types.ts'
import { useFlashFocus } from '../../useFlashFocus.ts'

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function matchesFilter(item: ModuleItem, filter: ModuleFilter): boolean {
  return filter.match ? filter.match(item) : item.filter === filter.id
}

function sectionLineCount(section: ModuleSection): number {
  const lines = section.text.split('\n').filter((line) => /^\s*[-*]\s+/.test(line))
  if (lines.length > 0) return lines.length
  return section.text.split('\n').filter((line) => line.trim() !== '').length
}

function LogLines({ text }: { text: string }) {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^[-*]\s+/.test(line))

  if (lines.length === 0) return <Markdown source={text} />

  return (
    <ul className="dmp-mem-lines">
      {lines.map((line, index) => {
        const body = line.replace(/^[-*]\s+/, '')
        return (
          <li key={`line-${index}`}>
            <span className="dmp-mem-line-dot" aria-hidden="true" />
            <span>{renderInline(body)}</span>
          </li>
        )
      })}
    </ul>
  )
}

function SectionBody({ section, t }: { section: ModuleSection; t: (key: string) => string }) {
  if (section.name === '验证记录') {
    return <LogLines text={section.text} />
  }
  if (section.collapsed) {
    return (
      <details className="dmp-mem-log">
        <summary>
          <span>{section.name}</span>
          <span className="dmp-mem-log-count">{fill(t('modules.logCount'), sectionLineCount(section))}</span>
        </summary>
        <div className="dmp-mem-log-body">
          <Markdown source={section.text} />
        </div>
      </details>
    )
  }
  return <Markdown source={section.text} />
}

function Section({ section, t }: { section: ModuleSection; t: (key: string) => string }) {
  if (section.collapsed) return <SectionBody section={section} t={t} />

  const className =
    section.role === 'lead'
      ? 'dmp-mem-sec is-lead'
      : section.role === 'note'
        ? 'dmp-mem-sec is-note'
        : 'dmp-mem-sec'

  return (
    <section className={className}>
      <h3 className="dmp-mem-sec-title">{section.name}</h3>
      <SectionBody section={section} t={t} />
    </section>
  )
}

interface DetailProps {
  item: ModuleItem
  t: (key: string) => string
  onDelete: (item: ModuleItem) => void
  onEdit?: ((item: ModuleItem) => void) | undefined
  onPin?: ((item: ModuleItem, patch: LemonMemoryUpdatePatch) => Promise<void>) | undefined
  readOnly?: boolean
}

function Detail({ item, t, onDelete, onEdit, onPin, readOnly = false }: DetailProps) {
  const [copied, setCopied] = useState(false)

  const copyPath = (): void => {
    const clipboard = navigator.clipboard
    if (!clipboard) return
    void clipboard
      .writeText(item.filePath)
      .then(() => {
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1500)
        notify(t('modules.copied'))
      })
      .catch(() => notify(t('notice.copyFailed'), { tone: 'warning' }))
  }

  const metrics = item.metrics.filter((metric) => metric.labelKey !== 'modules.metric.updated')

  return (
    <div className="dmp-mem-detail">
      <header className="dmp-mem-detail-head">
        <span className="dmp-mem-badge is-lg">{item.id}</span>
        <div className="dmp-mem-detail-title-wrap">
          <h2 className="dmp-mem-detail-title">
            {item.title}
            {hasFlag(item, 'pinned') ? (
              <span className="dmp-mem-pin" title={t('modules.pinned')}>
                <Star size={13} strokeWidth={1.8} fill="currentColor" aria-hidden="true" />
              </span>
            ) : null}
          </h2>
        </div>
        <div className="dmp-mem-actions">
          {item.editable && !readOnly && onEdit !== undefined ? (
            <button type="button" className="dmp-mem-action" onClick={() => onEdit(item)}>
              <Pencil size={13} strokeWidth={1.8} aria-hidden="true" />
              <span>{t('action.edit')}</span>
            </button>
          ) : null}
          {item.editable !== false && !readOnly && onPin !== undefined ? (
            <PinAction item={item} t={t} onSave={(patch) => onPin(item, patch)} />
          ) : null}
          <button type="button" className="dmp-mem-action" onClick={copyPath}>
            {copied ? <Check size={13} strokeWidth={2} aria-hidden="true" /> : <Copy size={13} strokeWidth={1.8} aria-hidden="true" />}
            <span>{copied ? t('modules.copied') : t('modules.copyPath')}</span>
          </button>
          {item.deletable === false || readOnly ? null : (
            <DeleteAction
              label={t('action.delete')}
              message={fill(t('delete.item'), item.title)}
              onConfirm={() => onDelete(item)}
              t={t}
            />
          )}
        </div>
      </header>

      <div className="dmp-mem-chips">
        <span className={`dmp-mem-chip is-status is-${item.statusTone}`}>{t(item.statusLabelKey)}</span>
        <span className="dmp-mem-chip is-metric">
          <span className="dmp-mem-chip-label">{t('modules.updated')}</span>
          <strong>{shortDate(item.updated)}</strong>
        </span>
        {metrics.map((metric) => (
          <span
            className={metric.tone ? `dmp-mem-chip is-metric is-${metric.tone}` : 'dmp-mem-chip is-metric'}
            key={`metric-${metric.labelKey}`}
          >
            <span className="dmp-mem-chip-label">{t(metric.labelKey)}</span>
            <strong>{metric.value}</strong>
          </span>
        ))}
        {item.tags.length > 0 ? (
          <span className="dmp-mem-chip-divider" aria-hidden="true" />
        ) : null}
        {item.tags.map((tag) => (
          <span className="dmp-mem-chip is-tag" key={`tag-${tag}`}>
            {tag}
          </span>
        ))}
      </div>

      {item.pinnedReason ? (
        <p className="dmp-mem-pin-note">
          {t('modules.pinnedReason')}：{item.pinnedReason}
        </p>
      ) : null}

      {item.sections.length > 0 &&
      !item.sections.some((section) => section.name === '依据来源') &&
      item.sources !== undefined &&
      item.sources.length > 0 ? (
        <div className="dmp-mem-sources">
          <span className="dmp-mem-metric-label">{t('modules.source')}</span>
          {item.sources.map((source) => (
            <code key={source}>{source}</code>
          ))}
        </div>
      ) : null}

      {item.banner ? (
        <div className={`dmp-mem-banner is-${item.banner.tone}`}>
          <strong>{t(item.banner.titleKey)}</strong>
          <span>{item.banner.text}</span>
        </div>
      ) : null}

      {item.sections.map((section, index) => (
        <Section key={`${section.name}-${index}`} section={section} t={t} />
      ))}
    </div>
  )
}

export interface MemoryModuleViewProps extends SectionProps {
  module: LemonMemoryModule
  config: ModuleConfig
  searchEntries: PanelSearchFn
  /** 不传就用 config.items（示例数据）；远端模式下传快照映射后的列表。 */
  items?: readonly ModuleItem[]
  loading?: boolean
  error?: string | null
  warning?: string | null
  readOnly?: boolean
  loadDetail?: (item: ModuleItem) => Promise<ModuleItem>
  saveEntry?: (item: ModuleItem, patch: LemonMemoryUpdatePatch) => Promise<void>
  deleteEntry?: (item: ModuleItem) => Promise<void>
  onRetry?: () => void
}

export function MemoryModuleView({
  module,
  config,
  searchEntries,
  t,
  items: sourceItems,
  loading = false,
  error = null,
  warning = null,
  readOnly = false,
  loadDetail,
  saveEntry,
  deleteEntry,
  onRetry,
  active: tabActive,
  focus,
}: MemoryModuleViewProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const appliedFocusTick = useRef<number | null>(null)
  const { flashId, flash } = useFlashFocus(rootRef, tabActive)
  const [localItems, setLocalItems] = useState<readonly ModuleItem[]>(config.items)
  const [filterId, setFilterId] = useState('all')
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [editing, setEditing] = useState<ModuleItem | null>(null)
  const [details, setDetails] = useState<Map<string, ModuleItem>>(new Map())
  const [detailLoadingFor, setDetailLoadingFor] = useState<string | null>(null)
  const [detailError, setDetailError] = useState<{ id: string; message: string } | null>(null)
  const [detailAttempt, setDetailAttempt] = useState(0)
  const loadDetailRef = useRef(loadDetail)
  const detailsRef = useRef(details)
  const detailTokensRef = useRef(new Map<string, number>())
  const detailSequenceRef = useRef(0)

  // 远端模式直接用 props（快照更新即时生效）；mock 模式用本地副本支持编辑/删除。
  const items = sourceItems ?? localItems

  // 快照刷新后清掉详情缓存；用签名避免 t 变化导致数组换身份时误清。
  const sourceSignature = useMemo(
    () =>
      sourceItems
        ? sourceItems.map((item) => `${item.id}:${item.updated}:${item.version ?? ''}:${item.statusLabelKey}`).join('|')
        : 'mock',
    [sourceItems],
  )

  useEffect(() => {
    detailsRef.current = new Map()
    setDetails(new Map())
    setDetailError(null)
    setDetailLoadingFor(null)
    detailSequenceRef.current += 1
    detailTokensRef.current.clear()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceSignature])

  const removeItem = (item: ModuleItem): void => {
    if (deleteEntry === undefined) {
      setLocalItems((prev) => prev.filter((entry) => entry.id !== item.id))
      notify(fill(t('notice.deletedItem'), item.title), { tone: 'success' })
      return
    }
    void deleteEntry(item)
      .then(() => {
        setSelectedId((current) => (current === item.id ? null : current))
        setDetails((prev) => {
          if (!prev.has(item.id)) return prev
          const next = new Map(prev)
          next.delete(item.id)
          detailsRef.current = next
          return next
        })
        notify(fill(t('notice.deletedItem'), item.title), { tone: 'success' })
      })
      .catch((cause: unknown) => {
        notify(fill(t('notice.failed'), messageOf(cause)), { tone: 'warning' })
      })
  }

  const filters = useMemo(
    () => config.filterGroups.flatMap((group) => group.items),
    [config.filterGroups],
  )

  const counts = useMemo(() => {
    const next = new Map<string, number>()
    for (const filter of filters) {
      next.set(filter.id, items.filter((item) => matchesFilter(item, filter)).length)
    }
    return next
  }, [items, filters])

  const active = filters.find((filter) => filter.id === filterId) ?? filters[0]
  const searchResult = usePanelSearch(searchEntries, module, query, items)

  const visible = useMemo(() => {
    if (query.trim() === '') {
      const base = active ? items.filter((item) => matchesFilter(item, active)) : [...items]
      return [...base].sort(config.sort)
    }
    return selectRankedItems(
      items,
      searchResult.hitIds,
      (item) => item.id,
      (item) => active === undefined || matchesFilter(item, active),
    )
  }, [active, config.sort, items, query, searchResult.hitIds])

  const selected = visible.find((item) => item.id === selectedId) ?? visible[0] ?? null
  const displayItem = selected ? details.get(selected.id) ?? selected : null

  // 面板跳转：切回能看到目标的筛选，清掉搜索词，选中并高亮目标条目。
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
    const matchingFilters = filters.filter((filter) => matchesFilter(target, filter))
    const targetFilter = matchingFilters.find((filter) => filter.id === 'all') ?? matchingFilters[0]
    if (targetFilter !== undefined) setFilterId(targetFilter.id)
    setQuery('')
    setSelectedId(target.id)
    setEditing(null)
    flash(target.id)
  }, [tabActive, focusKey, focusTick, items, filters, flash])

  useEffect(() => {
    loadDetailRef.current = loadDetail
  }, [loadDetail])

  const requestDetail = (item: ModuleItem): void => {
    const loader = loadDetailRef.current
    if (!loader) return
    const id = item.id
    const token = ++detailSequenceRef.current
    detailTokensRef.current.set(id, token)
    setDetailLoadingFor(id)
    setDetailError(null)

    void loader(item)
      .then((next) => {
        if (detailTokensRef.current.get(id) !== token) return
        const merged = new Map(detailsRef.current).set(id, next)
        detailsRef.current = merged
        setDetails(merged)
      })
      .catch((cause: unknown) => {
        if (detailTokensRef.current.get(id) !== token) return
        setDetailError({ id, message: messageOf(cause) })
      })
      .finally(() => {
        if (detailTokensRef.current.get(id) !== token) return
        detailTokensRef.current.delete(id)
        setDetailLoadingFor((current) => (current === id ? null : current))
      })
  }

  // 选中后按需读详情；依赖只看 id 和重试计数，避免对象身份变化打断请求。
  useEffect(() => {
    const loader = loadDetailRef.current
    if (!loader || !selected) return
    if (selected.sections.length > 0 || detailsRef.current.has(selected.id)) return
    if (detailTokensRef.current.has(selected.id)) return
    requestDetail(selected)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailAttempt, selected?.id, sourceSignature])

  const retryDetail = (): void => {
    if (!selected) return
    setDetailError(null)
    setDetailAttempt((value) => value + 1)
  }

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

  if (loading && items.length === 0) {
    return (
      <div className="dmp-mem">
        <p className="dmp-module-intro">{t(config.introKey)}</p>
        <div className="dmp-module-state">{t('modules.loading')}</div>
      </div>
    )
  }

  if (error && items.length === 0) {
    return (
      <div className="dmp-mem">
        <p className="dmp-module-intro">{t(config.introKey)}</p>
        <div className="dmp-module-state is-error">
          <p className="dmp-module-state-text">{error}</p>
          {onRetry ? (
            <button type="button" className="dmp-mem-action" onClick={onRetry}>
              {t('modules.retry')}
            </button>
          ) : null}
        </div>
      </div>
    )
  }

  return (
    <div className="dmp-mem" ref={rootRef} onKeyDown={onKeyDown}>
      <p className="dmp-module-intro">{t(config.introKey)}</p>

      {error ? (
        <div className="dmp-module-banner is-danger">
          <span>{error}</span>
          {onRetry ? (
            <button type="button" className="dmp-mem-action" onClick={onRetry}>
              {t('modules.retry')}
            </button>
          ) : null}
        </div>
      ) : null}
      {warning ? <div className="dmp-module-banner is-warning">{warning}</div> : null}
      {searchResult.error ? (
        <div className="dmp-module-banner is-danger">
          <span>{fill(t('modules.searchFailed'), searchResult.error)}</span>
          <button type="button" className="dmp-mem-action" onClick={searchResult.retry}>
            {t('modules.retry')}
          </button>
        </div>
      ) : null}

      <StatsPanel
        items={config
          .stats(items)
          .map((stat) => ({
            label: t(stat.labelKey),
            ...(stat.hintKey ? { hint: t(stat.hintKey) } : {}),
            value: stat.value,
            icon: stat.icon,
          }))}
      />

      <div className="dmp-mem-toolbar">
        <span className="dmp-mem-scope">
          {active ? t(active.labelKey) : ''} · {fill(t('modules.count'), visible.length)}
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
        {onRetry ? (
          <RefreshButton label={t('modules.refresh')} busy={loading} onClick={onRetry} />
        ) : null}
      </div>

      <div className="dmp-mem-body">
        <nav className="dmp-mem-rail" aria-label={t('modules.filters')}>
          {config.filterGroups.map((group, groupIndex) => (
            <div className="dmp-mem-rail-group" key={group.labelKey ?? `group-${groupIndex}`}>
              {group.labelKey ? <div className="dmp-mem-rail-label">{t(group.labelKey)}</div> : null}
              {group.items.map((filter) => {
                const isActive = filter.id === (active?.id ?? '')
                const Icon = filter.icon
                return (
                  <button
                    key={filter.id}
                    type="button"
                    className={isActive ? 'dmp-mem-rail-item is-active' : 'dmp-mem-rail-item'}
                    aria-current={isActive ? 'true' : undefined}
                    onClick={() => setFilterId(filter.id)}
                  >
                    {Icon ? (
                      <Icon size={13} strokeWidth={1.8} className="dmp-mem-rail-icon" aria-hidden="true" />
                    ) : null}
                    <span className="dmp-mem-rail-name">{t(filter.labelKey)}</span>
                    {filter.dot && (counts.get(filter.id) ?? 0) > 0 ? (
                      <span className={`dmp-mem-rail-dot is-${filter.dotTone ?? 'warning'}`} aria-hidden="true" />
                    ) : null}
                    <span className="dmp-mem-rail-count">{counts.get(filter.id) ?? 0}</span>
                  </button>
                )
              })}
            </div>
          ))}
        </nav>

        <div className="dmp-mem-list">
          <div className="dmp-mem-rows" role="listbox" aria-label={t('modules.list')}>
            {visible.length === 0 ? (
              <div className="dmp-mem-empty">
                <p>
                  {query.trim() === ''
                    ? t('modules.empty')
                    : searchResult.loading
                      ? t('modules.searching')
                      : t('modules.emptySearch')}
                </p>
              </div>
            ) : (
              visible.map((item) => {
                const isActive = item.id === selected?.id
                const canDelete = item.deletable !== false && !readOnly
                return (
                  <div
                    key={item.id}
                    className={canDelete ? 'dmp-row-wrap has-actions' : 'dmp-row-wrap'}
                    role="presentation"
                  >
                    <button
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      className={`dmp-mem-row${isActive ? ' is-active' : ''}${flashId === item.id ? ' is-flash' : ''}`}
                      data-flash-id={item.id}
                      onClick={() => {
                        setSelectedId(item.id)
                        if (module === 'knowledge' || module === 'experience') {
                          requestDetail(item)
                        }
                      }}
                    >
                      <span className="dmp-mem-row-top">
                        <span className="dmp-mem-badge">{item.id}</span>
                        <span className="dmp-mem-row-title">{item.title}</span>
                        {hasFlag(item, 'pinned') ? (
                          <span className="dmp-mem-pin" aria-hidden="true">
                            <Star size={11} strokeWidth={1.8} fill="currentColor" />
                          </span>
                        ) : null}
                      </span>
                      <span className="dmp-mem-row-sub">{item.subtitle}</span>
                      <span className="dmp-mem-row-meta">
                        <span className={`dmp-mem-status is-${item.statusTone}`}>{t(item.statusLabelKey)}</span>
                        {item.rowMeta?.map((entry) => (
                          <span key={entry}>{entry}</span>
                        ))}
                      </span>
                    </button>
                    {canDelete ? (
                      <div className="dmp-row-delete">
                        <DeleteAction
                          label={t('action.delete')}
                          message={fill(t('delete.item'), item.title)}
                          onConfirm={() => removeItem(item)}
                          t={t}
                        />
                      </div>
                    ) : null}
                  </div>
                )
              })
            )}
          </div>
        </div>

        {selected ? (
          detailLoadingFor === selected.id && !details.has(selected.id) ? (
            <div className="dmp-mem-detail">
              <div className="dmp-module-state">{t('modules.detailLoading')}</div>
            </div>
          ) : detailError?.id === selected.id ? (
            <div className="dmp-mem-detail">
              <div className="dmp-module-state is-error">
                <p className="dmp-module-state-text">{t('modules.detailFailed')}</p>
                <p className="dmp-module-detail-error">{detailError.message}</p>
                <button type="button" className="dmp-mem-action" onClick={retryDetail}>
                  {t('modules.retry')}
                </button>
              </div>
            </div>
          ) : (
            <Detail
              key={selected.id}
              item={displayItem ?? selected}
              t={t}
              readOnly={readOnly}
              onDelete={removeItem}
              onEdit={config.editor ? (item) => setEditing(item) : undefined}
              onPin={
                saveEntry !== undefined && (config.editor === 'knowledge' || config.editor === 'experience')
                  ? saveEntry
                  : undefined
              }
            />
          )
        ) : (
          <div className="dmp-mem-detail">
            <div className="dmp-empty">{t('modules.detailEmpty')}</div>
          </div>
        )}
      </div>

      {config.editor && editing && saveEntry ? (
        <EntryEditor
          key={editing.id}
          item={editing}
          kind={config.editor}
          userKind={editing.userKind}
          t={t}
          relatedOptions={
            config.editor === 'knowledge'
              ? items.filter((option) => option.id !== editing.id && option.filter === 'items')
              : undefined
          }
          onSave={(patch) =>
            saveEntry(editing, patch).then(() => {
              notify(t('notice.saved'), { tone: 'success' })
            })
          }
          onClose={() => setEditing(null)}
          onReload={() => {
            setEditing(null)
            onRetry?.()
          }}
        />
      ) : null}
    </div>
  )
}
