import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { buildMemoryContext } from '../src/host/memory/context.ts'
import { ExperienceStore } from '../src/host/memory/experience.ts'
import { KnowledgeStore } from '../src/host/memory/knowledge.ts'
import { OpenLoopsStore } from '../src/host/memory/open-loops.ts'
import { RecordsStore } from '../src/host/memory/records.ts'
import { UserStore } from '../src/host/memory/user.ts'
import { localDate } from '../src/host/memory/validation.ts'

const TODAY = new Date(2026, 11, 4, 16, 0, 0)
const TODAY_ISO = localDate(TODAY)
const YESTERDAY = '2026-12-03'
const FIXED = [
  'dsh-superlemon:rules',
  'dsh-superlemon:constraints',
  'dsh-superlemon:user',
  'dsh-superlemon:loops',
] as const

async function seed(root: string): Promise<void> {
  const user = new UserStore(root, () => TODAY)
  await user.create({
    kind: 'rule',
    dimension: 'preferences',
    title: '预算规则',
    tags: ['测试', '预算'],
    sources: ['records/202612/2026-12-01.md'],
    sections: { 规则: '固定层永远保留。', 来源: '- 测试。', 例外: '无。' },
  })
  await user.create({
    kind: 'fact',
    dimension: 'constraints',
    title: '预算约束',
    tags: ['测试', '预算'],
    sources: ['records/202612/2026-12-01.md'],
    sections: { 说明: '这是约束。', 来源: '- 测试。' },
  })
  await user.create({
    kind: 'fact',
    dimension: 'preferences',
    title: '预算相关认知',
    tags: ['测试', '预算'],
    sources: ['records/202612/2026-12-01.md'],
    sections: { 说明: '预算紧张时先保固定层。', 来源: '- 测试。' },
  })

  await new KnowledgeStore(root, () => TODAY).create({
    title: '预算内知识',
    tags: ['测试', '预算'],
    sources: ['records/202612/2026-12-01.md'],
    sections: {
      概览: '知识概览。',
      机制和事实: '知识事实。',
      适用条件: '测试。',
      局限性: '测试。',
      依据来源: '- 测试。',
    },
  })
  await new ExperienceStore(root, () => TODAY).create({
    title: '预算内经验',
    tags: ['测试', '预算'],
    sources: ['records/202612/2026-12-01.md'],
    sections: { 概览: '经验概览。', 经验: '经验结论。', 适用范围: '测试。', 限制: '测试。' },
  })
  await new OpenLoopsStore(root, () => TODAY).create({
    group: 'C',
    title: '预算内事项',
    summary: '待办。',
    tags: ['测试', '预算'],
    priority: '高',
    due: TODAY_ISO,
    dueReason: '测试到期',
    sections: { 任务: '做。', 背景: '无。', 下一步: '做。', 完成条件: '完成。', 卡点: '无。' },
  })

  const records = new RecordsStore(root, () => TODAY)
  await records.create({ date: TODAY_ISO, title: '今天的记录', summary: '今天。', tags: ['测试', '预算'] })
  await records.append({ date: TODAY_ISO, at: '10:30', topic: '今天的事', body: '正文。' })
  await records.create({ date: YESTERDAY, title: '昨天的记录', summary: '昨天。', tags: ['测试', '预算'] })
  await records.append({ date: YESTERDAY, at: '09:00', topic: '昨天的事一', body: '正文。' })
  await records.append({ date: YESTERDAY, at: '10:00', topic: '昨天的事二', body: '正文。' })
}

function sectionNames(context: Awaited<ReturnType<typeof buildMemoryContext>>): string[] {
  return context.sections.map((section) => section.name)
}

function recordsText(context: Awaited<ReturnType<typeof buildMemoryContext>>): string {
  return context.sections.find((section) => section.name === 'dsh-superlemon:records')?.text ?? ''
}

test('固定层永远保留，弹性层按记录优先分配预算', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-superlemon-budget-'))
  try {
    await seed(root)

    const full = await buildMemoryContext({ root, query: '预算', now: TODAY, budget: 100000 })
    const fullRecords = recordsText(full)
    assert.ok(fullRecords.includes('今天：'), fullRecords)
    assert.ok(fullRecords.includes('昨天：'), fullRecords)

    const core = await buildMemoryContext({ root, query: '预算', now: TODAY, budget: 200 })
    assert.deepEqual(sectionNames(core), [...FIXED])
    assert.ok(core.text.includes('用户规则（必须遵守）'))
    assert.ok(core.text.includes('用户约束'))
    assert.ok(core.text.includes('相关用户认知'))
    assert.ok(core.text.includes('紧急事项'))

    // 由 full 结果反推阈值：core.text.length 恰好等于固定层 assembled 后的 used。
    const todayBlock = fullRecords.split('\n昨天：')[0] ?? ''
    const yesterdayBlock = fullRecords.slice(todayBlock.length + 1)
    const coreCost = core.text.length
    const todayBudget = coreCost + todayBlock.length + 2
    const yesterdayBudget = coreCost + todayBlock.length + 1 + yesterdayBlock.length + 2

    const almostToday = await buildMemoryContext({ root, query: '预算', now: TODAY, budget: todayBudget - 1 })
    assert.equal(recordsText(almostToday), '')
    assert.deepEqual(sectionNames(almostToday).filter((name) => name === 'dsh-superlemon:records'), [])

    const onlyToday = await buildMemoryContext({ root, query: '预算', now: TODAY, budget: todayBudget })
    assert.ok(recordsText(onlyToday).includes('今天：'))
    assert.ok(!recordsText(onlyToday).includes('昨天：'))
    assert.ok(!sectionNames(onlyToday).includes('dsh-superlemon:knowledge'))
    assert.ok(!sectionNames(onlyToday).includes('dsh-superlemon:experience'))

    const withYesterday = await buildMemoryContext({ root, query: '预算', now: TODAY, budget: yesterdayBudget })
    assert.ok(recordsText(withYesterday).includes('今天：'))
    assert.ok(recordsText(withYesterday).includes('昨天：'))
    // 记录完整后才轮到知识/经验，且预算刚够时通常还放不下它们。
    for (const budget of [yesterdayBudget, yesterdayBudget + 15]) {
      const context = await buildMemoryContext({ root, query: '预算', now: TODAY, budget })
      const names = sectionNames(context)
      if (names.includes('dsh-superlemon:knowledge') || names.includes('dsh-superlemon:experience')) {
        assert.ok(recordsText(context).includes('今天：'))
        assert.ok(recordsText(context).includes('昨天：'))
      }
    }

    const all = await buildMemoryContext({ root, query: '预算', now: TODAY, budget: 100000 })
    assert.ok(sectionNames(all).includes('dsh-superlemon:knowledge'))
    assert.ok(sectionNames(all).includes('dsh-superlemon:experience'))

    // 不变量：只要知识或经验出现，记录必须完整；只要昨天出现，今天必须出现。
    for (let budget = 200; budget <= 1500; budget += 37) {
      const context = await buildMemoryContext({ root, query: '预算', now: TODAY, budget })
      const names = sectionNames(context)
      const text = recordsText(context)
      if (names.includes('dsh-superlemon:knowledge') || names.includes('dsh-superlemon:experience')) {
        assert.ok(text.includes('今天：'), `budget ${budget}`)
        assert.ok(text.includes('昨天：'), `budget ${budget}`)
      }
      if (text.includes('昨天：')) assert.ok(text.includes('今天：'), `budget ${budget}`)
      assert.deepEqual(names.filter((name) => name === 'dsh-superlemon:records').length, text === '' ? 0 : 1)
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  }
})
