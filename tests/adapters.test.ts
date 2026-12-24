import test from 'node:test'
import assert from 'node:assert/strict'

import type {
  LemonMemoryEntryDetail,
  LemonMemoryEntrySummary,
} from '../src/shared/memory.ts'
import {
  experienceItem,
  knowledgeItem,
  userItem,
  withExperienceDetail,
  withKnowledgeDetail,
  withUserDetail,
} from '../src/client/panel/memory/model/adapters.ts'
import { modulesZh } from '../src/client/panel/i18n/modules.ts'

const t = (key: string): string => modulesZh[key] ?? key

const knowledgeSummary: LemonMemoryEntrySummary = {
  module: 'knowledge',
  id: 'K1',
  title: '东财接口单次最多返回100条',
  status: 'items',
  preview: 'page_size 最大只生效 100',
  tags: ['编码/API请求', '东财'],
  sources: ['records/202611/2026-11-12.md'],
  path: '/tmp/memory/knowledge/Items/K1-东财接口单次最多返回100条.md',
  version: 'abc',
  createTime: '2026-11-12',
  updateTime: '2026-12-02',
  pinned: true,
  pinnedReason: '每次采集先看',
  views: 3,
}

const knowledgeDetail: LemonMemoryEntryDetail = {
  ...knowledgeSummary,
  meta: {
    title: knowledgeSummary.title,
    expired_at: '2026-12-20',
    expired_reason: '接口下线',
  },
  sections: {
    概览: '东财接口 page_size 最大生效 100，按 100 翻页。',
    依据来源: '- 2026-11-12 实测。',
    机制和事实: 'page_size 最大只生效 100。',
    使用记录: '- 采集公告，跑通。+1（来源为 records/202611/2026-11-13.md）',
    局限性: '只验证了公告列表。',
    适用条件: 'AKShare 1.12 及以上。',
    修改记录: '- 2026-11-12 建 K1。',
  },
  body: '# ignored',
}

test('知识 summary 映射成列表项：状态、置顶和阅读数', () => {
  const item = knowledgeItem(knowledgeSummary, t)

  assert.equal(item.id, 'K1')
  assert.equal(item.filter, 'items')
  assert.equal(item.statusLabelKey, 'modules.status.active')
  assert.ok(item.flags?.includes('pinned'))
  assert.equal(item.flags?.includes('attention'), false)
  assert.equal(item.pinnedReason, '每次采集先看')
  assert.equal(item.filePath, knowledgeSummary.path)
  assert.equal(item.editable, true)
  assert.equal(item.deletable, true)
  assert.deepEqual(item.rowMeta, ['阅读 3'])
  assert.equal(item.metrics[0]?.labelKey, 'modules.metric.views')
  assert.equal(item.metrics[0]?.value, '3')
  assert.equal(item.metrics[0]?.tone, 'info')
  assert.equal(item.metrics[1]?.value, '12-02')
  assert.equal(item.sections.length, 0)
})

test('知识详情按规则顺序补小节，展示最新阅读数并隐藏旧使用记录', () => {
  const item = withKnowledgeDetail(knowledgeItem(knowledgeSummary, t), knowledgeDetail, t)

  assert.deepEqual(
    item.sections.map((section) => section.name),
    ['概览', '机制和事实', '适用条件', '局限性', '依据来源', '修改记录'],
  )
  assert.equal(item.sections.some((section) => section.name === '使用记录'), false)
  assert.equal(item.sections.some((section) => section.text.includes('+1')), false)
  assert.equal(item.sections[0]?.role, 'lead')
  assert.equal(item.sections.at(-1)?.collapsed, true)
  assert.equal(item.banner, undefined)
  assert.deepEqual(item.rowMeta, ['阅读 3'])
  assert.equal(item.metrics[0]?.value, '3')
})

test('知识废弃后用 expired_at / reason 做灰色提示', () => {
  const expired: LemonMemoryEntrySummary = {
    ...knowledgeSummary,
    status: 'expired',
    views: 7,
  }
  const item = withKnowledgeDetail(
    knowledgeItem(expired, t),
    { ...knowledgeDetail, status: 'expired', views: 7 },
    t,
  )

  assert.equal(item.statusLabelKey, 'modules.status.expired')
  assert.equal(item.filter, 'expired')
  assert.deepEqual(item.rowMeta, ['阅读 7'])
  assert.equal(item.banner?.tone, 'muted')
  assert.match(item.banner?.text ?? '', /2026-12-20/)
})

const experienceSummary: LemonMemoryEntrySummary = {
  module: 'experience',
  id: 'E4',
  title: '日期比较用UTC日号',
  status: 'active',
  preview: '按 UTC 日号相减',
  tags: ['编码/调试', '日期'],
  sources: ['records/202612/2026-12-02.md'],
  path: '/tmp/memory/experience/Active/E4-日期比较用UTC日号.md',
  version: 'def',
  createTime: '2026-12-02',
  updateTime: '2026-12-03',
  pinned: false,
  views: 5,
  lastVerified: '2026-12-03',
}

const experienceDetail: LemonMemoryEntryDetail = {
  ...experienceSummary,
  meta: { last_verified: '2026-12-03' },
  sections: {
    概览: '只比日期时，把日期换成 UTC 日号再相减。',
    限制: '需要具体时刻的场景不适用。',
    变更记录: '- 2026-12-02 建为 E4（Active）。',
    经验: '只比日期时，把 YYYY-MM-DD 换成 UTC 日号再相减。',
    适用范围: '只有日期没有时刻的比较。',
  },
  body: '# ignored',
}

test('经验 summary 映射成 Active，展示阅读数且没有进度', () => {
  const item = experienceItem(experienceSummary, t)

  assert.equal(item.filter, 'active')
  assert.equal(item.statusLabelKey, 'modules.status.active')
  assert.equal('progress' in item, false)
  assert.deepEqual(item.rowMeta, ['阅读 5'])
  assert.equal(item.editable, true)
  assert.equal(item.deletable, true)
  assert.equal(item.metrics[0]?.labelKey, 'modules.metric.views')
  assert.equal(item.metrics[0]?.value, '5')
  assert.equal(item.metrics[1]?.value, '12-03')
})

test('经验详情按规则顺序补小节，不再有使用记录', () => {
  const item = withExperienceDetail(experienceItem(experienceSummary, t), experienceDetail, t)

  assert.deepEqual(
    item.sections.map((section) => section.name),
    ['概览', '经验', '适用范围', '限制', '变更记录'],
  )
  assert.equal(item.sections[0]?.role, 'lead')
  assert.equal(item.sections.at(-1)?.collapsed, true)
  assert.equal(item.banner, undefined)
})

test('经验过期后带原因和替代编号', () => {
  const expired: LemonMemoryEntrySummary = { ...experienceSummary, status: 'expired' }
  const item = withExperienceDetail(
    experienceItem(expired, t),
    {
      ...experienceDetail,
      status: 'expired',
      meta: { expired_at: '2026-12-01', expired_reason: '被更完整的经验替换', superseded_by: 'E9' },
    },
    t,
  )

  assert.equal(item.banner?.tone, 'muted')
  assert.match(item.banner?.text ?? '', /2026-12-01/)
  assert.match(item.banner?.text ?? '', /E9/)
})

const userSummary: LemonMemoryEntrySummary = {
  module: 'userCognition',
  id: 'U2',
  title: '动手前先对齐方案',
  status: 'confirmed',
  preview: '先对齐方案再动手。',
  tags: ['协作', '同意'],
  sources: [],
  path: '/tmp/memory/user/Preferences/U2-动手前先对齐方案.md',
  version: 'u2',
  createTime: '2026-11-20',
  updateTime: '2026-12-04',
  pinned: false,
  userStatus: 'confirmed',
  kind: 'rule',
  dimension: 'preferences',
  sourceDays: 1,
  lastVerified: '2026-12-04',
  sourceCount: 1,
}

const userDetail: LemonMemoryEntryDetail = {
  ...userSummary,
  meta: { expired_at: '2026-11-20', expired_reason: '他否认这是稳定模式' },
  sections: {
    规则: '先对齐方案再动手。',
    来源: '- 2026-11-20 records/202611/2026-11-20.md：他明确要求。',
    例外: '无。',
    变更记录: '- 2026-11-20 建为 rule（Confirmed）。',
  },
  body: '# ignored',
}

test('用户认知 summary 映射成维度筛选、规则标记和来源计数', () => {
  const item = userItem(userSummary, t)

  assert.equal(item.id, 'U2')
  assert.equal(item.filter, 'preferences')
  assert.equal(item.statusLabelKey, 'modules.status.confirmed')
  assert.ok(item.flags?.includes('rule'))
  assert.deepEqual(item.rowMeta, ['规则', '1 条 · 1 天'])
  assert.equal(item.userKind, 'rule')
  assert.equal(item.dimension, 'preferences')
  assert.equal(item.editable, true)
  assert.equal(item.deletable, true)
  assert.equal(item.sections.length, 0)
})

test('用户认知详情按 kind 顺序补小节，规则带硬指令提示', () => {
  const item = withUserDetail(userItem(userSummary, t), userDetail, t)

  assert.deepEqual(item.sections.map((section) => section.name), ['规则', '来源', '例外', '变更记录'])
  assert.equal(item.sections[0]?.role, 'lead')
  assert.equal(item.sections.at(-1)?.collapsed, true)
  assert.equal(item.banner?.titleKey, 'user.banner.rule')
})

test('用户认知待确认和过期状态分别给出提示', () => {
  const observed = withUserDetail(
    userItem({
      ...userSummary,
      status: 'observed',
      userStatus: 'observed',
      kind: 'pattern',
      dimension: 'behavior',
      sourceCount: 3,
      sourceDays: 3,
    } as LemonMemoryEntrySummary, t),
    {
      ...userDetail,
      status: 'observed',
      userStatus: 'observed',
      kind: 'pattern',
      dimension: 'behavior',
      sourceDays: 3,
      sections: {
        说明: '没 deadline 就往后拖。',
        来源: '- 2026-12-01 records/202612/2026-12-01.md：拖了两周。',
        反证: '连续两次没 deadline 也按时完成。',
        验证记录: '- 2026-12-03 来源覆盖 3 天，升 Observed。',
        变更记录: '- 2026-12-01 建为 Hypothesis。',
      },
    },
    t,
  )
  assert.equal(observed.filter, 'observed')
  assert.equal(observed.banner?.tone, 'warning')
  assert.match(observed.banner?.text ?? '', /3 天/)
  assert.deepEqual(observed.sections.map((section) => section.name), ['说明', '来源', '反证', '验证记录', '变更记录'])

  const expired = withUserDetail(
    userItem({ ...userSummary, status: 'expired', userStatus: 'expired' }, t),
    { ...userDetail, status: 'expired', userStatus: 'expired' },
    t,
  )
  assert.equal(expired.filter, 'expired')
  assert.equal(expired.banner?.tone, 'muted')
  assert.match(expired.banner?.text ?? '', /他否认这是稳定模式/)
  assert.equal(expired.editable, false)
})
