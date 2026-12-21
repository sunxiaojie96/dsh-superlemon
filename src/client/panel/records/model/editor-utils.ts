/** 日记录编辑共用的校验。 */

import { fill, todayIso } from '../../utils/format.ts'
import type { DayRecord, RecordEntry } from './types.ts'

export const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/
export const SUMMARY_MAX = 300

export function nowTime(): string {
  const now = new Date()
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
}

export function hasHeading(text: string): boolean {
  let inFence = false
  for (const line of text.split('\n')) {
    if (/^\s*(?:`{3,}|~{3,})/.test(line)) {
      inFence = !inFence
      continue
    }
    if (!inFence && /^ {0,3}(?:##|###)\s/.test(line)) return true
  }
  return false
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

export function validateSummary(
  summary: string,
  t: (key: string) => string,
): string | null {
  if (summary.trim() === '') return t('records.editor.validation.summary')
  if (summary.length > SUMMARY_MAX) return t('records.editor.validation.summaryMax')
  return null
}

export function validateEntry(
  record: DayRecord,
  entry: RecordEntry,
  t: (key: string) => string,
): string | null {
  if (!TIME_RE.test(entry.time)) return t('records.editor.validation.time')
  if (entry.title.trim() === '') return t('records.editor.validation.title')
  if (entry.body.trim() === '') return t('records.editor.validation.body')
  if (hasHeading(entry.body)) return t('records.editor.validation.heading')
  if (record.date === todayIso() && entry.time > nowTime()) {
    return fill(t('records.editor.validation.future'), entry.time)
  }
  return null
}
