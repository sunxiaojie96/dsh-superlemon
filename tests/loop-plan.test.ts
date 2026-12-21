import test from 'node:test'
import assert from 'node:assert/strict'

import { modulesZh } from '../src/client/panel/i18n/modules.ts'
import { openLoopsZh } from '../src/client/panel/i18n/open-loops.ts'
import {
  buildPatch,
  draftOf,
  editableSections,
  parseTags,
  validateDraft,
} from '../src/client/panel/open-loops/model/loop-plan.ts'
import { OPEN_LOOP_SPECS } from '../src/shared/open-loops.ts'
import type { LoadedLoop } from '../src/client/panel/open-loops/model/types.ts'

const t = (key: string): string => openLoopsZh[key] ?? modulesZh[key] ?? key

const item: LoadedLoop = {
  id: 'OL-0007',
  title: '3003 端口全量日期确认',
  group: 'A',
  preview: '产品确认域名版 12-28 全量。',
  summary: '关端口窗口定在 12-31 前。',
  priority: '高',
  due: '2026-12-05',
  dueReason: '关端口窗口定在 12-31 前',
  nextReview: '2026-12-04',
  createTime: '2026-11-28',
  updateTime: '2026-12-01',
  tags: ['编码/安全', 'app'],
  body: [
    '# 3003 端口全量日期确认',
    '',
    '## 决定事项',
    '',
    '产品确认域名版 12-28 全量。',
    '',
    '## 背景信息',
    '',
    '域名版先全量。',
    '',
    '## 可选方案',
    '',
    '- 12-28 全量（建议）',
    '',
    '## 解决思路',
    '',
    '先留三天灰度。',
    '',
    '## 完成条件',
    '',
    '全量完成。',
    '',
    '## 失效条件',
    '',
    '端口无法关闭。',
    '',
    '## 变动记录',
    '',
    '- 2026-11-28 建单。',
    '',
  ].join('\n'),
  path: '/tmp/memory/open-loops/A-等待决策/OL-0007-3003端口全量日期确认.md',
  version: 'v1',
}

test('草稿从详情里取字段和正文小节，日志节不进来', () => {
  const draft = draftOf(item)
  assert.equal(draft.title, item.title)
  assert.equal(draft.summary, item.summary)
  assert.equal(draft.priority, '高')
  assert.equal(draft.due, '2026-12-05')
  assert.equal(draft.nextReview, '2026-12-04')
  assert.deepEqual(Object.keys(draft.sections).sort(), [
    '决定事项',
    '可选方案',
    '完成条件',
    '失效条件',
    '背景信息',
    '解决思路',
  ].sort())
  assert.equal(draft.sections['决定事项'], '产品确认域名版 12-28 全量。')
})

test('什么都没改就不发请求', () => {
  assert.equal(buildPatch(item, draftOf(item)), null)
})

test('只改标题和标签时只带这两个字段和修改说明', () => {
  const draft = { ...draftOf(item), title: '3003 端口全量日期改期', tags: ['编码/安全', 'app', 'port'], note: '改期' }
  assert.deepEqual(buildPatch(item, draft), {
    id: 'OL-0007',
    version: 'v1',
    title: '3003 端口全量日期改期',
    tags: ['编码/安全', 'app', 'port'],
    changeNote: '改期',
  })
})

test('清空最晚解决日时 due 和 dueReason 一起给 null', () => {
  const draft = { ...draftOf(item), due: '', dueReason: '', note: '不设期限' }
  const patch = buildPatch(item, draft)
  assert.equal(patch?.due, null)
  assert.equal(patch?.dueReason, null)
  assert.equal(patch?.nextReview, undefined)
})

test('清空下次复核日给 null', () => {
  const draft = { ...draftOf(item), nextReview: '', note: '先不复核' }
  assert.equal(buildPatch(item, draft)?.nextReview, null)
})

test('只改一个小节时只带这一节', () => {
  const draft = draftOf(item)
  draft.sections['解决思路'] = '先留三天灰度，再关端口。'
  draft.note = '补灰度'
  assert.deepEqual(buildPatch(item, draft)?.sections, { 解决思路: '先留三天灰度，再关端口。' })
})

test('A 组必须填下次复核日，且不能晚于最晚解决日', () => {
  const missing = { ...draftOf(item), nextReview: '' }
  assert.equal(validateDraft('A', missing, t), t('openLoops.editor.validation.nextReview'))

  const late = { ...draftOf(item), nextReview: '2026-12-06' }
  assert.equal(
    validateDraft('A', late, t),
    t('openLoops.editor.validation.nextReviewAfterDue').replace('{n}', '2026-12-05'),
  )
})

test('期限和原因必须成对出现', () => {
  const onlyDue = { ...draftOf(item), dueReason: '' }
  assert.equal(validateDraft('A', onlyDue, t), t('openLoops.editor.validation.duePair'))
})

test('标签数量和空小节会被拦下', () => {
  assert.equal(
    validateDraft('A', { ...draftOf(item), tags: ['只有一个'] }, t),
    t('openLoops.editor.validation.tags'),
  )
  const empty = draftOf(item)
  empty.sections['完成条件'] = '   '
  assert.equal(
    validateDraft('A', empty, t),
    t('openLoops.editor.validation.section').replace('{n}', '完成条件'),
  )
})

test('小节里不能写 ## 标题', () => {
  const draft = draftOf(item)
  draft.sections['背景信息'] = '## 又来一节\n\n正文'
  assert.equal(
    validateDraft('A', draft, t),
    t('openLoops.editor.validation.sectionHeading').replace('{n}', '背景信息'),
  )
})

test('N 组不写优先级和期限，W 组必须填上报者', () => {
  const { priority: _p, due: _d, dueReason: _dr, ...rest } = item
  const watching: LoadedLoop = {
    ...rest,
    group: 'N',
    body: [
      '# 3003 端口全量日期确认',
      '',
      '## 终极目标',
      '',
      '端口全部关掉。',
      '',
      '## 当前状态',
      '',
      '灰度中。',
      '',
      '## 当前问题',
      '',
      '还没有全量。',
      '',
      '## 下一步计划',
      '',
      '12-28 全量。',
      '',
      '## 修改记录',
      '',
      '- 2026-11-28 建单。',
      '',
    ].join('\n'),
  }
  const draft = draftOf(watching)
  assert.equal(draft.priority, '')
  assert.equal(draft.due, '')
  assert.equal(validateDraft('N', draft, t), null)
  // N 组没有 priority / due 字段，patch 里也不会出现。
  const patch = buildPatch(watching, { ...draft, title: '新标题', note: '改标题' })
  assert.equal(patch?.priority, undefined)
  assert.equal(patch?.due, undefined)

  const worker: LoadedLoop = {
    ...item,
    group: 'W',
    body: [
      '# 3003 端口全量日期确认',
      '',
      '## 卡住的事',
      '',
      '没有权限。',
      '',
      '## 证据',
      '',
      '报错截图。',
      '',
      '## 需求',
      '',
      '给权限。',
      '',
      '## 影响',
      '',
      '发布延期。',
      '',
      '## 变动记录',
      '',
      '- 2026-11-28 建单。',
      '',
    ].join('\n'),
  }
  assert.equal(validateDraft('W', draftOf(worker), t), t('openLoops.editor.validation.reporter'))
  assert.equal(
    validateDraft('W', { ...draftOf(worker), reporter: 'worker-1' }, t),
    null,
  )
})

test('标签解析去重、去空', () => {
  assert.deepEqual(parseTags('dsh, ui ，dsh ,, '), ['dsh', 'ui'])
})

test('可编辑小节 = 规格里的正文节（去掉日志节）', () => {
  assert.deepEqual(editableSections(OPEN_LOOP_SPECS.D), ['缺口信息', '影响范围'])
  assert.equal(editableSections(OPEN_LOOP_SPECS.A).includes('变动记录'), false)
})
