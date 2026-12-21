/**
 * 标题右侧的工作区选择器。
 *
 * 触发按钮只显示当前工作区名；弹窗打开时才向宿主要各工作区的记忆
 * 条目数量，避免每次面板加载都扫一遍所有工作区。
 */

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { Check, ChevronDown, Loader2 } from 'lucide-react'
import type { LemonMemoryWorkspaceOverview } from '../../../shared/memory.ts'
import type { LemonMemoryClient } from '../../data/lemon-memory-client.ts'
import { useMemoryData } from '../data/MemoryDataProvider.tsx'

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
}

export function WorkspacePicker({
  t,
  memory,
  workspaceId,
  workspaceTitle,
  onChange,
  open: controlledOpen,
  onOpenChange,
}: WorkspacePickerProps) {
  const { catalog } = useMemoryData()
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const open = controlledOpen ?? uncontrolledOpen
  const [overviews, setOverviews] = useState<LemonMemoryWorkspaceOverview[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverId = useId()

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
    setMenuOpen(true)
  }

  const closeMenu = (focusTrigger = false): void => {
    setMenuOpen(false)
    if (focusTrigger) triggerRef.current?.focus()
  }

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) closeMenu()
    }
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') closeMenu(true)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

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

  const countLabel = (row: LemonMemoryWorkspaceOverview): string => {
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
    <div className="dmp-workspace-picker" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="dmp-ws-trigger"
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

      {open ? (
        <div
          className="dmp-ws-popover"
          id={popoverId}
          role="dialog"
          aria-label={t('panel.switchWorkspace')}
        >
          <div className="dmp-ws-pop-head">
            <span>{t('panel.switchWorkspace')}</span>
            {loading ? (
              <Loader2 size={12} strokeWidth={2} className="dmp-ws-spin" aria-hidden="true" />
            ) : null}
          </div>

          {error ? <p className="dmp-ws-error">{error}</p> : null}

          <div className="dmp-ws-list">
            {rows.length === 0 ? (
              <p className="dmp-ws-empty">{t('panel.noWorkspaceOptions')}</p>
            ) : (
              rows.map((row) => {
                const active = row.workspace.id === selectedId
                const empty = row.memoryRoot === null
                return (
                  <button
                    key={row.workspace.id}
                    type="button"
                    className={`dmp-ws-row${active ? ' is-active' : ''}${empty ? ' is-empty' : ''}`}
                    aria-pressed={active}
                    onClick={() => choose(row)}
                  >
                    <span className="dmp-ws-row-head">
                      <span className="dmp-ws-row-name">{row.workspace.title}</span>
                      {active ? (
                        <Check size={13} strokeWidth={2.2} aria-hidden="true" />
                      ) : null}
                    </span>
                    <span className="dmp-ws-row-path" title={row.workspace.root}>
                      {row.workspace.root}
                    </span>
                    <span className="dmp-ws-row-counts" title={row.error ?? undefined}>
                      {countLabel(row)}
                    </span>
                  </button>
                )
              })
            )}
          </div>
        </div>
      ) : null}
    </div>
  )
}
