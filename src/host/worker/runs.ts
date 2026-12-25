/**
 * Worker 运行记录：`<workspace>/.lemon/workers/<name>/runs.jsonl`。
 *
 * 每次运行追加一行，保存结果摘要、最后一轮回复、会话 id、耗时与用量；宿主重启后
 * 补记的 interrupted 也写在这里。会话索引一并放在记录的 sessionId 里，所以这个文件
 * 就是查看历史运行和找回会话的唯一入口。
 *
 * 只追加，不滚动；读取上限由工具/调用方决定。
 */

import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import type { WorkerRunRecord, WorkerRunsResult } from '../../shared/worker.ts'

export const RUNS_FILE = 'runs.jsonl'
export const RUN_RECORD_SCHEMA = 1
export const RUN_TEXT_LIMIT = 8000

export function runsFile(directory: string): string {
  return join(directory, RUNS_FILE)
}

/** 追加一行运行记录。文件不滚动，读取上限由调用方控制。 */
export function appendRunRecord(directory: string, record: WorkerRunRecord): string {
  const file = runsFile(directory)
  mkdirSync(dirname(file), { recursive: true })
  appendFileSync(file, `${JSON.stringify(record)}\n`)
  return file
}

/** 读最近的运行记录；坏行跳过并计数。 */
export function readRunRecords(directory: string, limit = 20): WorkerRunsResult {
  const file = runsFile(directory)
  const lines = readLines(file)
  const records: WorkerRunRecord[] = []
  let skipped = 0
  for (const line of lines) {
    try {
      const parsed: unknown = JSON.parse(line)
      if (isRunRecord(parsed)) records.push(normalizeRecord(parsed))
      else skipped += 1
    } catch {
      skipped += 1
    }
  }
  return {
    path: file,
    runs: records.slice(-Math.max(1, limit)).reverse(),
    total: lines.length,
    skipped,
  }
}

/** 摘要和模型备注都限长，避免一条记录把文件撑大。 */
export function limitRunText(value: string): { text: string; truncated: boolean } {
  if (value.length <= RUN_TEXT_LIMIT) return { text: value, truncated: false }
  return { text: value.slice(0, RUN_TEXT_LIMIT), truncated: true }
}

function readLines(file: string): string[] {
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch {
    return []
  }
  return raw.split('\n').filter((line) => line.trim() !== '')
}

function isRunRecord(value: unknown): value is WorkerRunRecord {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return record.v === RUN_RECORD_SCHEMA
    && typeof record.runId === 'string'
    && typeof record.ts === 'string'
    && typeof record.outcome === 'string'
    && typeof record.sessionId === 'string'
    && typeof record.text === 'string'
}

/** 旧记录没有 reply 字段，读回时补空串，避免 UI 拿到 undefined。 */
function normalizeRecord(record: WorkerRunRecord): WorkerRunRecord {
  const normalized: WorkerRunRecord = {
    ...record,
    reply: typeof record.reply === 'string' ? record.reply : '',
  }
  // 旧记录没有 reported；不要让坏值被 UI 当成“报告”。
  if (typeof record.reported !== 'boolean') delete normalized.reported
  if (typeof normalized.input !== 'string' || normalized.input === '') delete normalized.input
  // 旧记录没有触发条件；坏值或空串直接丢弃，避免 UI 拼出残缺文案。
  if (typeof normalized.triggerAfter !== 'string' || normalized.triggerAfter.trim() === '') {
    delete normalized.triggerAfter
  } else {
    normalized.triggerAfter = normalized.triggerAfter.trim()
  }
  if (typeof normalized.triggerOn !== 'string' || normalized.triggerOn.trim() === '') {
    delete normalized.triggerOn
  } else {
    normalized.triggerOn = normalized.triggerOn.trim()
  }
  if (
    !isSeqNumber(normalized.seqStart)
    || !isSeqNumber(normalized.seqEnd)
    || normalized.seqEnd < normalized.seqStart
  ) {
    delete normalized.seqStart
    delete normalized.seqEnd
  }
  return normalized
}

function isSeqNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}
