import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { collectShownMemory } from '../src/host/agent/context.ts'
import type { DshAgent, DshSessionEvent } from '../src/host/agent/contracts.ts'
import { buildRelatedSections, resetRelatedIndexCache } from '../src/host/retrieval/related.ts'
import { KnowledgeStore } from '../src/host/memory/knowledge.ts'

const FIXED = new Date(2026, 11, 6, 12, 0, 0)

async function tempRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'dsh-superlemon-dedupe-'))
}

async function seed(root: string): Promise<void> {
  await new KnowledgeStore(root, () => FIXED).create({
    title: '东财接口单次最多返回100条',
    tags: ['东财', '接口'],
    sources: ['records/202612/2026-12-01.md'],
    sections: {
      概览: '东财接口单次最多返回一百条信息。',
      机制和事实: '超过一百条需要分页拉取。',
      适用条件: '行情接口和资讯接口都适用。',
      局限性: '配额按时间窗计算。',
      依据来源: '- records/202612/2026-12-01.md：实测记录。',
    },
  })
}

test('collectShownMemory 只收窗口内的 dsh-superlemon 快照，超出窗口丢弃', () => {
  const sections = [
    {
      name: 'dsh-superlemon:related-knowledge',
      text: '## 相关知识\n- [K1] 东财接口 — 摘要\n- [OL-0002] [C] 循环 — 内容',
    },
  ]
  const events: DshSessionEvent[] = [
    { seq: 1, type: 'user/message', data: { source: { kind: 'user' } } },
    {
      seq: 2,
      type: 'user/message',
      data: { source: { kind: 'dsh-superlemon:related', form: 'snapshot', sections } },
    },
  ]
  for (let index = 0; index < 9; index += 1) {
    events.push({ seq: 3 + index, type: 'user/message', data: { source: { kind: 'user' } } })
  }

  const agent = { session: { snapshotEvents: () => events } } as unknown as DshAgent
  const shown = collectShownMemory(agent)
  assert.equal(shown.get('K1')?.line, '- [K1] 东财接口 — 摘要')
  assert.equal(shown.get('K1')?.kind, 'dsh-superlemon:related')
  assert.equal(shown.get('OL-0002')?.kind, 'dsh-superlemon:related')

  // 再加一条用户消息，注入点距当前已 10 轮：按默认窗口应被丢弃
  events.push({ seq: 12, type: 'user/message', data: { source: { kind: 'user' } } })
  assert.equal(collectShownMemory(agent).size, 0)
})

test('去重窗口为 0 时关闭去重', () => {
  const events: DshSessionEvent[] = [
    {
      seq: 1,
      type: 'user/message',
      data: {
        source: {
          kind: 'dsh-superlemon:related',
          form: 'snapshot',
          sections: [{ name: 'dsh-superlemon:related-knowledge', text: '- [K1] 标题 — 摘要' }],
        },
      },
    },
  ]
  const agent = { session: { snapshotEvents: () => events } } as unknown as DshAgent
  assert.equal(collectShownMemory(agent, 0).size, 0)
})

test('相关检索按 shown 去重：窗口内不重复、更新后重展、跨来源跳过', async () => {
  const project = await tempRoot()
  const root = join(project, '.lemon', 'memory')
  try {
    for (const dir of ['knowledge', 'experience', 'open-loops', 'records', 'user']) {
      await mkdir(join(root, dir), { recursive: true })
    }
    await seed(root)
    resetRelatedIndexCache()

    const first = await buildRelatedSections({ root, query: '东财 接口' })
    assert.ok(first.length > 0)
    const firstLine = first
      .flatMap((section) => section.text.split('\n'))
      .find((line) => line.startsWith('- [K1]'))
    assert.ok(firstLine)

    // 窗口内、同来源、展示行没变：整条不再注入
    const suppressed = await buildRelatedSections({
      root,
      query: '东财 接口',
      shown: new Map([['K1', { line: firstLine, kind: 'dsh-superlemon:related' }]]),
    })
    assert.deepEqual(suppressed, [])

    // 跨来源（首轮简报）：简报只给预览、正文不同，不能当成重复；也不标「已更新」
    const crossKind = await buildRelatedSections({
      root,
      query: '东财 接口',
      shown: new Map([
        ['K1', { line: '- [K1] 东财接口单次最多返回100条 — 简报摘要', kind: 'dsh-superlemon:knowledge' }],
      ]),
    })
    const crossText = crossKind.flatMap((section) => section.text).join('\n')
    assert.match(crossText, /- \[K1\]/)
    assert.doesNotMatch(crossText, /已更新/)

    // 正文改过：展示行变化 → 重新展示并标注「已更新」
    const itemsDir = join(root, 'knowledge', 'Items')
    const files = await readdir(itemsDir)
    const file = files[0]
    assert.ok(file)
    const path = join(itemsDir, file)
    const original = await readFile(path, 'utf8')
    await writeFile(path, original.replace('东财接口单次最多返回一百条信息。', '东财接口单次最多返回一百条信息，超过要分页。'))

    const updated = await buildRelatedSections({
      root,
      query: '东财 接口',
      shown: new Map([['K1', { line: firstLine, kind: 'dsh-superlemon:related' }]]),
    })
    const updatedText = updated.flatMap((section) => section.text).join('\n')
    assert.match(updatedText, /超过要分页/)
    assert.match(updatedText, /（已更新）/)
    assert.match(updatedText, /以这里为准/)
  } finally {
    resetRelatedIndexCache()
    await rm(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  }
})
