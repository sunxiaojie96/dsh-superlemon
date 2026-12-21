/**
 * 删除入口：垃圾桶按钮 + 二次确认浮层。
 *
 * 列表行和详情页共用：确认浮层 portal 到 body + fixed 定位。
 * 任务卡片等祖先带有 overflow:hidden / position:relative / z-index，
 * 直接渲染在卡片里会被裁剪或被相邻卡片盖住，必须离开卡片 stacking context。
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Trash2 } from 'lucide-react'

interface DeleteActionProps {
  label: string
  message: string
  onConfirm: () => void
  t: (key: string) => string
  /** 触发按钮的样式类；默认沿用记忆模块的小图标按钮。 */
  triggerClassName?: string
  /** 触发按钮里的图标尺寸，默认 13。 */
  iconSize?: number
  /** 按钮上显示的文字；不传则只显示图标。 */
  text?: string
}

const POPOVER_WIDTH = 208
const GAP = 6
const EDGE = 8

interface Placement {
  top: number
  left: number
}

function placementFor(button: HTMLElement, popover: HTMLElement | null): Placement {
  const rect = button.getBoundingClientRect()
  const height = popover?.offsetHeight ?? 112
  const left = Math.min(Math.max(EDGE, rect.right - POPOVER_WIDTH), window.innerWidth - POPOVER_WIDTH - EDGE)
  const below = rect.bottom + GAP
  const above = rect.top - height - GAP
  const top = below + height <= window.innerHeight - EDGE ? below : Math.max(EDGE, above)
  return { top, left }
}

export function DeleteAction({ label, message, onConfirm, t, triggerClassName, iconSize, text }: DeleteActionProps) {
  const [open, setOpen] = useState(false)
  const [placement, setPlacement] = useState<Placement | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (!open || buttonRef.current === null) return
    setPlacement(placementFor(buttonRef.current, popoverRef.current))
  }, [open])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target as Node
      if (rootRef.current?.contains(target)) return
      if (popoverRef.current?.contains(target)) return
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

  const toggle = (): void => {
    setPlacement(null)
    setOpen((value) => !value)
  }

  return (
    <div
      className="dmp-delete"
      ref={rootRef}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') event.stopPropagation()
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        className={triggerClassName ?? 'dmp-mem-action is-icon'}
        aria-label={label}
        title={label}
        aria-expanded={open}
        onClick={toggle}
      >
        <Trash2 size={iconSize ?? 13} strokeWidth={1.8} aria-hidden="true" />
        {text !== undefined ? <span>{text}</span> : null}
      </button>
      {open
        ? createPortal(
            <div
              ref={popoverRef}
              className="dmp-delete-pop is-floating"
              role="dialog"
              aria-label={label}
              style={
                placement === null
                  ? { top: 0, left: 0, visibility: 'hidden' }
                  : { top: placement.top, left: placement.left }
              }
            >
              <p>{message}</p>
              <div className="dmp-delete-actions">
                <button
                  type="button"
                  className="dmp-delete-confirm"
                  onClick={() => {
                    setOpen(false)
                    onConfirm()
                  }}
                >
                  {t('delete.confirm')}
                </button>
                <button type="button" className="dmp-delete-cancel" onClick={() => setOpen(false)}>
                  {t('delete.cancel')}
                </button>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}
