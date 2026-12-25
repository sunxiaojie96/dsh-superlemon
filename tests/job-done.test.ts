import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { newJobCompletions, readJobCompletions, jobDoneDriver } from '../src/host/triggers/job-done.ts'
import { parseTrigger } from '../src/host/triggers/parse.ts'
import type { JobDoneTrigger, TriggerState } from '../src/host/triggers/types.ts'

function runtime(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-job-done-'))
  mkdirSync(join(dir, 'ledger', 'jobs'), { recursive: true })
  return dir
}

function append(runtimeDir: string, entry: Record<string, unknown>): void {
  const file = join(runtimeDir, 'ledger', 'jobs', '2026-12-08.jsonl')
  const line = JSON.stringify({ kind: 'script', job: 'build', exitCode: 0, signal: null, trigger: 'cron', ...entry })
  writeFileSync(file, line + '\n', { flag: 'a' })
}

function trigger(runtimeDir: string, on: readonly JobDoneTrigger['on'][number][] = ['success']): JobDoneTrigger {
  return { kind: 'job-done', after: 'build', rawAfter: 'build', on, runtimeDir }
}

function state(): TriggerState {
  return { signature: 'job-done', delivered: null, deliveredAt: null, pending: null }
}

test('job-done：解析 on 的默认值、数组、简写与非法值', () => {
  const dir = runtime()
  const problems: string[] = []
  const parsed = parseTrigger(
    { trigger: 'job-done', job_done: { after: 'build', on: ['failure', 'timeout'] } },
    problems,
    dir,
    '.lemon',
    new Date('2026-12-08T12:00:00Z'),
    { allowJobDone: true, jobRuntimeDir: dir },
  )
  assert.equal(problems.length, 0)
  assert.equal(parsed.kind, 'job-done')
  if (parsed.kind !== 'job-done') return
  assert.deepEqual(parsed.on, ['failure', 'timeout'])
  assert.equal(parsed.runtimeDir, dir)

  const defaults = parseTrigger(
    { trigger: 'job-done', job_done: { after: 'build' } },
    [],
    dir,
    '.lemon',
    new Date(),
    { allowJobDone: true, jobRuntimeDir: dir },
  )
  assert.equal(defaults.kind, 'job-done')
  if (defaults.kind === 'job-done') assert.deepEqual(defaults.on, ['success'])

  const all = parseTrigger(
    { trigger: 'job-done', job_done: { after: 'build', on: 'unsuccessful' } },
    [],
    dir,
    '.lemon',
    new Date(),
    { allowJobDone: true, jobRuntimeDir: dir },
  )
  assert.equal(all.kind, 'job-done')
  if (all.kind === 'job-done') assert.deepEqual(all.on, ['failure', 'timeout', 'error', 'interrupted'])
})

test('job-done：脚本任务默认拒绝，未知 on 报问题', () => {
  const dir = runtime()
  const problems: string[] = []
  const parsed = parseTrigger(
    { trigger: 'job-done', job_done: { after: 'build', on: ['nope'] } },
    problems,
    dir,
    '.lemon',
    new Date(),
    { jobRuntimeDir: dir },
  )
  assert.equal(parsed.kind, 'cron')
  assert.ok(problems.some((item) => item.includes('job-done 只用于 Worker')))
})

test('job-done：首次建基线，新完成才触发', () => {
  const dir = runtime()
  append(dir, { runId: 'old', ts: '2026-12-08T12:00:00.000Z', outcome: 'success' })
  const stateValue = state()
  assert.equal(jobDoneDriver.prime(trigger(dir), stateValue, new Date()), true)
  assert.equal(stateValue.delivered, 'old')

  assert.equal(jobDoneDriver.prime(trigger(dir), stateValue, new Date()), false)
  assert.equal(stateValue.delivered, 'old')
  const idle = jobDoneDriver.observe(trigger(dir), stateValue, new Date('2026-12-08T12:01:00Z'))
  assert.equal(idle.signal, null)
  assert.equal(idle.stateChanged, false)

  append(dir, { runId: 'new', ts: '2026-12-08T12:02:00.000Z', outcome: 'success' })
  const observed = jobDoneDriver.observe(trigger(dir), stateValue, new Date('2026-12-08T12:02:05Z'))
  assert.equal(observed.stateChanged, true)
  assert.equal(observed.signal?.kind, 'job-done')
  assert.equal(observed.signal?.version, 'new')
  assert.equal(observed.signal?.upstreamRunId, 'new')
  assert.deepEqual(stateValue.pending, { version: 'new', since: '2026-12-08T12:02:05.000Z' })
})

test('job-done：on 过滤，不匹配也推进水位；多条新记录取匹配项', () => {
  const dir = runtime()
  append(dir, { runId: 'old', ts: '2026-12-08T12:00:00.000Z', outcome: 'success' })
  const stateValue = state()
  jobDoneDriver.prime(trigger(dir, ['failure']), stateValue, new Date())

  append(dir, { runId: 'ok', ts: '2026-12-08T12:01:00.000Z', outcome: 'success' })
  const skipped = jobDoneDriver.observe(trigger(dir, ['failure']), stateValue, new Date('2026-12-08T12:01:01Z'))
  assert.equal(skipped.signal, null)
  assert.equal(skipped.stateChanged, true)
  assert.equal(stateValue.delivered, 'ok')

  append(dir, { runId: 'bad', ts: '2026-12-08T12:02:00.000Z', outcome: 'failure' })
  append(dir, { runId: 'worse', ts: '2026-12-08T12:03:00.000Z', outcome: 'timeout' })
  const matched = jobDoneDriver.observe(trigger(dir, ['failure', 'timeout']), stateValue, new Date('2026-12-08T12:03:01Z'))
  assert.equal(matched.signal?.version, 'worse')
  assert.equal(matched.signal?.detail, 'job build timeout')
})

test('job-done：ledger 坏行跳过，runId 找不到时按 deliveredAt 兜底', () => {
  const dir = runtime()
  const file = join(dir, 'ledger', 'jobs', '2026-12-08.jsonl')
  writeFileSync(file, 'not json\n' + JSON.stringify({ kind: 'script', job: 'other', runId: 'x', ts: '2026-12-08T12:00:00.000Z', outcome: 'success' }) + '\n')
  assert.deepEqual(readJobCompletions(dir, 'build'), [])
  append(dir, { runId: 'a', ts: '2026-12-08T12:01:00.000Z', outcome: 'success' })
  assert.deepEqual(readJobCompletions(dir, 'build').map((item) => item.runId), ['a'])
  assert.deepEqual(newJobCompletions(readJobCompletions(dir, 'build'), 'gone', '2026-12-08T12:00:30.000Z').map((item) => item.runId), ['a'])
})

test('job-done：ready / idle 业务信号按成功运行精确匹配', () => {
  const dir = runtime()
  const problems: string[] = []
  const parsed = parseTrigger(
    { trigger: 'job-done', job_done: { after: 'build', on: ['ready', 'idle'] } },
    problems,
    dir,
    '.lemon',
    new Date(),
    { allowJobDone: true, jobRuntimeDir: dir },
  )
  assert.equal(problems.length, 0)
  assert.equal(parsed.kind, 'job-done')
  if (parsed.kind === 'job-done') assert.deepEqual(parsed.on, ['ready', 'idle'])

  append(dir, { runId: 'old', ts: '2026-12-08T12:00:00.000Z', outcome: 'success', jobSignal: 'idle' })
  const stateValue = state()
  jobDoneDriver.prime(trigger(dir, ['ready']), stateValue, new Date())

  // 成功但没有信号：不匹配 ready，也不匹配 idle，但水位推进。
  append(dir, { runId: 'plain', ts: '2026-12-08T12:01:00.000Z', outcome: 'success', jobSignal: null })
  const plain = jobDoneDriver.observe(trigger(dir, ['ready']), stateValue, new Date('2026-12-08T12:01:01Z'))
  assert.equal(plain.signal, null)
  assert.equal(stateValue.delivered, 'plain')

  // idle 不匹配 ready。
  append(dir, { runId: 'idle-run', ts: '2026-12-08T12:02:00.000Z', outcome: 'success', jobSignal: 'idle' })
  const idle = jobDoneDriver.observe(trigger(dir, ['ready']), stateValue, new Date('2026-12-08T12:02:01Z'))
  assert.equal(idle.signal, null)
  assert.equal(stateValue.delivered, 'idle-run')

  // ready 匹配 ready，并带出上游信号。
  append(dir, { runId: 'ready-run', ts: '2026-12-08T12:03:00.000Z', outcome: 'success', jobSignal: 'ready' })
  const ready = jobDoneDriver.observe(trigger(dir, ['ready']), stateValue, new Date('2026-12-08T12:03:01Z'))
  assert.equal(ready.signal?.version, 'ready-run')
  assert.equal(ready.signal?.detail, 'job build success ready')
  assert.deepEqual(ready.signal?.job, { name: 'build', runId: 'ready-run', outcome: 'success', signal: 'ready' })

  // success 仍匹配所有成功运行（含带信号）；idle 只匹配 idle。
  append(dir, { runId: 'idle-2', ts: '2026-12-08T12:04:00.000Z', outcome: 'success', jobSignal: 'idle' })
  const byIdle = jobDoneDriver.observe(trigger(dir, ['idle']), stateValue, new Date('2026-12-08T12:04:01Z'))
  assert.equal(byIdle.signal?.version, 'idle-2')
  assert.equal(byIdle.signal?.job?.signal, 'idle')
  append(dir, { runId: 'ready-2', ts: '2026-12-08T12:05:00.000Z', outcome: 'success', jobSignal: 'ready' })
  const bySuccess = jobDoneDriver.observe(trigger(dir, ['success']), stateValue, new Date('2026-12-08T12:05:01Z'))
  assert.equal(bySuccess.signal?.version, 'ready-2')
  assert.equal(bySuccess.signal?.job?.signal, 'ready')
})

test('job-done：失败运行即使带 ready 信号也不匹配 ready', () => {
  const dir = runtime()
  append(dir, { runId: 'old', ts: '2026-12-08T12:00:00.000Z', outcome: 'success' })
  const stateValue = state()
  jobDoneDriver.prime(trigger(dir, ['ready']), stateValue, new Date())
  append(dir, { runId: 'bad', ts: '2026-12-08T12:01:00.000Z', outcome: 'failure', jobSignal: 'ready' })
  const observed = jobDoneDriver.observe(trigger(dir, ['ready']), stateValue, new Date('2026-12-08T12:01:01Z'))
  assert.equal(observed.signal, null)
  assert.equal(stateValue.delivered, 'bad')
})
