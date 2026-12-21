/**
 * 统一的悬浮信息框。
 *
 * 时间轴（最近/下一次执行、触发条件、问题）和关系运行图（依赖、状态、异常）
 * 都往同一个壳里塞内容：定位、夹取、最大高度都在这里，各模块只负责把行拼出来。
 *
 * 摆放有两种：时间轴用左右（不挡同一行的后续时间点），关系图用上下（左右两侧是
 * 上下游节点，挡在右边会把下游列遮住）。两种都不会压住参照物本身。
 *
 * 一条约定：
 * 2. 卡片本身可交互（要能点「到时间轴查看」/「在关系图中查看」），鼠标从参照物
 *    移进卡片不会关闭——关闭由 useHoverTip 的延迟负责。
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'

export interface TipAnchor {
  left: number
  right: number
  top: number
  bottom: number
}

export interface InfoTipProps {
  /** 参照物的视口矩形（节点或行）。 */
  anchor: TipAnchor
  /** 标题行：头像 + 名字 + 类型。 */
  head: ReactNode
  /** 正文行。 */
  children?: ReactNode
  width?: number
  /** 摆放策略：`side` 优先左右（时间轴），`vertical` 优先上下（关系图）。 */
  placement?: 'side' | 'vertical'
  /** 指针移进卡片：取消待关闭。 */
  onEnter?: () => void
  /** 指针移出卡片：安排关闭。 */
  onLeave?: () => void
}

export function InfoTip({ anchor, head, children, width = 264, placement = 'side', onEnter, onLeave }: InfoTipProps) {
  const tipRef = useRef<HTMLDivElement | null>(null)
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)

  useLayoutEffect(() => {
    const el = tipRef.current
    if (el === null) return
    const margin = 8
    const gap = 10
    const w = el.offsetWidth
    const h = el.offsetHeight
    const mid = anchor.top + (anchor.bottom - anchor.top) / 2

    let left: number
    let top: number
    if (placement === 'vertical') {
      // 关系图：左右两侧是上下游节点，挡在右边会遮住下游列，所以优先上下。
      // 横向以节点为中心，纵向选空间更大的一侧，放不下再翻到另一边。
      const below = window.innerHeight - anchor.bottom - margin
      const above = anchor.top - margin
      const preferBelow = below >= h + gap || below >= above
      left = anchor.left + (anchor.right - anchor.left) / 2 - w / 2
      top = preferBelow ? anchor.bottom + gap : anchor.top - gap - h
      if (preferBelow && top + h > window.innerHeight - margin) top = anchor.top - gap - h
      if (!preferBelow && top < margin) top = anchor.bottom + gap
    } else if (window.innerWidth - anchor.right - margin >= w + gap) {
      // 时间轴：优先右侧；右侧放不下放左侧；两边都放不下才退到下方，并避开参照物。
      left = anchor.right + gap
      top = mid - h / 2
    } else if (anchor.left - margin >= w + gap) {
      left = anchor.left - gap - w
      top = mid - h / 2
    } else {
      left = anchor.left
      top = anchor.bottom + gap
      if (top + h > window.innerHeight - margin) top = anchor.top - gap - h
    }
    setPlace({
      left: Math.max(margin, Math.min(left, window.innerWidth - w - margin)),
      top: Math.max(margin, Math.min(top, window.innerHeight - h - margin)),
    })
  }, [anchor.left, anchor.right, anchor.top, anchor.bottom, width, placement, children])

  return (
    <div
      ref={tipRef}
      className="dmp-tip"
      style={{
        left: place?.left ?? anchor.right + 10,
        top: place?.top ?? anchor.top,
        width,
        visibility: place === null ? 'hidden' : 'visible',
      }}
      role="tooltip"
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      <div className="dmp-tip-head">{head}</div>
      {children}
    </div>
  )
}

export interface TipRowProps {
  label: string
  children: ReactNode
}

export function TipRow({ label, children }: TipRowProps) {
  return (
    <div className="dmp-tip-row">
      <span>{label}</span>
      <span>{children}</span>
    </div>
  )
}

export interface HoverTipState<T> {
  key: string
  anchor: TipAnchor
  data: T
}

export interface HoverTip<T> {
  tip: HoverTipState<T> | null
  /** 打开（或换到另一个参照物）；期间自动取消尚未触发的关闭。 */
  open: (key: string, element: Element | null, data: T) => void
  /** 指针进入卡片：保住卡片。 */
  keep: () => void
  /** 指针离开参照物/卡片：延迟关闭，留出移进卡片的时间。 */
  closeSoon: () => void
  /** 立即关闭（刷新、切换视图、开始拖拽时用）。 */
  closeNow: () => void
}

const TIP_GRACE_PX = 14

/**
 * hover 卡片的开关时序。参照物和卡片之间有空隙，直接 mouseleave 就关会点不到卡片上的按钮；
 * 而参照物本身又很小（关系图节点、时间轴圆点），鼠标原地抖一下就可能滑出去。所以离开后：
 * 1. 延迟一段时间再关；
 * 2. 期间指针只要还在参照物周围 TIP_GRACE_PX 的缓冲圈里，就取消关闭；
 * 3. 指针移进卡片本身也会取消（卡片 onEnter 调 keep）。
 */
export function useHoverTip<T>(closeDelay = 260): HoverTip<T> {
  const [tip, setTip] = useState<HoverTipState<T> | null>(null)
  const timer = useRef<number | null>(null)
  const watcher = useRef<((event: PointerEvent) => void) | null>(null)
  const anchor = useRef<TipAnchor | null>(null)

  const clear = useCallback((): void => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current)
      timer.current = null
    }
    if (watcher.current !== null) {
      window.removeEventListener('pointermove', watcher.current)
      watcher.current = null
    }
  }, [])

  useEffect(() => clear, [clear])

  const open = useCallback((key: string, element: Element | null, data: T): void => {
    if (element === null) return
    clear()
    const rect = element.getBoundingClientRect()
    const box = { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }
    anchor.current = box
    setTip({ key, anchor: box, data })
  }, [clear])

  const closeSoon = useCallback((): void => {
    if (timer.current !== null) return
    watcher.current = (event: PointerEvent): void => {
      const box = anchor.current
      if (box === null) return
      const inside = event.clientX >= box.left - TIP_GRACE_PX
        && event.clientX <= box.right + TIP_GRACE_PX
        && event.clientY >= box.top - TIP_GRACE_PX
        && event.clientY <= box.bottom + TIP_GRACE_PX
      if (inside) clear()
    }
    window.addEventListener('pointermove', watcher.current, { passive: true })
    timer.current = window.setTimeout(() => {
      timer.current = null
      setTip(null)
    }, closeDelay)
  }, [clear, closeDelay])

  const closeNow = useCallback((): void => {
    clear()
    setTip(null)
  }, [clear])

  return useMemo(
    () => ({ tip, open, keep: clear, closeSoon, closeNow }),
    [tip, open, clear, closeSoon, closeNow],
  )
}
