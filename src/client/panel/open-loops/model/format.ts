/**
 * 日期与人话：把 due / next_review 翻译成「逾期 2 天」「今天到期」这类相对说法。
 *
 * 两类日期语义不同，不给同一套颜色：
 *   - due 决定颜色：逾期 danger、今天到 3 天内 warning、更远 muted。
 *   - next_review 只做文字提示，不抢 due 的注意力。
 */

import { dayDiff, staleDays } from './scoring.ts'
import type { LoopFacts } from './types.ts'
import { fill, shortDate } from '../../utils/format.ts'

type Translate = (key: string) => string

export type DateTone = 'danger' | 'warning' | 'muted'

export interface DateBadge {
  label: string
  hint: string
  tone: DateTone
}

/** 最晚解决日：再过多久、什么颜色。S 的 due 是历史，单独标。 */
export function dueBadge(item: LoopFacts, today: string, t: Translate): DateBadge | null {
  if (item.due === undefined) return null

  if (item.group === 'S') {
    return {
      label: t('openLoops.detail.history'),
      hint: '',
      tone: 'muted',
    }
  }

  const diff = dayDiff(item.due, today)
  if (diff === null) return { label: '', hint: '', tone: 'muted' }

  if (diff < 0) {
    return { label: fill(t('openLoops.due.overdue'), -diff), hint: t('openLoops.detail.dueHint'), tone: 'danger' }
  }
  if (diff === 0) {
    return { label: t('openLoops.due.today'), hint: t('openLoops.detail.dueHint'), tone: 'warning' }
  }
  if (diff === 1) {
    return { label: t('openLoops.due.tomorrow'), hint: t('openLoops.detail.dueHint'), tone: 'warning' }
  }
  if (diff <= 3) {
    return { label: fill(t('openLoops.due.inDays'), diff), hint: t('openLoops.detail.dueHint'), tone: 'warning' }
  }
  return { label: fill(t('openLoops.due.inDays'), diff), hint: t('openLoops.detail.dueHint'), tone: 'muted' }
}

/** 下次复核日：只做提示，不上警报色。 */
export function reviewBadge(item: LoopFacts, today: string, t: Translate): DateBadge | null {
  if (item.nextReview === undefined) return null
  const diff = dayDiff(item.nextReview, today)
  if (diff === null) return { label: shortDate(item.nextReview), hint: '', tone: 'muted' }

  if (diff < 0) {
    return { label: fill(t('openLoops.review.overdue'), -diff), hint: t('openLoops.detail.reviewHint'), tone: 'muted' }
  }
  if (diff === 0) {
    return { label: t('openLoops.review.today'), hint: t('openLoops.detail.reviewHint'), tone: 'muted' }
  }
  return { label: fill(t('openLoops.review.inDays'), diff), hint: t('openLoops.detail.reviewHint'), tone: 'muted' }
}

/** 超过 7 天没动才提示；没超过返回 null。 */
export function staleLabel(item: LoopFacts, today: string, t: Translate): string | null {
  if (item.group === 'N') return null
  const days = staleDays(item, today)
  return days > 7 ? fill(t('openLoops.stale'), days) : null
}

/** 优先级的显示文案；数据里存的是「高 / 中 / 低」。 */
export function priorityLabel(item: LoopFacts, t: Translate): string {
  if (item.priority === '高') return t('openLoops.priority.high')
  if (item.priority === '中') return t('openLoops.priority.mid')
  if (item.priority === '低') return t('openLoops.priority.low')
  return ''
}

/** 优先级的色调：高=danger、中=warning、低=默认灰。列表 tag 和详情 chip 共用。 */
export function priorityTone(priority: LoopFacts['priority']): 'danger' | 'warning' | 'muted' {
  if (priority === '高') return 'danger'
  if (priority === '中') return 'warning'
  return 'muted'
}
