import test from 'node:test'
import assert from 'node:assert/strict'

import type { LemonMemoryEntryDetail, LemonMemoryEntrySummary } from '../src/shared/memory.ts'
import { toListItem, toLoaded } from '../src/client/panel/open-loops/model/adapters.ts'
import { scoreLoop } from '../src/client/panel/open-loops/model/scoring.ts'

/** 宿主一定给的字段；可选字段在下面按用例单独加。 */
const baseSummary: LemonMemoryEntrySummary = {
  module: 'openLoops',
  id: 'OL-0007',
  title: '3003 端口全量日期确认',
  status: 'A',
  preview: '产品确认域名版 12-28 全量。',
  tags: ['编码/安全', 'app'],
  sources: [],
  path: '/tmp/memory/open-loops/A-等待决策/OL-0007-3003端口全量日期确认.md',
  version: 'v1',
  createTime: '2026-11-28',
  updateTime: '2026-12-01',
  pinned: false,
  counts: { positive: 0, negative: 0 },
}

const summary: LemonMemoryEntrySummary = {
  ...baseSummary,
  group: 'A',
  priority: '高',
  due: '2026-12-05',
  dueReason: '关端口窗口定在 12-31 前',
  nextReview: '2026-12-04',
}

test('摘要映射成列表项：组、预览、日期和可选字段都带过来', () => {
  const item = toListItem(summary)
  assert.equal(item.id, 'OL-0007')
  assert.equal(item.group, 'A')
  assert.equal(item.preview, '产品确认域名版 12-28 全量。')
  assert.equal(item.priority, '高')
  assert.equal(item.due, '2026-12-05')
  assert.equal(item.dueReason, '关端口窗口定在 12-31 前')
  assert.equal(item.nextReview, '2026-12-04')
  assert.equal(item.version, 'v1')
  assert.deepEqual(item.tags, ['编码/安全', 'app'])
})

test('没写的字段不占位', () => {
  const item = toListItem({ ...baseSummary, group: 'N', status: 'N' })
  assert.equal(item.group, 'N')
  assert.equal('priority' in item, false)
  assert.equal('due' in item, false)
  assert.equal('dueReason' in item, false)
  assert.equal('nextReview' in item, false)
  assert.equal('reporter' in item, false)
})

test('宿主没给 group 时回落到 status', () => {
  const item = toListItem({ ...baseSummary, status: 'W' })
  assert.equal(item.group, 'W')
})

test('详情映射带上正文，路径和版本不变', () => {
  const detail: LemonMemoryEntryDetail = {
    ...summary,
    meta: { id: 'OL-0007', summary: '一句话摘要' },
    sections: { 决定事项: '产品确认域名版 12-28 全量。' },
    body: '# 3003 端口全量日期确认\n\n## 决定事项\n\n产品确认域名版 12-28 全量。\n',
  }
  const loaded = toLoaded(detail)
  assert.equal(loaded.body, detail.body)
  assert.equal(loaded.path, summary.path)
  assert.equal(loaded.version, 'v1')
  assert.equal(loaded.group, 'A')
})

test('列表项就能打分：不用等详情', () => {
  // 2026-12-04：due 明天（40 - 4 = 36），复核日今天（20）取较高项，高优先级 +20，A 组底分 8。
  assert.equal(scoreLoop(toListItem(summary), '2026-12-04'), 64)
})
