import test from 'node:test'
import assert from 'node:assert/strict'

import type { LemonMemoryEntryDetail } from '../src/shared/memory.ts'
import {
  entryHeading,
  planEntryMutation,
  planRecordMutations,
  toListItem,
  toLoaded,
} from '../src/client/panel/records/model/record-plan.ts'
import type { LoadedRecord } from '../src/client/panel/records/model/types.ts'

const record: LoadedRecord = {
  date: '2026-12-03',
  title: 'DSH 记忆插件',
  summary: '把未决条目做成三栏仪表盘。',
  tags: ['工作区/记忆系统', 'dsh'],
  sessions: ['session-3f9a21'],
  entries: [
    { time: '09:20', title: '定下三栏结构', body: '左栏分组、中间列表、右侧详情。' },
    { time: '11:05', title: '打分口径', body: '阈值 25。' },
  ],
  entryCount: 2,
  path: '/tmp/memory/records/202612/2026-12-03.md',
  version: 'v1',
}

test('快照摘要映射成列表项，日期优先用 date 字段', () => {
  const item = toListItem({
    date: '2026-12-03',
    id: '2026-12-03',
    title: 'DSH 记忆插件',
    preview: '把未决条目做成三栏仪表盘。',
    tags: ['dsh'],
    sessions: ['session-1'],
    entryCount: 2,
    path: '/tmp/a.md',
    version: 'v1',
  })
  assert.equal(item.date, '2026-12-03')
  assert.equal(item.summary, '把未决条目做成三栏仪表盘。')
  assert.equal(item.entryCount, 2)
  assert.deepEqual(item.sessions, ['session-1'])
})

test('没有 sessions / entryCount 时给默认值', () => {
  const item = toListItem({
    id: '2026-12-01',
    title: 'x',
    preview: 'y',
    tags: [],
    path: '/tmp/b.md',
    version: 'v2',
  })
  assert.equal(item.date, '2026-12-01')
  assert.deepEqual(item.sessions, [])
  assert.equal(item.entryCount, 0)
})

test('详情映射成可写回的记录，条目数兜底用 entries.length', () => {
  const detail = {
    module: 'records',
    id: '2026-12-03',
    date: '2026-12-03',
    title: 'DSH 记忆插件',
    status: 'active',
    preview: '摘要',
    tags: ['dsh'],
    sources: [],
    path: '/tmp/a.md',
    version: 'v3',
    createTime: '2026-12-03',
    updateTime: '2026-12-03',
    pinned: false,
    counts: { positive: 0, negative: 0 },
    meta: {},
    sections: {},
    body: '',
    entries: [{ time: '09:20', title: '定下三栏结构', body: '正文' }],
  } satisfies LemonMemoryEntryDetail

  const loaded = toLoaded(detail)
  assert.equal(loaded.date, '2026-12-03')
  assert.equal(loaded.entryCount, 1)
  assert.equal(loaded.version, 'v3')
  assert.equal(entryHeading(loaded.entries[0]!), '09:20 定下三栏结构')
})

test('没改内容时不产生任何写操作', () => {
  assert.deepEqual(planRecordMutations(record, record), [])
})

test('只改摘要和标签时只发一次头部修改', () => {
  const steps = planRecordMutations(record, {
    ...record,
    summary: '新的摘要',
    tags: ['工作区/记忆系统', 'dsh', 'ui'],
  })
  assert.deepEqual(steps, [{ kind: 'meta', patch: { summary: '新的摘要', tags: ['工作区/记忆系统', 'dsh', 'ui'] } }])
})

test('改标题和正文走原地编辑，改时间走删除再追加', () => {
  const steps = planRecordMutations(record, {
    ...record,
    entries: [
      { time: '09:20', title: '定下三栏结构', body: '左栏分组、中间列表、右侧详情。\n\n补一句。' },
      { time: '13:30', title: '打分口径', body: '阈值 25。' },
    ],
  })
  assert.deepEqual(steps, [
    { kind: 'remove', heading: '11:05 打分口径' },
    {
      kind: 'edit',
      heading: '09:20 定下三栏结构',
      content: '左栏分组、中间列表、右侧详情。\n\n补一句。',
      newHeading: '09:20 定下三栏结构',
    },
    { kind: 'append', at: '13:30', topic: '打分口径', body: '阈值 25。' },
  ])
})

test('删掉一条、新增一条', () => {
  const steps = planRecordMutations(record, {
    ...record,
    entries: [
      record.entries[0]!,
      { time: '16:00', title: '视觉校验', body: '截图确认。' },
    ],
  })
  assert.deepEqual(steps, [
    { kind: 'remove', heading: '11:05 打分口径' },
    { kind: 'append', at: '16:00', topic: '视觉校验', body: '截图确认。' },
  ])
})

test('单条保存：时间不变只改一条', () => {
  const steps = planEntryMutation(record, 1, { time: '11:05', title: '打分口径', body: '阈值 25，按 min(10, 天数)。' })
  assert.deepEqual(steps, [
    {
      kind: 'edit',
      heading: '11:05 打分口径',
      content: '阈值 25，按 min(10, 天数)。',
      newHeading: '11:05 打分口径',
    },
  ])
})

test('单条保存：时间变了先删旧再追加', () => {
  const steps = planEntryMutation(record, 0, { time: '10:00', title: '定下三栏结构', body: '左栏分组。' })
  assert.deepEqual(steps, [
    { kind: 'remove', heading: '09:20 定下三栏结构' },
    { kind: 'append', at: '10:00', topic: '定下三栏结构', body: '左栏分组。' },
  ])
})

test('单条保存：条目不存在时报错', () => {
  assert.throws(() => planEntryMutation(record, 9, { time: '10:00', title: 'x', body: 'y' }), /条目不存在/)
})
