/**
 * 知识与经验的置顶入口：填写/修改理由，或取消置顶。
 *
 * 置顶由服务端的 update 落盘；浮层用 fixed 定位，避免被详情滚动容器裁掉。
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Star } from 'lucide-react'
import { notify } from '../../../ui/notify.ts'
import type { LemonMemoryUpdatePatch } from '../../../../shared/memory.ts'
import type { ModuleItem } from '../model/types.ts'
import { hasFlag } from '../model/types.ts'

interface PinActionProps {
  item: ModuleItem
  t: (key: string) => string
  onSave: (patch: LemonMemoryUpdatePatch) => Promise<void>
}

const POPOVER_WIDTH = 280
const POPOVER_HEIGHT = 196
const GAP = 6
const EDGE = 8

interface Placement {
  top: number
  left: number
}

function placementFor(button: HTMLElement, height: number): Placement {
  const rect = button.getBoundingClientRect()
  const left = Math.min(Math.max(EDGE, rect.right - POPOVER_WIDTH), window.innerWidth - POPOVER_WIDTH - EDGE)
  const below = rect.bottom + GAP
  const above = rect.top - height - GAP
  const top = below + height <= window.innerHeight - EDGE ? below : Math.max(EDGE, above)
  return { top, left }
}

export function PinAction({ item, t, onSave }: PinActionProps) {
  const pinned = hasFlag(item, 'pinned')
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState(item.pinnedReason ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [placement, setPlacement] = useState<Placement | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (!open || buttonRef.current === null) return
    const height = popoverRef.current?.offsetHeight ?? POPOVER_HEIGHT
    setPlacement(placementFor(buttonRef.current, height))
  }, [open])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target as Node
      if (rootRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    const close = (): void => setOpen(false)
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close, true)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    window.setTimeout(() => inputRef.current?.focus(), 0)
  }, [open])

  const toggle = (): void => {
    setReason(item.pinnedReason ?? '')
    setError(null)
    setPlacement(null)
    setOpen((value) => !value)
  }

  const submit = (nextPinned: boolean): void => {
    const value = reason.trim()
    if (nextPinned && value === '') {
      setError(t('modules.pinRequired'))
      return
    }
    setBusy(true)
    setError(null)
    const patch: LemonMemoryUpdatePatch = nextPinned
      ? { pinned: true, pinnedReason: value }
      : { pinned: false }
    void onSave(patch)
      .then(() => {
        setOpen(false)
        notify(t('notice.saved'), { tone: 'success' })
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause))
      })
      .finally(() => setBusy(false))
  }

  return (
    <div className="dmp-pin" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className={pinned ? 'dmp-mem-action dmp-pin-trigger is-pinned' : 'dmp-mem-action dmp-pin-trigger'}
        aria-label={pinned ? t('modules.pinned') : t('modules.pin')}
        title={pinned ? t('modules.pinned') : t('modules.pin')}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={toggle}
      >
        <Star size={13} strokeWidth={1.8} fill={pinned ? 'currentColor' : 'none'} aria-hidden="true" />
        <span>{t('modules.pin')}</span>
      </button>
      {open ? (
        <div
          ref={popoverRef}
          className="dmp-pin-pop is-floating"
          role="dialog"
          aria-label={t('modules.pin')}
          style={
            placement === null
              ? { top: 0, left: 0, visibility: 'hidden' }
              : { top: placement.top, left: placement.left }
          }
        >
          <p className="dmp-pin-hint">{t('modules.pinHint')}</p>
          <textarea
            ref={inputRef}
            className="dmp-pin-input"
            value={reason}
            rows={2}
            maxLength={200}
            placeholder={t('modules.pinPlaceholder')}
            aria-label={t('modules.pinnedReason')}
            onChange={(event) => {
              setReason(event.target.value)
              setError(null)
            }}
          />
          {error === null ? null : <p className="dmp-pin-error">{error}</p>}
          <div className="dmp-pin-actions">
            {pinned ? (
              <button type="button" className="dmp-pin-unpin" disabled={busy} onClick={() => submit(false)}>
                {t('modules.unpin')}
              </button>
            ) : null}
            <button type="button" className="dmp-pin-cancel" onClick={() => setOpen(false)}>
              {t('action.cancel')}
            </button>
            <button type="button" className="dmp-pin-save" disabled={busy} onClick={() => submit(true)}>
              {pinned ? t('modules.pinUpdate') : t('modules.pinSave')}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
