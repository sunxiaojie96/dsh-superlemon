/**
 * 通用方格底纹：静态就是一张深浅不一的马赛克，悬停或运行中才继续呼吸。
 *
 * 格子一直挂在 DOM 里，animation 默认暂停在负延迟对应的那一帧，
 * 所以静态不是纯色，而是每格深浅都不同的纹理；激活时只切 play-state，
 * 不换层、不淡入，进出一帧都不跳。
 */

import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'

export type MosaicTone = 'running' | 'ok' | 'warn' | 'fail' | 'muted' | 'idle' | 'brand'

/** 格子边长和间距，必须和 BlockMosaic.css 里的 grid 定义一致。 */
const CELL_SIZE = 8
const CELL_GAP = 5

/** 由 seed 与序号派生的稳定伪随机数，保证同一张卡片的格子深浅固定、不随重渲染变化。 */
function cellNoise(seed: string, index: number, salt: number): number {
  let hash = 2166136261
  for (const char of `${seed}:${index}:${salt}`) {
    hash ^= char.codePointAt(0) ?? 0
    hash = Math.imul(hash, 16777619)
  }
  return ((hash >>> 0) % 10000) / 10000
}

/**
 * 每格自己的动画周期、相位和深浅权重：
 * - 周期 2.2–4.6s，负延迟让格子一开始就停在不同相位，静态就是深浅不一的马赛克；
 * - 权重 0.5–1 用平方分布压暗，多数格子偏浅、少数更亮，像提交图那样有层次。
 */
function cellStyle(seed: string, index: number): CSSProperties {
  const period = 2200 + Math.round(cellNoise(seed, index, 1) * 2400)
  const delay = -Math.round(cellNoise(seed, index, 2) * period)
  const depth = 0.5 + cellNoise(seed, index, 3) ** 2 * 0.5
  return { '--d': `${delay}ms`, '--t': `${period}ms`, '--o': depth.toFixed(3) } as CSSProperties
}

interface BlockMosaicProps {
  /** 纹理种子：同一 seed 的格子深浅/节奏稳定不变 */
  seed: string
  /** 跟随卡片状态取色 */
  tone: MosaicTone
  /** 卡片处于运行中：主动呼吸 */
  active?: boolean
  /** worker=工牌顶部横条，compact=小卡片内缩留边的整块底纹，header=面板标题区铺满 */
  variant?: 'worker' | 'compact' | 'header'
  /** 虚化 1px：小卡片上让格子边缘更软，不抢正文字形 */
  blur?: boolean
}

export const BlockMosaic = memo(function BlockMosaic({
  seed,
  tone,
  active = false,
  variant = 'worker',
  blur = false,
}: BlockMosaicProps) {
  const rootRef = useRef<HTMLSpanElement>(null)
  // 格子数量按容器实际尺寸算：宽卡片/宽页头也能铺满，窄卡片不多渲染。
  const [grid, setGrid] = useState({ cols: 0, rows: 0 })

  useLayoutEffect(() => {
    const element = rootRef.current
    if (!element) return
    const measure = (): void => {
      const cols = Math.max(1, Math.floor((element.clientWidth + CELL_GAP) / (CELL_SIZE + CELL_GAP)))
      const rows = Math.max(1, Math.ceil((element.clientHeight + CELL_GAP) / (CELL_SIZE + CELL_GAP)))
      setGrid((prev) => (prev.cols === cols && prev.rows === rows ? prev : { cols, rows }))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const cellCount = grid.cols * grid.rows

  // 只在 seed 或格子数变化时重建格子；父组件因计时等原因重渲染时不会重算 style。
  const cells = useMemo(
    () =>
      Array.from({ length: cellCount }, (_, index) => (
        <span key={index} className="dmp-mosaic-cell" style={cellStyle(seed, index)} />
      )),
    [seed, cellCount],
  )

  return (
    <span
      ref={rootRef}
      className={[
        'dmp-mosaic',
        `is-${variant}`,
        `is-tone-${tone}`,
        active ? 'is-active' : '',
        blur ? 'is-blur' : '',
      ]
        .filter((part) => part.length > 0)
        .join(' ')}
      aria-hidden="true"
    >
      {cells}
    </span>
  )
})
