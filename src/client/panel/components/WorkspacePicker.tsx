/**
 * 工作区选择器：面板标题右侧和设置页的「工作区」共用同一个弹窗。
 *
 * 触发按钮只显示当前工作区名；弹窗打开时才向宿主要各工作区的记忆
 * 条目数量，避免每次面板加载都扫一遍所有工作区。弹窗 portal 到 body
 * 并 fixed 定位，避免被设置卡片或滚动区的 overflow 裁掉。
 */

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Loader2 } from 'lucide-react'
import type { LemonMemoryWorkspaceOverview } from '../../../shared/memory.ts'
import type { LemonMemoryClient } from '../../data/lemon-memory-client.ts'
import { useMemoryData } from '../data/MemoryDataProvider.tsx'
import { Switch } from '../settings/ui/controls.tsx'

const POPOVER_WIDTH = 330
const GAP = 6
const EDGE = 8

interface Placement {
  top: number
  left: number
}

/** 标题栏触发按钮左对齐弹窗；设置项在右侧，右对齐后仍夹在视口内。 */
function placementFor(trigger: HTMLElement, popover: HTMLElement | null, alignRight: boolean): Placement {
  const rect = trigger.getBoundingClientRect()
  const width = popover?.offsetWidth ?? Math.min(POPOVER_WIDTH, window.innerWidth - EDGE * 2)
  const height = popover?.offsetHeight ?? 320
  const preferred = alignRight ? rect.right - width : rect.left
  const left = Math.max(EDGE, Math.min(preferred, window.innerWidth - width - EDGE))
  const below = rect.bottom + GAP
  const above = rect.top - height - GAP
  const top = below + height <= window.innerHeight - EDGE ? below : Math.max(EDGE, above)
  return { top, left }
}

interface WorkspacePickerProps {
  t: (key: string) => string
  /** 基础 client：workspaces() 不绑定工作区。 */
  memory: LemonMemoryClient
  workspaceId?: string | undefined
  workspaceTitle?: string | undefined
  onChange: (id: string, title: string) => void
  /** 受控打开状态；空态里的切换入口通过它复用同一个弹窗。 */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** header：标题旁的轻量按钮；settings：设置卡片右列的描边按钮。 */
  variant?: 'header' | 'settings'
}

export function WorkspacePicker({
  t,
  memory,
  workspaceId,
  workspaceTitle,
  onChange,
  open: controlledOpen,
  onOpenChange,
  variant = 'header',
}: WorkspacePickerProps) {
  const { catalog, reload } = useMemoryData()
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const open = controlledOpen ?? uncontrolledOpen
  const [overviews, setOverviews] = useState<LemonMemoryWorkspaceOverview[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [placement, setPlacement] = useState<Placement | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const popoverId = useId()
  const isSettings = variant === 'settings'

  const options = catalog?.status.workspaces ?? []
  const selectedId = catalog?.status.workspace?.id ?? workspaceId
  const selectedTitle = catalog?.status.workspace?.title ?? workspaceTitle
  const rows: LemonMemoryWorkspaceOverview[] =
    overviews ?? options.map((option) => ({ ...option, counts: null }))

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      setOverviews(await memory.workspaces())
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      setOverviews(null)
    } finally {
      setLoading(false)
    }
  }, [memory])

  const setMenuOpen = useCallback(
    (next: boolean): void => {
      if (controlledOpen === undefined) setUncontrolledOpen(next)
      onOpenChange?.(next)
    },
    [controlledOpen, onOpenChange],
  )

  useEffect(() => {
    if (!open) return
    void load()
  }, [open, load])

  const openMenu = (): void => {
    setPlacement(null)
    setMenuOpen(true)
  }

  const closeMenu = useCallback((focusTrigger = false): void => {
    setMenuOpen(false)
    setPlacement(null)
    if (focusTrigger) triggerRef.current?.focus()
  }, [setMenuOpen])

  useLayoutEffect(() => {
    if (!open || triggerRef.current === null) return
    setPlacement(placementFor(triggerRef.current, popoverRef.current, isSettings))
  }, [open, isSettings, overviews, loading, error, busyId, options.length])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node
      if (rootRef.current?.contains(target) || popoverRef.current?.contains(target)) return
      closeMenu()
    }
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') closeMenu(true)
    }
    const onScroll = (event: Event): void => {
      const target = event.target
      if (target instanceof Node && popoverRef.current?.contains(target)) return
      closeMenu()
    }
    const onResize = (): void => closeMenu()
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
    }
  }, [open, closeMenu])

  const onTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      openMenu()
    }
  }

  const choose = (row: LemonMemoryWorkspaceOverview): void => {
    closeMenu()
    // 和已保存的选择比较：首次自动选中的工作区点一下也要落盘。
    if (row.workspace.id === workspaceId) return
    onChange(row.workspace.id, row.workspace.title)
  }

  const toggle = async (row: LemonMemoryWorkspaceOverview, enabled: boolean): Promise<void> => {
    if (busyId !== null) return
    const id = row.workspace.id
    setBusyId(id)
    setError(null)
    try {
      const result = await memory.setWorkspaceActivation(id, enabled)
      if (enabled && !result.activation.enabled) {
        setError(result.message ?? result.activation.diagnostic ?? t('panel.workspaceActivationFailed'))
      }
      setOverviews(await memory.workspaces())
      // 启停当前展示的工作区会改变空态和可读数据，需要立刻重取目录。
      if (id === selectedId) reload()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusyId(null)
    }
  }

  const countLabel = (row: LemonMemoryWorkspaceOverview): string => {
    if (row.activation === 'disabled') return t('panel.workspaceDisabled')
    if (row.activation === 'unconfigured') return t('panel.workspaceUnconfigured')
    if (row.activation === 'missing' || row.activation === 'error') return t('panel.workspaceUnavailable')
    if (row.memoryRoot === null) return t('panel.noMemoryRoot')
    if (row.error) return t('panel.workspaceCountsFailed')
    if (!row.counts) return loading ? t('panel.workspaceLoading') : t('panel.workspaceCountsUnknown')
    if (row.counts.total === 0) return t('panel.workspaceEmpty')
    return t('panel.workspaceCounts')
      .replace('{records}', String(row.counts.records))
      .replace('{knowledge}', String(row.counts.knowledge))
      .replace('{experience}', String(row.counts.experience))
      .replace('{openLoops}', String(row.counts.openLoops))
      .replace('{userCognition}', String(row.counts.userCognition))
  }

  return (
    <div className={isSettings ? 'dmp-workspace-picker is-settings' : 'dmp-workspace-picker'} ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={isSettings ? 'dmp-ws-trigger is-settings' : 'dmp-ws-trigger'}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-label={t('panel.switchWorkspace')}
        title={t('panel.switchWorkspace')}
        onClick={() => (open ? closeMenu() : openMenu())}
        onKeyDown={onTriggerKeyDown}
      >
        <span className="dmp-ws-trigger-name">
          {selectedTitle ?? t('panel.workspaceFallback')}
        </span>
        <ChevronDown
          size={13}
          strokeWidth={1.9}
          className={open ? 'is-open' : undefined}
          aria-hidden="true"
        />
      </button>

      {open
        ? createPortal(
            <div
              ref={popoverRef}
              className="dmp-ws-popover is-floating"
              id={popoverId}
              role="dialog"
              aria-label={t('panel.switchWorkspace')}
              style={
                placement === null
                  ? { top: 0, left: 0, visibility: 'hidden' }
                  : { top: placement.top, left: placement.left }
              }
            >
              <div className="dmp-ws-pop-head">
                <span>{t('panel.switchWorkspace')}</span>
                {loading ? (
                  <Loader2 size={12} strokeWidth={2} className="dmp-ws-spin" aria-hidden="true" />
                ) : null}
              </div>
              <p className="dmp-ws-scope">{t('panel.workspaceScopeHint')}</p>

              {error ? <p className="dmp-ws-error">{error}</p> : null}

              <div className="dmp-ws-list">
                {rows.length === 0 ? (
                  <p className="dmp-ws-empty">{t('panel.noWorkspaceOptions')}</p>
                ) : (
                  rows.map((row) => {
                    const active = row.workspace.id === selectedId
                    const empty = row.activation !== 'enabled' || row.memoryRoot === null
                    return (
                      <div
                        key={row.workspace.id}
                        className={`dmp-ws-row${active ? ' is-active' : ''}${empty ? ' is-empty' : ''}`}
                      >
                        <button
                          type="button"
                          className="dmp-ws-row-select"
                          aria-pressed={active}
                          onClick={() => choose(row)}
                        >
                          <span className="dmp-ws-row-head">
                            <span className="dmp-ws-row-name">{row.workspace.title}</span>
                          </span>
                          <span className="dmp-ws-row-path" title={row.workspace.root}>
                            {row.workspace.root}
                          </span>
                          <span className="dmp-ws-row-counts" title={row.error ?? undefined}>
                            {countLabel(row)}
                          </span>
                        </button>
                        <Switch
                          id={`dmp-ws-toggle-${row.workspace.id}`}
                          label={`${t(row.activation === 'enabled' ? 'panel.workspaceDisableAction' : 'panel.workspaceEnableAction')}：${row.workspace.title}`}
                          checked={row.activation === 'enabled'}
                          disabled={busyId !== null || row.activation === 'missing'}
                          onChange={(value) => void toggle(row, value)}
                        />
                      </div>
                    )
                  })
                )}
              </div>
              <p className="dmp-ws-hint">{t('panel.workspaceToggleHint')}</p>
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}
