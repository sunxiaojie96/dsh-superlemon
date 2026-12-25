/**
 * 脚本任务的台账与日志：按天一个 JSONL 台账（append-only）、每个任务每天一个日志文件；
 * 两者都只保留最近 30 天（pruneLedger / pruneLogs）。
 */

import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, rmdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'

import type { WatchdogRunTrigger } from '../../shared/watchdog.ts'
import type { JobSignal } from '../../shared/trigger.ts'

export interface LedgerEntry {
  ts: string
  kind: 'script'
  workspace: string
  job: string
  runId: string
  trigger: WatchdogRunTrigger
  /** 触发信号的事件流（cron 表达式 / 路径 / worker 名）；手动运行为 null。 */
  triggerKey: string | null
  /** 触发信号的版本（分钟 / 文件指纹 / runId）。 */
  triggerVersion: string | null
  outcome: 'success' | 'failure' | 'timeout' | 'error' | 'interrupted'
  durationMs: number
  exitCode: number | null
  signal: string | null
  /** 脚本声明的业务信号；旧台账没有这个字段。 */
  jobSignal?: JobSignal | null
  log: string
  note: string | null
}

export function ledgerFile(runtimeDir: string, dateKey: string): string {
  return join(runtimeDir, 'ledger', 'jobs', `${dateKey}.jsonl`)
}

export function appendLedger(runtimeDir: string, dateKey: string, entry: LedgerEntry): void {
  const file = ledgerFile(runtimeDir, dateKey)
  mkdirSync(dirname(file), { recursive: true })
  appendFileSync(file, `${JSON.stringify(entry)}\n`)
}

/**
 * 读某个时间窗内的台账。台账按天分文件，这里直接扫目录里的 JSONL；
 * 只保留 30 天，文件量很小，不需要索引。
 */
export function readLedger(runtimeDir: string, from: number, to: number): LedgerEntry[] {
  const dir = join(runtimeDir, 'ledger', 'jobs')
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  const entries: LedgerEntry[] = []
  for (const name of names) {
    if (!/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)) continue
    let text: string
    try {
      text = readFileSync(join(dir, name), 'utf8')
    } catch {
      continue
    }
    for (const line of text.split('\n')) {
      if (line === '') continue
      let entry: LedgerEntry
      try {
        entry = JSON.parse(line) as LedgerEntry
      } catch {
        continue
      }
      const at = Date.parse(entry.ts)
      if (!Number.isFinite(at) || at < from || at > to) continue
      entries.push(entry)
    }
  }
  entries.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts))
  return entries
}

export function logFile(runtimeDir: string, job: string, dateKey: string): string {
  return join(runtimeDir, 'logs', safeName(job), `${dateKey}.log`)
}

export function appendLogHeader(file: string, line: string): void {
  mkdirSync(dirname(file), { recursive: true })
  appendFileSync(file, line.endsWith('\n') ? line : `${line}\n`)
}

const pad2 = (value: number): string => String(value).padStart(2, '0')

/**
 * 日志头部用的本地时间：`2026-12-09 11:30:00.002 +08:00`。
 * 带时区偏移，换机器/换时区后也能对上真实发生时间。
 */
export function formatLocalTime(date: Date): string {
  const offset = -date.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const total = Math.abs(offset)
  const clock = `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}.${String(date.getMilliseconds()).padStart(3, '0')}`
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${clock} ${sign}${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`
}

/** 任务最近一次运行的日志文件；没有就跑过。 */
export function latestLogFile(runtimeDir: string, job: string): string | null {
  const dir = join(runtimeDir, 'logs', safeName(job))
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return null
  }
  const files = names.filter((name) => name.endsWith('.log')).sort()
  const last = files.at(-1)
  return last === undefined ? null : join(dir, last)
}

export function tailLog(file: string, lines: number): string {
  const text = readFileSync(file, 'utf8')
  const parts = text.split('\n')
  return parts.slice(-Math.max(1, lines)).join('\n')
}

/** 清掉超过 keepDays 天的台账文件。 */
export function pruneLedger(runtimeDir: string, keepDays: number): void {
  const dir = join(runtimeDir, 'ledger', 'jobs')
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  const cutoff = Date.now() - keepDays * 86_400_000
  for (const name of names) {
    if (!/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)) continue
    const file = join(dir, name)
    try {
      if (statSync(file).mtimeMs < cutoff) rmSync(file, { force: true })
    } catch {
      // 删不掉就留着，不影响调度。
    }
  }
}

function safeName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]/g, '_')
}

/** 清掉超过 keepDays 天的任务日志（每个任务每天一个文件），清空的任务目录顺手删掉。 */
export function pruneLogs(runtimeDir: string, keepDays: number): void {
  const dir = join(runtimeDir, 'logs')
  let jobs: string[]
  try {
    jobs = readdirSync(dir)
  } catch {
    return
  }
  const cutoff = Date.now() - keepDays * 86_400_000
  for (const job of jobs) {
    const jobDir = join(dir, job)
    let names: string[]
    try {
      names = readdirSync(jobDir)
    } catch {
      continue
    }
    for (const name of names) {
      // 每次运行的信号文件形如 `<date>.log.<runId>.signal`，随日志一起清理。
      if (!/^\d{4}-\d{2}-\d{2}\.log(\.[A-Za-z0-9_.-]+\.signal)?$/.test(name)) continue
      const file = join(jobDir, name)
      try {
        if (statSync(file).mtimeMs < cutoff) rmSync(file, { force: true })
      } catch {
        // 删不掉就留着，不影响调度。
      }
    }
    try {
      if (readdirSync(jobDir).length === 0) rmdirSync(jobDir)
    } catch {
      // 目录非空或删不掉就留着。
    }
  }
}
