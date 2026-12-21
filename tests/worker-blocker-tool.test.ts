import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { DshToolRunContext } from '../src/host/agent/contracts.ts'
import { OpenLoopsStore } from '../src/host/memory/open-loops.ts'
import { workerBlockerTool } from '../src/host/worker/blocker-tool.ts'

const WORKER = 'repo-digest'

function fakeExec(): DshToolRunContext {
  return { signal: new AbortController().signal }
}

async function tempRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'dsh-worker-blocker-'))
}

function args(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title: '提交推送被远端拒绝',
    stuck: '在准备推送 release 分支时被远端拒绝，无法继续。',
    evidence: 'git push 返回 pre-receive hook declined。',
    need: '需要维护者确认发布分支的权限或允许的提交范围。',
    impact: 'release 产物无法发布，后续验收被阻塞。',
    ...overrides,
  }
}

test('Worker 卡点工具只写 W 组，固定 reporter 并补齐小节', async () => {
  const root = await tempRoot()
  try {
    const tool = workerBlockerTool({ workerName: WORKER, root })
    const output = String(await tool.execute(args(), fakeExec()))
    assert.match(output, /已上报 \[OL-\d{4}\]（W）/)
    assert.match(output, /最终结果里说明仍卡住/)
    assert.doesNotMatch(output, /请在 lemon_work_worker_report/)

    const items = (await new OpenLoopsStore(root).list()).items
    assert.equal(items.length, 1)
    const item = items[0]
    assert.equal(item?.group, 'W')
    assert.equal(item?.reporter, WORKER)
    assert.equal(item?.priority, '中')
    assert.equal(item?.title, '提交推送被远端拒绝')
    assert.deepEqual(item?.tags, ['worker-blocker', 'W'])

    const view = await new OpenLoopsStore(root).get(item!.id)
    assert.equal(view.sections.卡住的事, '在准备推送 release 分支时被远端拒绝，无法继续。')
    assert.equal(view.sections.证据, 'git push 返回 pre-receive hook declined。')
    assert.equal(view.sections.需求, '需要维护者确认发布分支的权限或允许的提交范围。')
    assert.equal(view.sections.影响, 'release 产物无法发布，后续验收被阻塞。')
    assert.match(view.sections.变动记录 ?? '', /建为 OL-\d{4}/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('同一 Worker 相同 title 不重复创建', async () => {
  const root = await tempRoot()
  try {
    const tool = workerBlockerTool({ workerName: WORKER, root })
    const first = String(await tool.execute(args(), fakeExec()))
    const id = /\[(OL-\d{4})\]/.exec(first)?.[1]
    assert.ok(id)

    const second = String(await tool.execute(args(), fakeExec()))
    assert.match(second, new RegExp(`已有 \\[${id}\\]`))
    assert.match(second, /最终结果里说明仍卡住/)
    assert.doesNotMatch(second, /请在 lemon_work_worker_report/)
    assert.equal((await new OpenLoopsStore(root).list()).items.length, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Worker 卡点工具要求证据等字段非空', async () => {
  const root = await tempRoot()
  try {
    const tool = workerBlockerTool({ workerName: WORKER, root })
    await assert.rejects(
      tool.execute(args({ evidence: '   ' }), fakeExec()),
      /evidence 不能为空/,
    )
    assert.equal((await new OpenLoopsStore(root).list()).items.length, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('单次运行最多上报 5 个卡点', async () => {
  const root = await tempRoot()
  try {
    const tool = workerBlockerTool({ workerName: WORKER, root })
    for (let index = 0; index < 5; index += 1) {
      await tool.execute(args({ title: `卡点 ${index}` }), fakeExec())
    }
    await assert.rejects(
      tool.execute(args({ title: '第 6 个卡点' }), fakeExec()),
      /最多上报 5 个卡点/,
    )
    assert.equal((await new OpenLoopsStore(root).list()).items.length, 5)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
