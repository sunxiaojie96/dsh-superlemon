import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { exists } from '../src/host/file-base/core.ts'
import { OPEN_LOOP_TOOLS } from '../src/host/agent/open-loops-tools.ts'
import type { DshToolDefinition, DshToolRunContext } from '../src/host/agent/contracts.ts'
import { OpenLoopsStore } from '../src/host/memory/open-loops.ts'
import { todayIso } from '../src/shared/open-loops-scoring.ts'

async function tempProject(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-superlemon-loops-'))
  await mkdir(join(root, '.lemon', 'memory'), { recursive: true })
  return root
}

function tool(name: string): DshToolDefinition {
  const found = OPEN_LOOP_TOOLS.find((item) => item.name === name)
  assert.ok(found, `缺少工具 ${name}`)
  return found
}

function context(project: string): DshToolRunContext {
  return {
    agent: { session: { header: { cwd: project } } },
    signal: new AbortController().signal,
  }
}

async function run(toolName: string, args: unknown, exec: DshToolRunContext): Promise<string> {
  return String(await tool(toolName).execute(args, exec))
}

function addDays(date: string, delta: number): string {
  const value = new Date(`${date}T00:00:00Z`)
  value.setUTCDate(value.getUTCDate() + delta)
  return value.toISOString().slice(0, 10)
}

const cSections = [
  { name: '任务', text: '补 open-loops 工具测试。' },
  { name: '背景', text: '工具化。' },
  { name: '下一步', text: '写用例。' },
  { name: '完成条件', text: '测试通过。' },
  { name: '卡点', text: '无。' },
]

const aSections = [
  { name: '决定事项', text: '要不要继续推进。' },
  { name: '背景信息', text: '测试转组。' },
  { name: '可选方案', text: '继续 / 放弃。' },
  { name: '解决思路', text: '等用户拍板。' },
  { name: '完成条件', text: '用户给出决定。' },
  { name: '失效条件', text: '事情已不需要。' },
]

test('open-loops 工具能创建、聚焦、更新、复核和转组', async () => {
  const project = await tempProject()
  const exec = context(project)
  const today = todayIso()
  const due = addDays(today, 5)
  try {
    const created = await run(
      'lemon_open_loops_create',
      {
        group: 'C',
        title: '补工具测试',
        summary: '补 open-loops 工具测试。',
        tags: ['测试', 'open-loops'],
        priority: '高',
        due,
        dueReason: '测试截止。',
        nextReview: today,
        sections: cSections,
      },
      exec,
    )
    assert.match(created, /\[OL-0001\]\[C\]/)

    const focused = await run(
      'lemon_open_loops_focus',
      { groups: ['C'], includeN: false },
      exec,
    )
    assert.match(focused, /\[OL-0001\]\[C\]/)
    assert.match(focused, /score [1-9]/)

    const store = new OpenLoopsStore(project + '/.lemon/memory')
    const before = await store.get('OL-0001')
    const updated = await run(
      'lemon_open_loops_update',
      {
        id: 'OL-0001',
        version: before.version,
        summary: '更新后的摘要。',
        changeNote: '测试更新',
      },
      exec,
    )
    assert.match(updated, /已更新/)
    const afterUpdate = await store.get('OL-0001')
    assert.equal(afterUpdate.summary, '更新后的摘要。')

    await assert.rejects(
      run(
        'lemon_open_loops_update',
        {
          id: 'OL-0001',
          version: '00000000',
          summary: '冲突。',
          changeNote: '冲突',
        },
        exec,
      ),
      /版本|version|冲突/i,
    )

    const reviewNext = addDays(today, 1)
    await run(
      'lemon_open_loops_review',
      {
        id: 'OL-0001',
        version: afterUpdate.version,
        note: '复核一次，还没进展。',
        nextReview: reviewNext,
      },
      exec,
    )
    const afterReview = await store.get('OL-0001')
    assert.equal(afterReview.nextReview, reviewNext)
    assert.match(afterReview.sections['变动记录'] ?? '', /复核一次/)
    assert.equal(afterReview.version === afterUpdate.version, false)

    const moved = await run(
      'lemon_open_loops_move',
      {
        id: 'OL-0001',
        version: afterReview.version,
        targetGroup: 'A',
        title: '补工具测试',
        summary: '转组到 A。',
        tags: ['测试', 'open-loops'],
        priority: '高',
        due,
        dueReason: '测试截止。',
        nextReview: reviewNext,
        sections: aSections,
      },
      exec,
    )
    assert.match(moved, /\[A\]/)
    assert.equal(await exists(afterReview.path), false)
    const afterMove = await store.get('OL-0001')
    assert.equal(afterMove.group, 'A')
  } finally {
    await rm(project, { recursive: true, force: true })
  }
})

test('open-loops 工具能 remove 和 close，close 会先写日记录', async () => {
  const project = await tempProject()
  const exec = context(project)
  const today = todayIso()
  const due = addDays(today, 5)
  try {
    await run(
      'lemon_open_loops_create',
      {
        group: 'C',
        title: '要删除的条目',
        summary: '只删不写记录。',
        tags: ['测试', 'open-loops'],
        priority: '中',
        due,
        dueReason: '测试截止。',
        nextReview: today,
        sections: cSections,
      },
      exec,
    )
    const store = new OpenLoopsStore(project + '/.lemon/memory')
    const beforeRemove = await store.get('OL-0001')
    const removed = await run(
      'lemon_open_loops_remove',
      { id: 'OL-0001', version: beforeRemove.version },
      exec,
    )
    assert.match(removed, /没有写记录/)
    assert.equal(await exists(beforeRemove.path), false)

    const created = await run(
      'lemon_open_loops_create',
      {
        group: 'C',
        title: '要关闭的条目',
        summary: '关闭时写记录。',
        tags: ['测试', 'open-loops'],
        priority: '低',
        due,
        dueReason: '测试截止。',
        nextReview: today,
        sections: cSections,
      },
      exec,
    )
    const id = /\[(OL-\d{4})\]/.exec(created)?.[1]
    assert.ok(id)
    const beforeClose = await store.get(id)
    const closed = await run(
      'lemon_open_loops_close',
      {
        id,
        version: beforeClose.version,
        conclusion: '这件事已经结束，结论是测试通过。',
      },
      exec,
    )
    assert.match(closed, /已关闭/)
    assert.equal(await exists(beforeClose.path), false)

    const recordPath = join(
      project,
      '.lemon',
      'memory',
      'records',
      today.slice(0, 7).replace('-', ''),
      `${today}.md`,
    )
    assert.equal(await exists(recordPath), true)
    const record = await readFile(recordPath, 'utf8')
    assert.match(record, new RegExp(id))
    assert.match(record, /这件事已经结束/)
  } finally {
    await rm(project, { recursive: true, force: true })
  }
})
