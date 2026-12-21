/**
 * 日记录的纯数据换算：快照摘要 → 列表项、详情 → 可写回的记录，
 * 以及「界面上的新内容」→「要发给宿主的一串写操作」。
 *
 * 抽成纯函数是为了能单独测：多步保存最容易出错的地方就是差异计算。
 */

import type { LemonMemoryEntryDetail, LemonRecordEditInput } from '../../../../shared/memory.ts'
import type { DayRecord, LoadedRecord, RecordEntry, RecordListItem } from './types.ts'

export function entryHeading(entry: RecordEntry): string {
  return `${entry.time} ${entry.title}`
}

export function toListItem(summary: {
  date?: string
  id: string
  title: string
  preview: string
  tags: string[]
  sessions?: string[]
  entryCount?: number
  path: string
  version: string
}): RecordListItem {
  return {
    date: summary.date ?? summary.id,
    title: summary.title,
    summary: summary.preview,
    tags: summary.tags,
    sessions: summary.sessions ?? [],
    entryCount: summary.entryCount ?? 0,
    path: summary.path,
    version: summary.version,
  }
}

export function toLoaded(detail: LemonMemoryEntryDetail): LoadedRecord {
  const entries = detail.entries ?? []
  return {
    date: detail.date ?? detail.id,
    title: detail.title,
    summary: detail.preview,
    tags: detail.tags,
    sessions: detail.sessions ?? [],
    entries,
    entryCount: detail.entryCount ?? entries.length,
    path: detail.path,
    version: detail.version,
  }
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

/** 一次写操作；按数组顺序串行执行，后一步用前一步返回的 version。 */
export type RecordPlanStep =
  | { kind: 'meta'; patch: Omit<LemonRecordEditInput, 'date' | 'version'> }
  | { kind: 'remove'; heading: string }
  | { kind: 'edit'; heading: string; content: string; newHeading: string }
  | { kind: 'append'; at: string; topic: string; body: string }

/**
 * 把「编辑后的整天内容」拆成宿主能理解的几步。
 *
 * 宿主不允许改条目的时间前缀，所以时间变了就等于「删掉旧的 + 按新时间追加」。
 * 条目按时间去重：同一个时间只可能对应一条。
 */
export function planRecordMutations(record: LoadedRecord, next: DayRecord): RecordPlanStep[] {
  const steps: RecordPlanStep[] = []

  const patch: Omit<LemonRecordEditInput, 'date' | 'version'> = {}
  if (next.summary !== record.summary) patch.summary = next.summary
  if (!sameStrings(next.tags, record.tags)) patch.tags = [...next.tags]
  if (patch.summary !== undefined || patch.tags !== undefined) steps.push({ kind: 'meta', patch })

  const originalByTime = new Map(record.entries.map((entry) => [entry.time, entry]))
  const nextByTime = new Map(next.entries.map((entry) => [entry.time, entry]))

  for (const entry of record.entries) {
    if (!nextByTime.has(entry.time)) steps.push({ kind: 'remove', heading: entryHeading(entry) })
  }

  for (const entry of next.entries) {
    const before = originalByTime.get(entry.time)
    if (before === undefined) {
      steps.push({ kind: 'append', at: entry.time, topic: entry.title, body: entry.body })
      continue
    }
    if (before.title !== entry.title || before.body !== entry.body) {
      steps.push({
        kind: 'edit',
        heading: entryHeading(before),
        content: entry.body,
        newHeading: entryHeading(entry),
      })
    }
  }

  return steps
}

/** 单条条目保存：时间没变就原地改，时间变了就删旧追加新。 */
export function planEntryMutation(record: LoadedRecord, index: number, entry: RecordEntry): RecordPlanStep[] {
  const original = record.entries[index]
  if (original === undefined) throw new Error('条目不存在，请重新读取')
  if (entry.time === original.time) {
    return [
      {
        kind: 'edit',
        heading: entryHeading(original),
        content: entry.body,
        newHeading: entryHeading(entry),
      },
    ]
  }
  // 宿主 editRecord 不允许改时间前缀：先删旧条目，再按新时间追加。
  return [
    { kind: 'remove', heading: entryHeading(original) },
    { kind: 'append', at: entry.time, topic: entry.title, body: entry.body },
  ]
}
