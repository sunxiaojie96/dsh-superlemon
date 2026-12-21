/**
 * Open-loops 编辑的纯数据换算：详情 → 草稿、草稿 → 校验、草稿 → 要发给宿主的 patch。
 *
 * 规则来自宿主的 updateOpenLoop：只传改了的字段；due / dueReason / nextReview 用 null 表示清空；
 * 改了内容必须带 changeNote；日志节由宿主追加，界面只读。
 */

import type { LemonOpenLoopUpdateInput } from '../../../../shared/memory.ts'
import { OPEN_LOOP_SPECS } from '../../../../shared/open-loops.ts'
import type { OpenLoopGroupSpec } from '../../../../shared/open-loops.ts'
import { parseSections } from './sections.ts'
import type { LoadedLoop, LoopGroup, LoopPriority } from './types.ts'

export const TITLE_MAX = 80
export const SUMMARY_MAX = 80
export const TAGS_MIN = 2
export const TAGS_MAX = 5
export const REPORTER_MAX = 80

/** 编辑弹窗里的表单状态；空串表示「没写」。 */
export interface LoopDraft {
  title: string
  summary: string
  tags: string[]
  priority: LoopPriority | ''
  due: string
  dueReason: string
  nextReview: string
  reporter: string
  sections: Record<string, string>
  note: string
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

/** 这一组在弹窗里能编辑的正文节：日志节除外（宿主维护）。 */
export function editableSections(spec: OpenLoopGroupSpec): readonly string[] {
  return spec.sections.filter((name) => name !== spec.logSection)
}

export function parseTags(text: string): string[] {
  const seen = new Set<string>()
  const tags: string[] = []
  for (const part of text.split(/[,，]/)) {
    const tag = part.trim()
    if (tag !== '' && !seen.has(tag)) {
      seen.add(tag)
      tags.push(tag)
    }
  }
  return tags
}

export function draftOf(item: LoadedLoop): LoopDraft {
  const spec = OPEN_LOOP_SPECS[item.group]
  const parsed = new Map(parseSections(item.body).map((section) => [section.name, section.text]))
  const sections: Record<string, string> = {}
  for (const name of editableSections(spec)) sections[name] = parsed.get(name) ?? ''

  return {
    title: item.title,
    summary: item.summary,
    tags: [...item.tags],
    priority: item.priority ?? '',
    due: item.due ?? '',
    dueReason: item.dueReason ?? '',
    nextReview: item.nextReview ?? '',
    reporter: item.reporter ?? '',
    sections,
    note: '',
  }
}

/** 和宿主一致的校验；返回第一条错误文案，没问题返回 null。 */
export function validateDraft(
  group: LoopGroup,
  draft: LoopDraft,
  t: (key: string) => string,
): string | null {
  const spec = OPEN_LOOP_SPECS[group]

  if (draft.title.trim() === '') return t('openLoops.editor.validation.title')
  if (draft.title.trim().length > TITLE_MAX) return t('openLoops.editor.validation.titleMax')
  if (draft.summary.trim() === '') return t('openLoops.editor.validation.summary')
  if (draft.summary.trim().length > SUMMARY_MAX) return t('openLoops.editor.validation.summaryMax')
  if (draft.tags.length < TAGS_MIN || draft.tags.length > TAGS_MAX) return t('openLoops.editor.validation.tags')

  if (spec.priorityRequired && draft.priority === '') return t('openLoops.editor.validation.priority')

  const due = draft.due.trim()
  const dueReason = draft.dueReason.trim()
  if ((due === '') !== (dueReason === '')) return t('openLoops.editor.validation.duePair')
  if (dueReason.length > SUMMARY_MAX) return t('openLoops.editor.validation.dueReasonMax')

  const nextReview = draft.nextReview.trim()
  if (spec.nextReviewRequired && nextReview === '') return t('openLoops.editor.validation.nextReview')
  if (due !== '' && nextReview !== '' && nextReview > due && !spec.nextReviewAfterDue) {
    return t('openLoops.editor.validation.nextReviewAfterDue').replace('{n}', due)
  }

  if (spec.reporterRequired && draft.reporter.trim() === '') return t('openLoops.editor.validation.reporter')
  if (draft.reporter.trim().length > REPORTER_MAX) return t('openLoops.editor.validation.reporterMax')

  for (const name of editableSections(spec)) {
    const text = (draft.sections[name] ?? '').trim()
    if (text === '') return t('openLoops.editor.validation.section').replace('{n}', name)
    if (text.split('\n').some((line) => /^ {0,3}##\s+/.test(line))) {
      return t('openLoops.editor.validation.sectionHeading').replace('{n}', name)
    }
  }

  return null
}

/** 草稿和原条目比，只挑出改了的字段；什么都没改返回 null。 */
export function buildPatch(item: LoadedLoop, draft: LoopDraft): LemonOpenLoopUpdateInput | null {
  const spec = OPEN_LOOP_SPECS[item.group]
  const patch: LemonOpenLoopUpdateInput = { id: item.id, version: item.version }

  if (draft.title.trim() !== item.title) patch.title = draft.title.trim()
  if (draft.summary.trim() !== item.summary) patch.summary = draft.summary.trim()
  if (!sameStrings(draft.tags, item.tags)) patch.tags = [...draft.tags]

  if (spec.priorityRequired && draft.priority !== '' && draft.priority !== item.priority) {
    patch.priority = draft.priority
  }
  if (spec.reporterAllowed) {
    const reporter = draft.reporter.trim()
    if (reporter !== (item.reporter ?? '')) patch.reporter = reporter
  }

  if (spec.dueAllowed) {
    const due = draft.due.trim()
    const dueReason = draft.dueReason.trim()
    if (due !== (item.due ?? '') || dueReason !== (item.dueReason ?? '')) {
      // 宿主用 null 表示清空；due 和 dueReason 要一起给，它会自己判断是否清原因。
      patch.due = due === '' ? null : due
      patch.dueReason = dueReason === '' ? null : dueReason
    }
  }

  if (spec.nextReviewAllowed) {
    const nextReview = draft.nextReview.trim()
    if (nextReview !== (item.nextReview ?? '')) patch.nextReview = nextReview === '' ? null : nextReview
  }

  const original = new Map(parseSections(item.body).map((section) => [section.name, section.text]))
  const sections: Record<string, string> = {}
  for (const name of editableSections(spec)) {
    const next = (draft.sections[name] ?? '').trim()
    if (next !== (original.get(name) ?? '').trim()) sections[name] = next
  }
  if (Object.keys(sections).length > 0) patch.sections = sections

  // patch 一开始只有 id 和 version，多出来的键就是真改动。
  if (Object.keys(patch).length <= 2) return null
  patch.changeNote = draft.note.trim()
  return patch
}
