/** 对话尾部「本轮记忆活动」：解析、分组、Turn 汇总与截断。 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { MemoryActivityCard } from '../src/client/conversation/MemoryActivityCard.tsx'
import {
  groupMemoryActivity,
  parseMemoryActivityResult,
  selectMemoryActivityFromEvents,
  tabOfMemoryId,
  type MemoryActivityEventEntryLike,
  type MemoryActivityEventFeed,
  type MemoryActivityEventLike,
  type MemoryActivityRecord,
} from '../src/client/conversation/memory-activity.ts'

function eventEntry(
  type: string,
  seq: number,
  data: MemoryActivityEventLike['data'],
  extra: { readonly surfaceOp?: unknown } = {},
): MemoryActivityEventEntryLike {
  return { type: 'event', event: { type, seq, data, ...extra } }
}

function dispatchEntry(
  seq: number,
  name: string,
  args: Record<string, unknown>,
  text: string,
  isError = false,
): MemoryActivityEventEntryLike {
  return eventEntry('tool/ptc-dispatch', seq, {
    rootCallId: 'call-root',
    parentCallId: 'call-root',
    subCallId: `call-root:ptc:${seq}`,
    name,
    arguments: args,
    isError,
    content: [{ type: 'text', text }],
  })
}

function feedOf(entries: readonly MemoryActivityEventEntryLike[]): MemoryActivityEventFeed {
  const window = { entries }
  return { getSnapshot: () => window, subscribe: () => () => {} }
}

function renderActivityCard(input: {
  turn?: number
  end?: number
  entries: readonly MemoryActivityEventEntryLike[]
  onOpen?: () => void
}): string {
  const feed = feedOf(input.entries)
  const props: Parameters<typeof MemoryActivityCard>[0] = {
    seq: input.end ?? 100,
    t: (key: string) => key,
    getEventFeed: () => feed,
  }
  if (input.turn !== undefined) {
    props.turn = {
      turn: input.turn,
      ...(input.end === undefined ? {} : { end: { seq: input.end } }),
    }
  }
  if (input.onOpen !== undefined) props.onOpen = input.onOpen
  return renderToStaticMarkup(createElement(MemoryActivityCard, props))
}

test('tabOfMemoryId: 编号映射到对应记忆模块', () => {
  assert.equal(tabOfMemoryId('K1'), 'knowledge')
  assert.equal(tabOfMemoryId('E12'), 'experience')
  assert.equal(tabOfMemoryId('U3'), 'user-cognition')
  assert.equal(tabOfMemoryId('OL-0007'), 'open-loops')
  assert.equal(tabOfMemoryId('2026-12-16'), 'facts')
  assert.equal(tabOfMemoryId('memo'), null)
})

test('parseMemoryActivityResult: search 命中行', () => {
  const text = [
    '说明：K=知识，E=经验，U=用户认知，OL=事件流，日期（YYYY-MM-DD）=日记录；需要完整正文时用 lemon_memory_get 传对应的 id。',
    '找到 3 条：',
    '- [K12] 记忆面板布局 — 标签页在顶部（knowledge/items；2026-12-15；version 2）',
    '- [OL-0004] 跟进检索高亮（open_loops/A；2026-12-14；version 1）',
    '- [2026-12-13] 会话跳转记录（records/2026-12-13；2026-12-13）',
  ].join('\n')
  const records = parseMemoryActivityResult('lemon_memory_search', {}, text, 12)
  assert.deepEqual(
    records.map((record) => [record.seq, record.tab, record.id, record.title, record.action, record.key]),
    [
      [12, 'knowledge', 'K12', '记忆面板布局', 'view', 'K12'],
      [12, 'open-loops', 'OL-0004', '跟进检索高亮', 'view', 'OL-0004'],
      [12, 'facts', '2026-12-13', '会话跳转记录', 'view', '2026-12-13'],
    ],
  )
})

test('parseMemoryActivityResult: get 详情首行', () => {
  const text = '[E2] 构建插件\nmodule: experience\nstatus: active\nupdated: 2026-12-15\nversion 3\npath: x\n\n## 概览\n\n正文'
  const records = parseMemoryActivityResult('lemon_memory_get', { id: 'E2' }, text, 20)
  assert.equal(records.length, 1)
  assert.deepEqual(records[0], {
    seq: 20,
    tab: 'experience',
    id: 'E2',
    title: '构建插件',
    action: 'view',
    key: 'E2',
  })
  assert.equal(parseMemoryActivityResult('lemon_memory_get', { id: 'E2' }, '错误：未知条目', 20).length, 0)
})

test('parseMemoryActivityResult: 知识/经验/用户条目的创建、更新、废弃、删除', () => {
  const created = parseMemoryActivityResult(
    'lemon_memory_create',
    { module: 'knowledge', title: '新知识' },
    '已创建 [K7] 新知识（items，version 1）。\npath: knowledge/K7.md',
    5,
  )
  assert.deepEqual(created, [
    { seq: 5, tab: 'knowledge', id: 'K7', title: '新知识', action: 'update', key: 'K7' },
  ])

  const updated = parseMemoryActivityResult(
    'lemon_memory_update',
    { id: 'U2', version: '1', changeNote: 'x' },
    '已更新 [U2] 用户偏好（confirmed，新 version 2）。\npath: user/U2.md',
    6,
  )
  assert.equal(updated[0]?.tab, 'user-cognition')
  assert.equal(updated[0]?.title, '用户偏好')

  const expired = parseMemoryActivityResult(
    'lemon_memory_expire',
    { id: 'E3', version: '2', reason: '过期' },
    '已废弃 [E3] 旧经验（expired，新 version 3）。\npath: experience/E3.md',
    7,
  )
  assert.equal(expired[0]?.tab, 'experience')
  assert.equal(expired[0]?.action, 'update')

  const removed = parseMemoryActivityResult(
    'lemon_memory_remove',
    { id: 'K7', version: '1' },
    '已删除 [K7]。\npath: knowledge/K7.md',
    8,
  )
  assert.deepEqual(removed, [
    { seq: 8, tab: 'knowledge', id: 'K7', title: 'K7', action: 'update', deleted: true },
  ])
  assert.equal(removed[0]?.key, undefined)
})

test('parseMemoryActivityResult: 真实 8 位 sha256 版本号也能识别条目写入和事件流写入', () => {
  const created = parseMemoryActivityResult(
    'lemon_memory_create',
    { module: 'user', kind: 'rule', dimension: 'preferences', title: '可折叠内容的整块区域应可点击展开' },
    '已创建 [U26] 可折叠内容的整块区域应可点击展开（confirmed，version 8bb4f0f4）。\npath: user/Preferences/U26-可折叠内容的整块区域应可点击展开.md',
    4247,
  )
  assert.deepEqual(created, [
    {
      seq: 4247,
      tab: 'user-cognition',
      id: 'U26',
      title: '可折叠内容的整块区域应可点击展开',
      action: 'update',
      key: 'U26',
    },
  ])

  const updated = parseMemoryActivityResult(
    'lemon_memory_update',
    { id: 'K1', version: '8bb4f0f4', changeNote: 'x' },
    '已更新 [K1] 新知识（items，新 version 1a2b3c4d）。\npath: knowledge/K1.md',
    4248,
  )
  assert.equal(updated[0]?.action, 'update')
  assert.equal(updated[0]?.key, 'K1')

  const expired = parseMemoryActivityResult(
    'lemon_memory_expire',
    { id: 'E3', version: '8bb4f0f4' },
    '已废弃 [E3] 旧经验（expired，新 version deadbeef）。\npath: experience/E3.md',
    4249,
  )
  assert.equal(expired[0]?.action, 'update')
  assert.equal(expired[0]?.key, 'E3')

  const loop = parseMemoryActivityResult(
    'lemon_open_loops_create',
    { title: '新待办' },
    '已创建 [OL-0021][C] 新待办（priority 中；due 2026-12-22；version 9f8e7d6c）\npath: x',
    4250,
  )
  assert.equal(loop[0]?.title, '新待办')
  assert.equal(loop[0]?.key, 'OL-0021')
})

test('parseMemoryActivityResult: 日记录写入与重复未写入', () => {
  const changed = parseMemoryActivityResult(
    'lemon_memory_record',
    { title: '下午复盘' },
    '已记录到 2026-12-16 14:02：下午复盘。\npath: records/2026-12-16.md',
    30,
  )
  assert.deepEqual(changed, [
    {
      seq: 30,
      tab: 'facts',
      id: '2026-12-16',
      title: '下午复盘',
      action: 'update',
      key: '2026-12-16',
    },
  ])

  const same = parseMemoryActivityResult(
    'lemon_memory_record',
    { title: '下午复盘' },
    '这条内容已存在，未重复记录：2026-12-16 14:02 下午复盘。',
    31,
  )
  assert.equal(same[0]?.unchanged, true)
  assert.equal(same[0]?.key, '2026-12-16')
})

test('parseMemoryActivityResult: 事件流 focus / 创建 / 复核 / 转组 / 删除 / 关闭', () => {
  const focus = parseMemoryActivityResult(
    'lemon_open_loops_focus',
    {},
    [
      '最该看（2 条，阈值 25）：',
      '- [OL-0001][A] 等用户确认布局（score 40；priority 高；due 2026-12-20）',
      '  摘要预览',
      '  加分：到期 +20',
      '',
      '长期关注（N，1 条）：',
      '- [OL-0009] 长期观察（next_review 2026-12-30）',
      '',
      '已搁置（S，1 条）：',
      '- [OL-0010] 搁置事项',
    ].join('\n'),
    40,
  )
  assert.deepEqual(
    focus.map((record) => [record.id, record.title, record.action, record.key]),
    [
      ['OL-0001', '等用户确认布局', 'view', 'OL-0001'],
      ['OL-0009', '长期观察', 'view', 'OL-0009'],
      ['OL-0010', '搁置事项', 'view', 'OL-0010'],
    ],
  )

  const created = parseMemoryActivityResult(
    'lemon_open_loops_create',
    { title: '新待办' },
    '已创建 [OL-0011][C] 新待办（priority 中；due 2026-12-22；version 1）\npath: x',
    41,
  )
  assert.equal(created[0]?.action, 'update')
  assert.equal(created[0]?.title, '新待办')

  const reviewed = parseMemoryActivityResult(
    'lemon_open_loops_review',
    { id: 'OL-0011' },
    '已记录复核 [OL-0011][C] 新待办（priority 中；due 2026-12-22；version 2）\npath: x',
    42,
  )
  assert.equal(reviewed[0]?.action, 'update')
  assert.equal(reviewed[0]?.title, '新待办')

  const moved = parseMemoryActivityResult(
    'lemon_open_loops_move',
    { id: 'OL-0011', targetGroup: 'B' },
    '已转组 [OL-0011][B] 新待办（priority 中；version 3）\npath: x（从 C 到 B）',
    43,
  )
  assert.equal(moved[0]?.id, 'OL-0011')
  assert.equal(moved[0]?.action, 'update')

  const removed = parseMemoryActivityResult(
    'lemon_open_loops_remove',
    { id: 'OL-0011' },
    '已删除 [OL-0011][B] 新待办；没有写记录。',
    44,
  )
  assert.equal(removed[0]?.deleted, true)
  assert.equal(removed[0]?.title, '新待办')

  const closed = parseMemoryActivityResult(
    'lemon_open_loops_close',
    { id: 'OL-0011', conclusion: '已经完成' },
    '已关闭 [OL-0011][B] 新待办；记录写至 2026-12-16 14:10，未决条目已删除。',
    45,
  )
  assert.equal(closed.length, 2)
  assert.deepEqual(closed[0], {
    seq: 45,
    tab: 'open-loops',
    id: 'OL-0011',
    title: '新待办',
    action: 'update',
    deleted: true,
  })
  assert.deepEqual(closed[1], {
    seq: 45,
    tab: 'facts',
    id: '2026-12-16',
    title: '关闭 OL-0011：新待办',
    action: 'update',
    key: '2026-12-16',
  })
})

test('parseMemoryActivityResult: 未知工具与失败结果返回空', () => {
  assert.deepEqual(parseMemoryActivityResult('read_file', {}, '内容', 1), [])
  assert.deepEqual(parseMemoryActivityResult('lemon_memory_search', {}, '没有找到匹配的记忆。', 1), [])
})

test('groupMemoryActivity: 合并查看/更新，保留删除状态且移除跳转目标', () => {
  const records: MemoryActivityRecord[] = [
    { seq: 1, tab: 'knowledge', id: 'K1', title: '布局', action: 'view', key: 'K1' },
    { seq: 2, tab: 'knowledge', id: 'K1', title: '布局', action: 'update', key: 'K1' },
    { seq: 3, tab: 'knowledge', id: 'K2', title: 'K2', action: 'update', deleted: true },
    { seq: 4, tab: 'facts', id: '2026-12-16', title: '记录', action: 'update', key: '2026-12-16' },
    { seq: 5, tab: 'facts', id: '2026-12-16', title: '记录', action: 'update', key: '2026-12-16', unchanged: true },
  ]
  const groups = groupMemoryActivity(records)
  assert.deepEqual(groups.map((group) => group.tab), ['knowledge', 'facts'])
  assert.deepEqual(groups[0]?.items, [
    { id: 'K1', title: '布局', key: 'K1', viewed: true, updated: true, unchanged: false, deleted: false },
    { id: 'K2', title: 'K2', viewed: false, updated: false, unchanged: false, deleted: true },
  ])
  assert.deepEqual(groups[1]?.items, [
    {
      id: '2026-12-16',
      title: '记录',
      key: '2026-12-16',
      viewed: false,
      updated: true,
      unchanged: false,
      deleted: false,
    },
  ])
})

test('selectMemoryActivityFromEvents: 普通 tool/call 与 tool/result 配对，忽略非 append 与失败并截断', () => {
  const entries: MemoryActivityEventEntryLike[] = [
    eventEntry('turn/start', 1, { turn: 3 }),
    eventEntry('tool/call', 2, {
      turn: 3,
      callId: 'call-1',
      name: 'lemon_memory_search',
      arguments: '{"query":"布局"}',
    }),
    eventEntry(
      'tool/result',
      3,
      {
        turn: 3,
        message: {
          source: { callId: 'call-1' },
          content: [{ type: 'text', text: '- [K1] 布局（knowledge/items；2026-12-16；version 1）' }],
        },
      },
      { surfaceOp: 'replace' },
    ),
    eventEntry(
      'tool/result',
      4,
      {
        turn: 3,
        message: {
          source: { callId: 'call-1' },
          content: [{ type: 'text', text: '- [K1] 布局（knowledge/items；2026-12-16；version 1）' }],
        },
      },
      { surfaceOp: 'append' },
    ),
    eventEntry(
      'tool/result',
      5,
      {
        turn: 3,
        message: {
          isError: true,
          source: { callId: 'call-1' },
          content: [{ type: 'text', text: '- [K2] 不应出现（knowledge/items；version 1）' }],
        },
      },
      { surfaceOp: 'append' },
    ),
    eventEntry('tool/call', 6, {
      turn: 3,
      callId: 'call-2',
      name: 'lemon_memory_search',
      arguments: '{"query":"两份"}',
    }),
    eventEntry(
      'tool/result',
      7,
      {
        turn: 3,
        message: {
          source: { callId: 'call-2' },
          content: [
            {
              type: 'text',
              text: [
                '- [K2] 两份（knowledge/items；2026-12-16；version 1）',
                '- [K3] 三条（knowledge/items；2026-12-16；version 1）',
              ].join('\n'),
            },
          ],
        },
      },
      { surfaceOp: 'append' },
    ),
  ]
  assert.deepEqual(
    selectMemoryActivityFromEvents(entries, 3, 7).map((item) => item.id),
    ['K1', 'K2', 'K3'],
  )
  assert.deepEqual(
    selectMemoryActivityFromEvents(entries, 3, 4).map((item) => item.id),
    ['K1'],
  )
  assert.deepEqual(selectMemoryActivityFromEvents(entries, 2, 7), [])
  assert.deepEqual(selectMemoryActivityFromEvents(entries, 3), [])
  assert.deepEqual(selectMemoryActivityFromEvents(undefined, 3, 7), [])
})

test('selectMemoryActivityFromEvents: PTC 派发按当前 Turn 归属，支持对象参数与 rootCallId 兜底', () => {
  const entries: MemoryActivityEventEntryLike[] = [
    eventEntry('turn/start', 1, { turn: 4 }),
    eventEntry('tool/call', 2, {
      turn: 4,
      callId: 'call-root',
      name: 'run_code',
      arguments: '{"code":"..."}',
    }),
    eventEntry('tool/ptc-dispatch-start', 3, {
      rootCallId: 'call-root',
      parentCallId: 'call-root',
      subCallId: 'call-root:ptc:1',
      name: 'lemon_memory_search',
      arguments: { query: '布局' },
    }),
    dispatchEntry(
      4,
      'lemon_memory_search',
      { query: '布局' },
      '- [K12] 布局（knowledge/items；2026-12-15；version 2）',
    ),
    dispatchEntry(
      5,
      'lemon_memory_update',
      { id: 'K12', version: '2', changeNote: '补充' },
      '已更新 [K12] 布局（active，新 version 3）。\npath: knowledge/K12.md',
    ),
    dispatchEntry(
      6,
      'lemon_memory_get',
      { id: 'K1' },
      '[K1] 不应出现\nmodule: knowledge',
      true,
    ),
    // 参数是对象而不是 JSON 字符串：格式化输出变了也能靠参数兜底。
    dispatchEntry(
      7,
      'lemon_memory_update',
      { id: 'E2', title: '构建插件' },
      '已更新（格式变化，无标准首行）',
    ),
    eventEntry('tool/ptc-dispatch', 8, {
      rootCallId: 'call-root',
      name: 'read_file',
      arguments: {},
      isError: false,
      content: [],
    }),
    eventEntry(
      'tool/result',
      9,
      {
        turn: 4,
        message: { source: { callId: 'call-root' }, content: [{ type: 'text', text: 'ok' }] },
      },
      { surfaceOp: 'append' },
    ),
    eventEntry('turn/end', 10, { turn: 4 }),
    eventEntry('turn/start', 11, { turn: 5 }),
    dispatchEntry(
      12,
      'lemon_memory_search',
      { query: '下一轮' },
      '- [E1] 下一轮（experience/E1；2026-12-15；version 1）',
    ),
  ]
  const full = selectMemoryActivityFromEvents(entries, 4, 10)
  assert.deepEqual(
    full.map((item) => `${item.action}:${item.id}`),
    ['view:K12', 'update:K12', 'update:E2'],
  )
  assert.equal(full[2]?.title, '构建插件')
  assert.deepEqual(
    selectMemoryActivityFromEvents(entries, 4, 4).map((item) => item.id),
    ['K12'],
  )
  assert.deepEqual(
    selectMemoryActivityFromEvents(entries, 5, 12).map((item) => item.id),
    ['E1'],
  )

  // 窗口缺少 turn/start 时，用 root 顶层调用/结果事件上的显式 turn 兜底。
  const partial: MemoryActivityEventEntryLike[] = [
    dispatchEntry(
      21,
      'lemon_memory_search',
      { query: '片段' },
      '- [K3] 片段（knowledge/items；2026-12-16；version 1）',
    ),
    eventEntry(
      'tool/result',
      22,
      {
        turn: 7,
        message: { source: { callId: 'call-root' }, content: [{ type: 'text', text: 'ok' }] },
      },
      { surfaceOp: 'append' },
    ),
  ]
  assert.deepEqual(
    selectMemoryActivityFromEvents(partial, 7, 22).map((item) => item.id),
    ['K3'],
  )
})

test('MemoryActivityCard: 渲染模块分组、计数与可跳转条目', () => {
  const entries: MemoryActivityEventEntryLike[] = [
    eventEntry('turn/start', 1, { turn: 1 }),
    dispatchEntry(
      2,
      'lemon_memory_search',
      {},
      [
        '- [K12] 记忆面板布局（knowledge/items；2026-12-15；version 2）',
        '- [OL-0004] 跟进检索高亮（open_loops/A；2026-12-14；version 1）',
      ].join('\n'),
    ),
  ]
  const html = renderActivityCard({ turn: 1, end: 2, entries, onOpen: () => {} })
  assert.match(html, /data-lemon-memory-activity/)
  assert.match(html, /memoryActivity\.title/)
  assert.match(html, /tabs\.knowledge/)
  assert.match(html, /tabs\.openLoops/)
  assert.match(html, /K12/)
  assert.match(html, /OL-0004/)
  assert.match(html, /memoryActivity\.viewCount/)
  assert.equal((html.match(/class="dma-item"/g) ?? []).length, 2)
  assert.match(html, /aria-expanded="true"/)
  // 整个头栏就是折叠按钮，便于点击整块展开。
  assert.match(html, /<button[^>]*class="dma-head"[^>]*aria-expanded="true"/)
  // 条目用查看图标表示动作，不再是文字标签或类型图标。
  assert.match(html, /class="dma-action is-view"/)
  assert.match(html, /lucide-eye/)
  assert.doesNotMatch(html, /dma-type-icon/)
  assert.ok(html.indexOf('dma-action') < html.indexOf('K12'))
})

test('MemoryActivityCard: 日记录把日期和标题合并为一段文本', () => {
  const entries: MemoryActivityEventEntryLike[] = [
    eventEntry('turn/start', 1, { turn: 1 }),
    dispatchEntry(
      2,
      'lemon_memory_search',
      {},
      '- [2026-12-11] 今日复盘（records/2026-12；updated；version 1）',
    ),
  ]
  const html = renderActivityCard({ turn: 1, end: 2, entries })
  assert.match(html, /<span class="dma-item-text"[^>]*>2026-12-11 今日复盘<\/span>/)
})

test('MemoryActivityCard: 用查看和编辑图标表示动作，不显示文字标签', () => {
  const entries: MemoryActivityEventEntryLike[] = [
    eventEntry('turn/start', 1, { turn: 1 }),
    dispatchEntry(
      2,
      'lemon_memory_get',
      { id: 'E2' },
      '[E2] 构建插件\nmodule: experience\nstatus: active\nupdated: 2026-12-15\nversion 3\npath: x\n\n正文',
    ),
    dispatchEntry(
      3,
      'lemon_memory_update',
      { id: 'E2', version: '3', changeNote: '补充细节' },
      '已更新 [E2] 构建插件（active，新 version 4）。\npath: experience/E2.md',
    ),
  ]
  const html = renderActivityCard({ turn: 1, end: 3, entries, onOpen: () => {} })
  assert.match(html, /class="dma-action is-view"/)
  assert.match(html, /class="dma-action is-update"/)
  assert.match(html, /lucide-eye/)
  assert.match(html, /lucide-pencil/)
  // 不渲染可见的查看/编辑文字标签，只在 title/aria-label 中保留提示。
  assert.doesNotMatch(html, />memoryActivity\.(view|update)</)
  assert.match(html, /title="memoryActivity\.viewCount"/)
  assert.match(html, /title="memoryActivity\.updateCount"/)
  // 头部计数按「图标 + 行为 + 数量」展示，充当图例。
  assert.match(html, />memoryActivity\.viewCount</)
  assert.match(html, />memoryActivity\.updateCount</)
})

test('MemoryActivityCard: 空活动不渲染，纯删除项不可跳转', () => {
  const empty = renderActivityCard({ turn: 1, end: 1, entries: [] })
  assert.equal(empty, '')
  assert.equal(renderToStaticMarkup(createElement(MemoryActivityCard, { t: (key: string) => key })), '')

  const entries: MemoryActivityEventEntryLike[] = [
    eventEntry('turn/start', 1, { turn: 1 }),
    dispatchEntry(2, 'lemon_memory_remove', { id: 'K7', version: '1' }, '已删除 [K7]。\npath: knowledge/K7.md'),
  ]
  const html = renderActivityCard({ turn: 1, end: 2, entries, onOpen: () => {} })
  assert.match(html, /dma-item is-static/)
  assert.match(html, /memoryActivity\.deleted/)
  assert.doesNotMatch(html, /class="dma-item"/)
})
