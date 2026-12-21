/** 跳转定位后的行高亮：滚动到视口、聚焦行，并闪三次（3 秒后自动清掉）。 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'

const FLASH_MS = 3000

function findRow(root: HTMLElement | null, id: string): HTMLElement | null {
  if (root === null) return null
  const rows = root.querySelectorAll<HTMLElement>('[data-flash-id]')
  for (const row of rows) {
    if (row.dataset.flashId === id) return row
  }
  return null
}

export interface RowFlashControls {
  flashId: string | null
  flash: (id: string) => void
  clearFlash: () => void
}

export function useFlashFocus(
  rootRef: RefObject<HTMLElement | null>,
  active: boolean | undefined,
): RowFlashControls {
  const [flashId, setFlashId] = useState<string | null>(null)
  const timerRef = useRef<number | null>(null)
  const rafRef = useRef<number | null>(null)

  const clearTimers = useCallback((): void => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
  }, [])

  const clearFlash = useCallback((): void => {
    clearTimers()
    setFlashId(null)
  }, [clearTimers])

  const flash = useCallback(
    (id: string): void => {
      clearTimers()
      // 先摘掉旧高亮，下一帧再加回来，确保连续点同一行时动画也能重新播放。
      setFlashId(null)
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null
        setFlashId(id)
        const row = findRow(rootRef.current, id)
        row?.scrollIntoView({ block: 'center', behavior: 'smooth' })
        row?.focus({ preventScroll: true })
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null
          setFlashId(null)
        }, FLASH_MS)
      })
    },
    [clearTimers, rootRef],
  )

  // 隐藏的 tab 残留动画会在切回来时重播；失活时立即清掉。
  useEffect(() => {
    if (active === false) clearFlash()
  }, [active, clearFlash])

  useEffect(() => clearTimers, [clearTimers])

  return { flashId, flash, clearFlash }
}
