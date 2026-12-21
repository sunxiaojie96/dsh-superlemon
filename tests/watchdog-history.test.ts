import test from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { appendLedger, ledgerFile, readLedger, type LedgerEntry } from '../src/host/watchdog/ledger.ts'

function entry(ts: string, job: string, runId: string): LedgerEntry {
  return {
    ts,
    kind: 'script',
    workspace: '/tmp/ws',
    job,
    runId,
    trigger: 'cron',
    triggerKey: '*/5 * * * *',
    triggerVersion: '1',
    outcome: 'success',
    durationMs: 1200,
    exitCode: 0,
    signal: null,
    log: '',
    note: null,
  }
}

test('readLedger：按时间窗过滤并排序，坏行跳过', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lemon-ledger-'))
  try {
    appendLedger(dir, '2026-12-09', entry('2026-12-09T10:00:00.000Z', 'a', 'r1'))
    appendLedger(dir, '2026-12-09', entry('2026-12-09T12:00:00.000Z', 'a', 'r3'))
    appendLedger(dir, '2026-12-09', entry('2026-12-09T11:00:00.000Z', 'b', 'r2'))
    appendFileSync(ledgerFile(dir, '2026-12-09'), '{bad json}\n')
    const from = Date.parse('2026-12-09T10:30:00.000Z')
    const to = Date.parse('2026-12-09T12:30:00.000Z')
    const runs = readLedger(dir, from, to)
    assert.deepEqual(runs.map((run) => run.runId), ['r2', 'r3'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readLedger：没有台账目录时返回空数组', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lemon-ledger-empty-'))
  try {
    assert.deepEqual(readLedger(dir, 0, Date.now()), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
