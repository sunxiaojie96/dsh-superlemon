import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'

import { GROUP_NOTICES, registerMemoryContext } from '../src/host/agent/context.ts'
import type {
  DshPreStepDecision,
  DshPreStepPayload,
  DshSessionEvent,
} from '../src/host/agent/contracts.ts'
import { buildMemoryContext } from '../src/host/memory/context.ts'
import { buildRelatedSections } from '../src/host/retrieval/index.ts'
import { ExperienceStore } from '../src/host/memory/experience.ts'
import { KnowledgeStore } from '../src/host/memory/knowledge.ts'
import { OpenLoopsStore } from '../src/host/memory/open-loops.ts'
import { RecordsStore } from '../src/host/memory/records.ts'
import { UserStore } from '../src/host/memory/user.ts'
import { localDate } from '../src/host/memory/validation.ts'
import {
  DEFAULT_CONTEXT_SETTINGS,
  DEFAULT_RETRIEVAL_SETTINGS,
  type LemonMemorySettings,
} from '../src/shared/settings.ts'

const TODAY = new Date(2026, 11, 4, 16, 0, 0)
const TODAY_ISO = localDate(TODAY)
const YESTERDAY = '2026-12-03'

async function tempRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'dsh-superlemon-context-'))
}

async function seed(root: string): Promise<void> {
  const user = new UserStore(root, () => TODAY)
  await user.create({
    kind: 'rule',
    dimension: 'preferences',
    title: '先对齐方案',
    tags: ['测试', '规则'],
    sources: ['records/202612/2026-12-01.md'],
    sections: {
      规则: '动手前先对齐方案再动手。',
      来源: '- records/202612/2026-12-01.md：他明确要求。',
      例外: '修明显笔误可以直接改。',
    },
  })
  await user.create({
    kind: 'fact',
    dimension: 'constraints',
    title: '常驻上海',
    tags: ['测试', '约束'],
    sources: ['records/202612/2026-12-01.md'],
    sections: {
      说明: '常驻上海，涉及时区按上海处理。',
      来源: '- records/202612/2026-12-01.md：他自述。',
    },
  })
  await user.create({
    kind: 'fact',
    dimension: 'preferences',
    title: '偏好黑白极简界面',
    tags: ['测试', '偏好', '黑白'],
    sources: ['records/202612/2026-12-01.md'],
    sections: {
      说明: '偏好黑白极简的界面风格。',
      来源: '- records/202612/2026-12-01.md：他自述。',
    },
  })
  await user.create({
    kind: 'pattern',
    dimension: 'behavior',
    title: '早上更容易深度工作',
    tags: ['测试', '推测'],
    sources: ['records/202612/2026-12-01.md'],
    sections: {
      说明: '早上更容易进入深度工作。',
      来源: '- records/202612/2026-12-01.md：一次观察。',
      反证: '如果下午也能连续深度工作，这条要降级。',
    },
  })

  await new KnowledgeStore(root, () => TODAY).create({
    title: '黑白主题的可读性',
    tags: ['测试', '黑白'],
    sources: ['records/202612/2026-12-01.md'],
    sections: {
      概览: '黑白界面靠对比度区分层级，适用于长文本阅读。',
      机制和事实: '黑白界面靠对比度区分层级。',
      适用条件: '长文本阅读场景。',
      局限性: '低对比度会伤可读性。',
      依据来源: '- records/202612/2026-12-01.md：测试记录。',
    },
  })
  await new ExperienceStore(root, () => TODAY).create({
    title: '黑白界面先定灰度阶梯',
    tags: ['测试', '黑白'],
    sources: ['records/202612/2026-12-01.md'],
    sections: {
      概览: '黑白界面先定 4-5 级灰度，再写组件。',
      经验: '先定 4-5 级灰度，再写组件。',
      适用范围: '黑白极简界面。',
      限制: '需要先确定品牌色是否保留。',
    },
  })
  await new OpenLoopsStore(root, () => TODAY).create({
    group: 'C',
    title: '补黑白主题的对比度测试',
    summary: '需要验证低对比度下的可读性。',
    priority: '高',
    due: TODAY_ISO,
    dueReason: '今天要定稿。',
    nextReview: TODAY_ISO,
    tags: ['测试', 'open-loops'],
    sections: {
      任务: '补对比度测试。',
      背景: '黑白主题要上线。',
      下一步: '跑一遍可读性检查。',
      完成条件: '测试通过。',
      卡点: '无。',
    },
  })
  const records = new RecordsStore(root, () => TODAY)
  await records.create({
    date: TODAY_ISO,
    title: '记忆注入',
    summary: '完成上下文注入第一版。',
    tags: ['测试'],
  })
  await records.create({
    date: YESTERDAY,
    title: '记忆工具',
    summary: '完成 open-loops 工具。',
    tags: ['测试'],
  })
  await records.append({
    date: TODAY_ISO,
    at: '10:30',
    topic: 'BaseProfile 迁移',
    body: '拆成 7 条 fact。',
  })
  await records.append({
    date: TODAY_ISO,
    at: '14:49',
    topic: '用户更正：1996 年生、未婚无孩子',
    body: '更正身份信息。',
  })
  await records.append({
    date: YESTERDAY,
    at: '11:00',
    topic: '面板数据源',
    body: '接 Remote 清单。',
  })
}

test('上下文注入按层组装规则、约束、紧急事项、相关记忆和最近记录', async () => {
  const root = await tempRoot()
  try {
    await mkdir(join(root, 'knowledge'), { recursive: true })
    await mkdir(join(root, 'experience'), { recursive: true })
    await mkdir(join(root, 'open-loops'), { recursive: true })
    await mkdir(join(root, 'records'), { recursive: true })
    await mkdir(join(root, 'user'), { recursive: true })
    await seed(root)

    const context = await buildMemoryContext({
      root,
      query: '黑白 方案',
      now: TODAY,
    })
    assert.deepEqual(
      context.sections.map((section) => section.name),
      [
        'dsh-superlemon:rules',
        'dsh-superlemon:constraints',
        'dsh-superlemon:user',
        'dsh-superlemon:loops',
        'dsh-superlemon:knowledge',
        'dsh-superlemon:experience',
        'dsh-superlemon:records',
      ],
    )
    assert.match(context.text, /用户规则（必须遵守）/)
    assert.match(context.text, /动手前先对齐方案再动手/)
    assert.match(context.text, /例外：修明显笔误可以直接改/)
    assert.match(context.text, /用户约束/)
    assert.match(context.text, /常驻上海/)
    assert.match(context.text, /偏好黑白极简的界面风格/)
    assert.match(context.text, /\[OL-0001\]\[C\]/)
    assert.match(context.text, /\[K1\]/)
    assert.match(context.text, /\[E1\]/)
    assert.match(context.text, /今天：\n10:30 BaseProfile 迁移\n14:49 用户更正：1996 年生、未婚无孩子/)
    assert.match(context.text, /昨天：\n11:00 面板数据源/)
    assert.doesNotMatch(context.text, /早上更容易进入深度工作/)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  }
})

test('首轮紧急事项按分数判断，不要求日期', async () => {
  const root = await tempRoot()
  try {
    await mkdir(join(root, 'open-loops'), { recursive: true })
    await new OpenLoopsStore(root, () => TODAY).create({
      group: 'C',
      title: '补黑白主题的对比度测试',
      summary: '需要验证低对比度下的可读性。',
      priority: '高',
      tags: ['测试', 'open-loops'],
      sections: {
        任务: '补对比度测试。',
        背景: '黑白主题要上线。',
        下一步: '跑一遍可读性检查。',
        完成条件: '测试通过。',
        卡点: '无。',
      },
    })

    const context = await buildMemoryContext({
      root,
      query: '这个和黑白主题有关吗',
      now: TODAY,
    })
    assert.match(context.text, /\[OL-0001\]\[C\]/)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  }
})

test('首轮全量带出知识和经验，不做相关性筛选', async () => {
  const root = await tempRoot()
  try {
    await mkdir(join(root, 'knowledge'), { recursive: true })
    await mkdir(join(root, 'experience'), { recursive: true })
    await mkdir(join(root, 'open-loops'), { recursive: true })
    await mkdir(join(root, 'records'), { recursive: true })
    await mkdir(join(root, 'user'), { recursive: true })
    await seed(root)
    await new KnowledgeStore(root, () => TODAY).create({
      title: '完全无关的知识',
      tags: ['测试', '其他'],
      sources: ['records/202612/2026-12-01.md'],
      sections: {
        概览: '这条和 hi 没有任何关系。',
        机制和事实: '仅用于验证全量注入。',
        适用条件: '测试。',
        局限性: '测试。',
        依据来源: '- 测试。',
      },
    })
    await new ExperienceStore(root, () => TODAY).create({
      title: '完全无关的经验',
      tags: ['测试', '其他'],
      sources: ['records/202612/2026-12-01.md'],
      sections: {
        概览: '这条和 hi 没有任何关系。',
        经验: '仅用于验证全量注入。',
        适用范围: '测试。',
        限制: '测试。',
      },
    })

    const context = await buildMemoryContext({
      root,
      query: 'hi',
      now: TODAY,
      budget: 100000,
    })
    const names = context.sections.map((section) => section.name)
    assert.ok(names.includes('dsh-superlemon:knowledge'), names.join(','))
    assert.ok(names.includes('dsh-superlemon:experience'), names.join(','))
    assert.match(context.text, /\[K1\]/)
    assert.match(context.text, /\[K2\]/)
    assert.match(context.text, /\[E1\]/)
    assert.match(context.text, /\[E2\]/)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  }
})

test('上下文注入有字符预算，超出时先丢低优先级段落', async () => {
  const root = await tempRoot()
  try {
    await mkdir(join(root, 'knowledge'), { recursive: true })
    await mkdir(join(root, 'experience'), { recursive: true })
    await mkdir(join(root, 'open-loops'), { recursive: true })
    await mkdir(join(root, 'records'), { recursive: true })
    await mkdir(join(root, 'user'), { recursive: true })
    await seed(root)

    const context = await buildMemoryContext({
      root,
      query: '黑白 方案',
      now: TODAY,
      budget: 300,
    })
    assert.equal(
      context.sections.some((section) => section.name === 'dsh-superlemon:records'),
      false,
    )
    assert.match(context.text, /用户规则（必须遵守）/)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  }
})

type Listener = (
  payload: DshPreStepPayload,
  next: () => Promise<DshPreStepDecision>,
) => Promise<DshPreStepDecision>

/** 每一层注入的第一条正文都应该以该层自己的使用说明开头。 */
function noticeOf(kind: string | undefined): string {
  const notice = kind === undefined ? undefined : GROUP_NOTICES[kind]
  assert.ok(notice !== undefined, `缺少 ${kind ?? '未知层'} 的使用说明`)
  return notice
}

test('动态注入按匹配度推荐各模块内容，无命中时不注入', async () => {
  const root = await tempRoot()
  try {
    await mkdir(join(root, 'knowledge'), { recursive: true })
    await mkdir(join(root, 'experience'), { recursive: true })
    await mkdir(join(root, 'open-loops'), { recursive: true })
    await mkdir(join(root, 'records'), { recursive: true })
    await mkdir(join(root, 'user'), { recursive: true })
    await seed(root)

    const related = await buildRelatedSections({
      root,
      query: '黑白',
      quota: { user: 1, knowledge: 1, experience: 1, loops: 1, records: 1 },
    })
    const relatedText = related.map((section) => section.text).join('\n\n')
    assert.ok(related.length > 0)
    assert.match(relatedText, /可能相关记忆/)
    assert.match(relatedText, /lemon_memory_get/)
    assert.match(relatedText, /## 相关用户认知/)
    assert.match(relatedText, /## 相关知识/)
    assert.match(relatedText, /## 相关经验/)
    for (const section of related) {
      const itemLines = section.text.split('\n').filter((line) => line.startsWith('- '))
      assert.ok(itemLines.length <= 1)
    }
    for (const section of related.slice(1)) {
      assert.ok(!section.text.includes('可能相关记忆'))
    }

    const none = await buildRelatedSections({ root, query: 'zzzz' })
    assert.deepEqual(none, [])
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  }
})

test('没有条目的模块不注入，只出现有内容的层', async () => {
  const project = await tempRoot()
  const root = join(project, '.lemon', 'memory')
  try {
    await mkdir(join(root, 'knowledge'), { recursive: true })
    await new KnowledgeStore(root, () => TODAY).create({
      title: '只有知识',
      tags: ['测试', '知识'],
      sources: ['records/202612/2026-12-01.md'],
      sections: {
        概览: '只有这一条知识。',
        机制和事实: '只有这一条知识。',
        适用条件: '测试。',
        局限性: '测试。',
        依据来源: '- 测试。',
      },
    })

    let listener: Listener | undefined
    const ctx = {
      on: (_event: string, fn: Listener) => {
        listener = fn
        return () => {}
      },
    } as unknown as Context
    registerMemoryContext(ctx)
    assert.ok(listener)

    const agent = {
      session: {
        header: { cwd: project },
        snapshotEvents: () => [],
        surface: { nodes: new Set<number>() },
      },
    }
    const messages = [
      { role: 'user', content: [{ type: 'text' as const, text: '测试' }], source: { kind: 'user' } },
    ]
    const first = await listener(
      { agent, messages, turn: 1, step: 1, signal: new AbortController().signal },
      async (): Promise<DshPreStepDecision> => ({ kind: 'enter', messages }),
    )
    assert.equal(first.kind, 'enter')
    if (first.kind !== 'enter') return
    const injected = first.messages.slice(1)
    assert.deepEqual(
      injected.map((message) => message.source?.kind),
      ['dsh-superlemon:knowledge'],
    )
    const text = (injected[0]?.content ?? []).map((block) => block.text).join('\n')
    assert.ok(text.startsWith(noticeOf('dsh-superlemon:knowledge')))
    assert.match(text, /lemon_memory_get/)
    assert.match(text, /K 或 E 编号/)
  } finally {
    await rm(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  }
})

test('pre-step 注入只在第一步执行，内容不变不重复追加', async () => {
  const project = await tempRoot()
  const root = join(project, '.lemon', 'memory')
  try {
    await mkdir(root, { recursive: true })
    await mkdir(join(root, 'knowledge'), { recursive: true })
    await mkdir(join(root, 'experience'), { recursive: true })
    await mkdir(join(root, 'open-loops'), { recursive: true })
    await mkdir(join(root, 'records'), { recursive: true })
    await mkdir(join(root, 'user'), { recursive: true })
    await seed(root)

    let listener: Listener | undefined
    const ctx = {
      on: (_event: string, fn: Listener) => {
        listener = fn
        return () => {}
      },
    } as unknown as Context
    registerMemoryContext(ctx, () => TODAY, undefined, () => ({
      ...DEFAULT_CONTEXT_SETTINGS,
      related: true,
      retrieval: { ...DEFAULT_CONTEXT_SETTINGS.retrieval, showCard: true },
    }))
    assert.ok(listener)

    const events: DshSessionEvent[] = []
    const nodes = new Set<number>()
    const agent = {
      session: {
        header: { cwd: project },
        snapshotEvents: () => events,
        surface: { nodes },
      },
    }
    const messages = [
      { role: 'user', content: [{ type: 'text' as const, text: '黑白界面怎么做' }], source: { kind: 'user' } },
    ]
    const payload = {
      agent,
      messages,
      turn: 1,
      step: 1,
      signal: new AbortController().signal,
    }
    const next = async (): Promise<DshPreStepDecision> => ({ kind: 'enter', messages })

    const first = await listener(payload, next)
    assert.equal(first.kind, 'enter')
    if (first.kind !== 'enter') return
    assert.ok(first.messages.length > 1)
    const injected = first.messages.slice(1)
    assert.equal(injected[0]?.source?.kind, 'dsh-superlemon:user')
    for (const message of injected) {
      const kind = message.source?.kind
      const text = (message.content ?? []).map((block) => block.text).join('\n')
      assert.ok(text.startsWith(noticeOf(kind)), `${kind ?? '未知层'} 的开头不是该层的使用说明`)
      assert.match(text, /lemon_memory_get/)
    }
    const kinds = injected.map((message) => message.source?.kind)
    assert.ok(kinds.includes('dsh-superlemon:user'))
    assert.ok(kinds.includes('dsh-superlemon:loops'))
    assert.ok(kinds.includes('dsh-superlemon:knowledge'))
    assert.ok(kinds.includes('dsh-superlemon:records'))
    for (const message of injected) {
      assert.equal(message.source?.form, 'snapshot')
      assert.ok((message.source?.sections?.length ?? 0) > 0)
    }

    injected.forEach((message, index) => {
      events.push({
        seq: index + 1,
        type: 'user/message',
        data: {
          ...(message.source === undefined ? {} : { source: message.source }),
          ...(message.content === undefined ? {} : { content: message.content }),
        },
      })
      nodes.add(index + 1)
    })

    const second = await listener(payload, next)
    assert.equal(second.kind, 'enter')
    if (second.kind !== 'enter') return
    assert.equal(second.messages.length, 1)

    const later = await listener({ ...payload, step: 2 }, next)
    assert.equal(later.kind, 'enter')
    if (later.kind !== 'enter') return
    assert.equal(later.messages.length, 1)

    const relatedPayload = { ...payload, turn: 2 }
    const related = await listener(relatedPayload, next)
    assert.equal(related.kind, 'enter')
    if (related.kind !== 'enter') return
    const relatedMessages = related.messages.slice(1)
    assert.equal(relatedMessages.length, 1)
    assert.equal(relatedMessages[0]?.source?.kind, 'dsh-superlemon:related')
    const relatedMeta = related.messages[0]?.source?.retrieval
    assert.equal(relatedMeta?.mode, 'lexical')
    assert.ok((relatedMeta?.keywords.length ?? 0) > 0)
    assert.ok((relatedMeta?.hits.length ?? 0) > 0)
    assert.equal(relatedMessages[0]?.source?.retrieval, undefined)
    const relatedText = (relatedMessages[0]?.content ?? [])
      .map((block) => block.text)
      .join('\n')
    assert.match(relatedText, /可能相关记忆/)
    assert.match(relatedText, /## 相关用户认知/)
    assert.match(relatedText, /## 相关知识/)
    assert.match(relatedText, /## 相关经验/)

    const seq = events.length + 1
    events.push({
      seq,
      type: 'user/message',
      data: {
        ...(relatedMessages[0]?.source === undefined ? {} : { source: relatedMessages[0].source }),
        ...(relatedMessages[0]?.content === undefined ? {} : { content: relatedMessages[0].content }),
      },
    })
    nodes.add(seq)

    const repeated = await listener(relatedPayload, next)
    assert.equal(repeated.kind, 'enter')
    if (repeated.kind !== 'enter') return
    assert.equal(repeated.messages[0]?.source?.retrieval?.mode, 'lexical')
    // 去重生效后，重复调用不会再追加同一条目；配额里尚未展示的条目允许补进来。
    assert.ok(repeated.messages.length <= 2)
    if (repeated.messages.length === 2) {
      const repeatedText = (repeated.messages[1]?.content ?? [])
        .map((block) => block.text)
        .join('\n')
      assert.ok(!repeatedText.includes('[U3]'))
      assert.ok(!repeatedText.includes('[K1]'))
      assert.ok(!repeatedText.includes('[E1]'))
    }

    const none = await listener(
      {
        ...relatedPayload,
        turn: 3,
        messages: [
          { role: 'user', content: [{ type: 'text' as const, text: 'zzzz' }], source: { kind: 'user' } },
        ],
      },
      next,
    )
    assert.equal(none.kind, 'enter')
    if (none.kind !== 'enter') return
    assert.equal(none.messages.length, 1)
  } finally {
    await rm(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  }
})

test('记录不完整时普通命中仍注入，不被置顶挤掉', async () => {
  const root = await tempRoot()
  try {
    await mkdir(join(root, 'knowledge'), { recursive: true })
    await mkdir(join(root, 'experience'), { recursive: true })
    await mkdir(join(root, 'open-loops'), { recursive: true })
    await mkdir(join(root, 'records'), { recursive: true })
    await mkdir(join(root, 'user'), { recursive: true })
    await seed(root)

    const knowledge = await new KnowledgeStore(root, () => TODAY).create({
      title: '回归命中知识',
      tags: ['测试', '回归'],
      sources: ['records/202612/2026-12-04.md'],
      sections: {
        概览: '回归命中知识：记录不完整时也要继续注入。',
        机制和事实: '命中项用剩余预算注入。',
        适用条件: '上下文预算紧张。',
        局限性: '预算耗尽时不注入。',
        依据来源: '- records/202612/2026-12-04.md：测试。',
      },
    })

    const experienceStore = new ExperienceStore(root, () => TODAY)
    const pinned = await experienceStore.create({
      title: '置顶的无关经验',
      tags: ['测试', '置顶'],
      sources: ['records/202612/2026-12-04.md'],
      sections: {
        概览: '置顶项不应该挤掉普通命中。',
        经验: '置顶永久注入，但不占普通内容的预算。',
        适用范围: '任意场景。',
        限制: '无。',
      },
    })
    await experienceStore.update(pinned.id, pinned.version, {
      pinned: true,
      pinnedReason: '验证置顶不挤掉普通命中',
    })
    const matchedExperience = await experienceStore.create({
      title: '回归命中经验',
      tags: ['测试', '回归'],
      sources: ['records/202612/2026-12-04.md'],
      sections: {
        概览: '回归命中经验：记录不完整时也要继续注入。',
        经验: '命中项用剩余预算注入。',
        适用范围: '上下文预算紧张。',
        限制: '预算耗尽时不注入。',
      },
    })

    const records = new RecordsStore(root, () => TODAY)
    for (let index = 0; index < 80; index += 1) {
      await records.append({
        date: TODAY_ISO,
        at: '09:00',
        topic: `填充记录 ${index} ${'长'.repeat(30)}`,
        body: '填充。',
      })
    }

    const context = await buildMemoryContext({
      root,
      query: '回归命中',
      now: TODAY,
      budget: 3000,
    })

    assert.equal(
      context.sections.some((section) => section.name === 'dsh-superlemon:records'),
      false,
    )
    assert.match(context.text, new RegExp(`\\[${knowledge.id}\\]`))
    assert.match(context.text, new RegExp(`\\[${pinned.id}\\]`))
    assert.match(context.text, new RegExp(`\\[${matchedExperience.id}\\]`))
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  }
})

test('置顶知识/经验不限条数，超出预算和记录不完整时仍永久注入', async () => {
  const root = await tempRoot()
  try {
    await mkdir(join(root, 'knowledge'), { recursive: true })
    await mkdir(join(root, 'experience'), { recursive: true })
    await mkdir(join(root, 'open-loops'), { recursive: true })
    await mkdir(join(root, 'records'), { recursive: true })
    await mkdir(join(root, 'user'), { recursive: true })
    await seed(root)

    const knowledge = new KnowledgeStore(root, () => TODAY)
    const knowledgeIds: string[] = []
    for (let index = 1; index <= 3; index += 1) {
      const created = await knowledge.create({
        title: `置顶知识${index}`,
        tags: ['测试', '置顶'],
        sources: ['records/202612/2026-12-04.md'],
        sections: {
          概览: `置顶知识 ${index} 的概览。`,
          机制和事实: `置顶知识 ${index} 的事实。`,
          适用条件: '任意场景。',
          局限性: '无。',
          依据来源: '- records/202612/2026-12-04.md：测试。',
        },
      })
      await knowledge.update(created.id, created.version, {
        pinned: true,
        pinnedReason: `置顶知识 ${index} 的理由`,
      })
      knowledgeIds.push(created.id)
    }

    const experience = new ExperienceStore(root, () => TODAY)
    const experienceIds: string[] = []
    for (let index = 1; index <= 3; index += 1) {
      const created = await experience.create({
        title: `置顶经验${index}`,
        tags: ['测试', '置顶'],
        sources: ['records/202612/2026-12-04.md'],
        sections: {
          概览: `置顶经验 ${index} 的概览。`,
          经验: `置顶经验 ${index} 的结论。`,
          适用范围: '任意场景。',
          限制: '无。',
        },
      })
      await experience.update(created.id, created.version, {
        pinned: true,
        pinnedReason: `置顶经验 ${index} 的理由`,
      })
      experienceIds.push(created.id)
    }

    const context = await buildMemoryContext({
      root,
      query: '完全无关的词',
      now: TODAY,
      budget: 200,
    })

    for (const id of [...knowledgeIds, ...experienceIds]) {
      assert.match(context.text, new RegExp(`\\[${id}\\]`))
    }
    assert.equal(
      context.sections.some((section) => section.name === 'dsh-superlemon:records'),
      false,
    )
    assert.ok(context.sections.some((section) => section.name === 'dsh-superlemon:knowledge'))
    assert.ok(context.sections.some((section) => section.name === 'dsh-superlemon:experience'))
    assert.ok(context.text.length > 200)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  }
})

test('模型抽词模式用 planner 的概念分组做相关检索', async () => {
  const project = await tempRoot()
  const root = join(project, '.lemon', 'memory')
  try {
    await mkdir(root, { recursive: true })
    await mkdir(join(root, 'knowledge'), { recursive: true })
    await mkdir(join(root, 'experience'), { recursive: true })
    await mkdir(join(root, 'open-loops'), { recursive: true })
    await mkdir(join(root, 'records'), { recursive: true })
    await mkdir(join(root, 'user'), { recursive: true })
    await seed(root)

    let listener: Listener | undefined
    const calls: unknown[] = []
    const fakeLlm = {
      async *stream(request: unknown) {
        calls.push(request)
        yield { type: 'text-delta', text: '{"concepts":[{"terms":["黑白"],"required":true}]}' }
        yield { type: 'usage', usage: { inputTokens: 120, outputTokens: 18, totalTokens: 138 } }
      },
    }
    const ctx = {
      on: (_event: string, fn: Listener) => {
        listener = fn
        return () => {}
      },
      get: (name: string) => (name === 'llm' ? fakeLlm : undefined),
    } as unknown as Context
    const settings: LemonMemorySettings['context'] = {
      ...{
        enabled: true,
        brief: true,
        related: true,
        layers: { user: true, loops: true, knowledge: true, records: true },
        budget: 3000,
        dedupeWindow: 10,
        showTokenDebug: true,
        showMemoryActivity: true,
      },
      retrieval: { ...DEFAULT_RETRIEVAL_SETTINGS, mode: 'model', provider: 'fake', model: 'fake', showCard: true },
    }
    registerMemoryContext(ctx, () => TODAY, undefined, () => ({
      ...settings,
      retrieval: { ...settings.retrieval },
    }))
    assert.ok(listener)

    const events: DshSessionEvent[] = []
    const agent = {
      session: {
        header: { cwd: project },
        snapshotEvents: () => events,
        surface: { nodes: new Set<number>() },
      },
    }
    const messages = [
      { role: 'user', content: [{ type: 'text' as const, text: '那个东西怎么弄' }], source: { kind: 'user' } },
    ]
    const payload = { agent, messages, turn: 2, step: 1, signal: new AbortController().signal }
    const next = async (): Promise<DshPreStepDecision> => ({ kind: 'enter', messages })

    const result = await listener(payload, next)
    assert.equal(result.kind, 'enter')
    if (result.kind !== 'enter') return
    assert.equal(calls.length, 1)
    assert.equal(result.messages.length, 2)
    const userMeta = result.messages[0]?.source?.retrieval
    assert.equal(userMeta?.mode, 'model')
    assert.equal(userMeta?.model, 'fake')
    assert.deepEqual(userMeta?.keywords, ['黑白'])
    assert.ok((userMeta?.hits.length ?? 0) > 0)
    assert.deepEqual(userMeta?.tokens, { inputTokens: 120, outputTokens: 18, totalTokens: 138 })
    assert.equal(result.messages[1]?.source?.kind, 'dsh-superlemon:related')
    assert.equal(result.messages[1]?.source?.retrieval, undefined)
    const text = (result.messages[1]?.content ?? []).map((block) => block.text).join('\n')
    assert.match(text, /黑白/)
  } finally {
    await rm(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  }
})
