import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { parseCron } from '../src/host/cron.ts'
import { TriggerEngine, type TriggerTarget } from '../src/host/triggers/engine.ts'
import type { TriggerSignal, TriggerState } from '../src/host/triggers/types.ts'

function tempWorkspace(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'lemon-trigger-engine-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  })
  return dir
}

function memoryStore(initial: TriggerState | null = null): {
  state: TriggerState | null
  writes: Array<TriggerState | null>
  store: { read: () => TriggerState | null; write: (next: TriggerState | null) => void; save: () => void }
} {
  const box = {
    state: initial,
    writes: [] as Array<TriggerState | null>,
    store: {
      read: () => box.state,
      write: (next: TriggerState | null) => {
        box.state = next
        box.writes.push(next)
      },
      save: () => {},
    },
  }
  return box
}

function target(
  workspace: string,
  trigger: TriggerTarget<{ label: string }>['trigger'],
  store: TriggerTarget<{ label: string }>['store'],
  overrides: Partial<Pick<TriggerTarget<{ label: string }>, 'enabled' | 'runnable'>> = {},
): TriggerTarget<{ label: string }> {
  return {
    id: 'demo',
    workspace,
    trigger,
    enabled: true,
    runnable: true,
    store,
    data: { label: 'demo' },
    ...overrides,
  }
}

test('engine：文件变化基线、settle、消费和 nextWake', (t) => {
  const workspace = tempWorkspace(t)
  const inbox = join(workspace, 'inbox')
  mkdirSync(inbox)
  writeFileSync(join(inbox, 'a.txt'), 'one')
  const box = memoryStore()
  const trigger = {
    kind: 'file-change' as const,
    watch: {
      path: inbox,
      rawPath: 'inbox',
      recursive: false,
      patterns: [],
      ignore: [],
      settleSeconds: 0,
    },
  }
  const item = target(workspace, trigger, box.store)
  const starts: TriggerSignal[] = []
  const engine = new TriggerEngine<{ label: string }>({
    canStart: () => true,
    start: (_target, signal) => {
      starts.push(signal)
      return true
    },
  })
  const t0 = new Date(2026, 11, 6, 12, 0, 0)

  engine.prepare([item], t0)
  assert.notEqual(box.state?.delivered, null)
  engine.dispatch([item], t0)
  assert.equal(starts.length, 0, '首次只建基线，不触发')

  writeFileSync(join(inbox, 'a.txt'), 'two')
  engine.dispatch([item], new Date(t0.getTime() + 5_000))
  assert.equal(starts.length, 1)
  assert.equal(starts[0]?.kind, 'file-change')
  assert.equal(starts[0]?.path, inbox)

  engine.dispatch([item], new Date(t0.getTime() + 10_000))
  assert.equal(starts.length, 1, '同一版本不重复触发')

  const wake = engine.nextWake([item], new Date(t0.getTime() + 10_000))
  assert.equal(wake?.getTime(), t0.getTime() + 15_000)
})

test('engine：只改 ctime（macOS macl）不算文件变化', (t) => {
  const workspace = tempWorkspace(t)
  const inbox = join(workspace, 'inbox')
  mkdirSync(inbox)
  const file = join(inbox, 'a.txt')
  writeFileSync(file, 'one')
  const box = memoryStore()
  const trigger = {
    kind: 'file-change' as const,
    watch: {
      path: inbox,
      rawPath: 'inbox',
      recursive: false,
      patterns: [],
      ignore: [],
      settleSeconds: 0,
    },
  }
  const item = target(workspace, trigger, box.store)
  const starts: TriggerSignal[] = []
  const engine = new TriggerEngine<{ label: string }>({
    canStart: () => true,
    start: (_target, signal) => {
      starts.push(signal)
      return true
    },
  })
  const t0 = new Date(2026, 11, 6, 12, 0, 0)
  engine.prepare([item], t0)
  engine.dispatch([item], t0)
  assert.equal(starts.length, 0)

  // chmod 只更新 ctime，size/mtime/inode 都不变；不能当成文件变化。
  chmodSync(file, 0o755)
  engine.dispatch([item], new Date(t0.getTime() + 5_000))
  assert.equal(starts.length, 0, 'ctime 变化不应触发')

  writeFileSync(file, 'two')
  engine.dispatch([item], new Date(t0.getTime() + 10_000))
  assert.equal(starts.length, 1, '内容变化仍然触发')
})

test('engine：canStart 拒绝时保留 pending，下一轮还能补跑', (t) => {
  const workspace = tempWorkspace(t)
  const inbox = join(workspace, 'inbox')
  mkdirSync(inbox)
  writeFileSync(join(inbox, 'a.txt'), 'one')
  const box = memoryStore()
  const trigger = {
    kind: 'file-change' as const,
    watch: {
      path: inbox,
      rawPath: 'inbox',
      recursive: false,
      patterns: [],
      ignore: [],
      settleSeconds: 0,
    },
  }
  const item = target(workspace, trigger, box.store)
  const starts: TriggerSignal[] = []
  let allow = false
  const engine = new TriggerEngine<{ label: string }>({
    canStart: () => allow,
    start: (_target, signal) => {
      starts.push(signal)
      return true
    },
  })
  const t0 = new Date(2026, 11, 6, 12, 0, 0)
  engine.prepare([item], t0)
  const baseline = box.state?.delivered

  // 内容和长度都要变：只改同长度内容时，文件系统的修改时间粒度可能
  // 让两次写入得到同一个指纹，这个用例就会偶发失败。
  writeFileSync(join(inbox, 'a.txt'), 'two-longer')
  engine.dispatch([item], new Date(t0.getTime() + 5_000))
  assert.equal(starts.length, 0)
  assert.equal(box.state?.delivered, baseline)
  assert.notEqual(box.state?.pending, null)

  allow = true
  engine.dispatch([item], new Date(t0.getTime() + 10_000))
  assert.equal(starts.length, 1)
  assert.notEqual(box.state?.delivered, baseline)
  assert.equal(box.state?.pending, null)
})

test('engine：旧 lastMinute 只给 cron 继承，换成 file-change 会重置', (t) => {
  const workspace = tempWorkspace(t)
  const inbox = join(workspace, 'inbox')
  mkdirSync(inbox)
  writeFileSync(join(inbox, 'a.txt'), 'one')
  const box = memoryStore({
    signature: '',
    delivered: '2026-12-06T12:00',
    deliveredAt: null,
    pending: null,
  })
  const trigger = {
    kind: 'file-change' as const,
    watch: {
      path: inbox,
      rawPath: 'inbox',
      recursive: false,
      patterns: [],
      ignore: [],
      settleSeconds: 60,
    },
  }
  const item = target(workspace, trigger, box.store)
  const starts: TriggerSignal[] = []
  const engine = new TriggerEngine<{ label: string }>({
    canStart: () => true,
    start: (_target, signal) => {
      starts.push(signal)
      return true
    },
  })
  engine.prepare([item], new Date(2026, 11, 6, 12, 0, 0))
  assert.notEqual(box.state?.delivered, '2026-12-06T12:00')
  assert.match(box.state?.signature ?? '', /^file-change\|/)
  engine.dispatch([item], new Date(2026, 11, 6, 12, 0, 1))
  assert.equal(starts.length, 0, '换 trigger 后只建基线，不补跑')
})

test('engine：停用清状态、cron prepare 跳过当前分钟', () => {
  const workspace = '/tmp/lemon-trigger-engine-cron'
  const cron = parseCron('* * * * *')
  const trigger = { kind: 'cron' as const, schedule: '* * * * *', cron }
  const box = memoryStore()
  const item = target(workspace, trigger, box.store)
  const starts: TriggerSignal[] = []
  const engine = new TriggerEngine<{ label: string }>({
    canStart: () => true,
    start: (_target, signal) => {
      starts.push(signal)
      return true
    },
  })
  const at = new Date(2026, 11, 6, 12, 0, 0)
  engine.prepare([item], at)
  assert.equal(box.state?.delivered, '2026-12-06T12:00')
  engine.dispatch([item], at)
  assert.equal(starts.length, 0)

  engine.dispatch([item], new Date(at.getTime() + 60_000))
  assert.equal(starts.length, 1)
  assert.equal(starts[0]?.kind, 'cron')

  engine.prepare([{ ...item, enabled: false }], at)
  assert.equal(box.state, null, '停用后清掉 trigger 状态，重新启用从新基线开始')
})
