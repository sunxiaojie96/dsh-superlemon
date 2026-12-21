/**
 * open-loops 打分与排序：客户端和宿主工具共用同一套规则。
 *
 * 规则要点（来自 design/memory-rules/open-loops/README.md）：
 *   - 组底分 W 25、A 8、C 5、B 3、D 2；N/S 不参与。
 *   - due：过期 50 + min(10, 过期天数)，今天 40，未来 max(0, 40 - 4 * 天数)。
 *   - next_review：过期 25 + min(10, 过期天数)，今天 20，未来 max(0, 20 - 3 * 天数)。
 *   - due / next_review 取较高的一项，避免同一个紧迫信号重复加分。
 *   - priority 高 +20、中 +10、低 +3；超过 7 天没动，最多再加 5。
 *   - 默认阈值 25；N 组不进「最该看」。
 */

import type { OpenLoopGroup, OpenLoopPriority } from './open-loops.ts'

/** 只依赖打分需要的字段；客户端的 LoopFacts 结构上兼容。 */
export interface OpenLoopScoreFacts {
  id: string
  group: OpenLoopGroup
  priority?: OpenLoopPriority
  due?: string
  nextReview?: string
  updateTime: string
}

export type OpenLoopSort = 'review' | 'due' | 'score' | 'updated'

/** 默认阈值，与 CLI 的 `--threshold` 默认值一致。 */
export const DEFAULT_THRESHOLD = 25

/** 组底分。W 卡点常驻，底分单独就达到阈值。 */
export const GROUP_BASE: Record<OpenLoopGroup, number> = {
  W: 25,
  A: 8,
  C: 5,
  B: 3,
  D: 2,
  S: 0,
  N: 0,
}

/** 把 YYYY-MM-DD 换成自 1970-01-01 起的天数；非法日期返回 null。 */
export function toDayNumber(date: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000)
}

/** date 比 today 晚几天；负数表示已经过了。 */
export function dayDiff(date: string, today: string): number | null {
  const left = toDayNumber(date)
  const right = toDayNumber(today)
  if (left === null || right === null) return null
  return left - right
}

/** 本地日期，格式 YYYY-MM-DD。 */
export function todayIso(): string {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

/** 条目创建后多少天没动过。 */
export function staleDays(item: OpenLoopScoreFacts, today: string): number {
  const diff = dayDiff(today, item.updateTime)
  return diff === null || diff < 0 ? 0 : diff
}

export type ScorePartKey = 'base' | 'due' | 'review' | 'priority' | 'stale'

export interface ScorePart {
  key: ScorePartKey
  value: number
}

/** 把一条的分数拆成可解释的几块。 */
export function scoreParts(item: OpenLoopScoreFacts, today: string): ScorePart[] {
  if (item.group === 'N') return []

  const parts: ScorePart[] = []

  const base = GROUP_BASE[item.group]
  if (base > 0) parts.push({ key: 'base', value: base })

  // S 的 due 是搁置前的历史，不参与逾期。
  let due: ScorePart | null = null
  if (item.due !== undefined && item.group !== 'S') {
    const diff = dayDiff(item.due, today)
    if (diff !== null) {
      const value = diff < 0
        ? 50 + Math.min(10, -diff)
        : diff === 0
          ? 40
          : Math.max(0, 40 - diff * 4)
      if (value > 0) due = { key: 'due', value }
    }
  }

  let review: ScorePart | null = null
  if (item.nextReview !== undefined) {
    const diff = dayDiff(item.nextReview, today)
    if (diff !== null) {
      const value = diff < 0
        ? 25 + Math.min(10, -diff)
        : diff === 0
          ? 20
          : Math.max(0, 20 - diff * 3)
      if (value > 0) review = { key: 'review', value }
    }
  }

  // 两个日期常常指向同一件事，只取更紧迫的一项，避免重复计分。
  if (due !== null && (review === null || due.value >= review.value)) parts.push(due)
  else if (review !== null) parts.push(review)

  if (item.priority === '高') parts.push({ key: 'priority', value: 20 })
  else if (item.priority === '中') parts.push({ key: 'priority', value: 10 })
  else if (item.priority === '低') parts.push({ key: 'priority', value: 3 })

  const stale = staleDays(item, today)
  if (stale > 7) parts.push({ key: 'stale', value: Math.min(5, stale - 7) })

  return parts
}

/** 一条的分数；N 组固定 0。 */
export function scoreLoop(item: OpenLoopScoreFacts, today: string): number {
  return scoreParts(item, today).reduce((sum, part) => sum + part.value, 0)
}

/** 是否已过最晚解决日；S 的 due 是历史，N 不写 due，都不算逾期。 */
export function isOverdue(item: OpenLoopScoreFacts, today: string): boolean {
  if (item.group === 'S' || item.group === 'N' || item.due === undefined) return false
  const diff = dayDiff(item.due, today)
  return diff !== null && diff < 0
}

/** 是否在 n 天内到期（含今天）。 */
export function isDueSoon(item: OpenLoopScoreFacts, today: string, days: number): boolean {
  if (item.group === 'S' || item.group === 'N' || item.due === undefined) return false
  const diff = dayDiff(item.due, today)
  return diff !== null && diff >= 0 && diff <= days
}

/** 日期升序，空值排最后；YYYY-MM-DD 可以直接按字符串比。 */
function compareDateAsc(a: string | undefined, b: string | undefined): number {
  if (a === undefined && b === undefined) return 0
  if (a === undefined) return 1
  if (b === undefined) return -1
  return a.localeCompare(b)
}

/**
 * 列表排序。
 *
 *   review  —— 规则默认：next_review 升序、空值最后，再 due，再 update_time。
 *   due     —— 最晚解决日升序。
 *   updated —— 最近更新优先。
 *   score   —— 分数降序；同分回落到规则默认顺序。
 */
export function sortLoops<T extends OpenLoopScoreFacts>(
  items: readonly T[],
  mode: OpenLoopSort,
  today: string,
): T[] {
  const list = [...items]
  list.sort((a, b) => {
    if (mode === 'score') {
      const byScore = scoreLoop(b, today) - scoreLoop(a, today)
      if (byScore !== 0) return byScore
    }

    if (mode === 'updated') {
      const byUpdate = b.updateTime.localeCompare(a.updateTime)
      if (byUpdate !== 0) return byUpdate
      return a.id.localeCompare(b.id)
    }

    if (mode === 'due') {
      const byDue = compareDateAsc(a.due, b.due)
      if (byDue !== 0) return byDue
    } else {
      const byReview = compareDateAsc(a.nextReview, b.nextReview)
      if (byReview !== 0) return byReview
      const byDue = compareDateAsc(a.due, b.due)
      if (byDue !== 0) return byDue
    }

    const byUpdate = b.updateTime.localeCompare(a.updateTime)
    if (byUpdate !== 0) return byUpdate
    return a.id.localeCompare(b.id)
  })
  return list
}
