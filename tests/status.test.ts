import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'

import { MEMORY_TOOLS } from '../src/host/agent/tools.ts'
import type { DshToolDefinition, DshToolRunContext } from '../src/host/agent/contracts.ts'
import { LemonMemoryService } from '../src/host/lemon-memory-service.ts'
import { ExperienceStore } from '../src/host/memory/experience.ts'
import { KnowledgeStore } from '../src/host/memory/knowledge.ts'
import {
  clearView,
  clearViewBestEffort,
  readViews,
  recordView,
  recordViewBestEffort,
} from '../src/host/memory/status.ts'

async function tempRoot(prefix: string): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), prefix)))
}

const KNOWLEDGE_INPUT = {
  title: '阅读数测试知识',
  tags: ['测试', '阅读'],
  sources: ['records/202612/2026-12-24.md'],
  sections: {
    概览: '用于验证知识条目阅读数。',
    机制和事实: '阅读数单独存入状态目录。',
    适用条件: '测试环境。',
    局限性: '仅测试。',
    依据来源: '- records/202612/2026-12-24.md：测试。',
  },
}

const EXPERIENCE_INPUT = {
  title: '阅读数测试经验',
  tags: ['测试', '阅读'],
  sources: ['records/202612/2026-12-24.md'],
  sections: {
    概览: '用于验证经验条目阅读数。',
    经验: '阅读数不写进 Markdown。',
    适用范围: '测试环境。',
    限制: '仅测试。',
  },
}

test('阅读数存放在记忆库根的 status/views.json，按模块和编号隔离', async () => {
  const root = await tempRoot('dsh-memory-status-')
  try {
    assert.deepEqual(await readViews(root), {})
    assert.equal(await recordView(root, 'knowledge', 'K1'), 1)
    assert.equal(await recordView(root, 'knowledge', 'K1'), 2)
    assert.equal(await recordView(root, 'experience', 'E1'), 1)
    assert.equal(await recordView(root, 'knowledge', 'K2'), 1)
    assert.deepEqual(await readViews(root), {
      'knowledge:K1': 2,
      'knowledge:K2': 1,
      'experience:E1': 1,
    })

    const raw = await readFile(join(root, 'status', 'views.json'), 'utf8')
    assert.deepEqual(JSON.parse(raw), {
      version: 1,
      views: { 'knowledge:K1': 2, 'knowledge:K2': 1, 'experience:E1': 1 },
    })
    assert.deepEqual(await readdir(join(root, 'status')), ['views.json'])
    assert.equal('positive' in JSON.parse(raw), false)
    assert.equal('negative' in JSON.parse(raw), false)

    await clearView(root, 'knowledge', 'K1')
    await clearView(root, 'knowledge', 'K1')
    await clearView(root, 'experience', 'E99')
    assert.deepEqual(await readViews(root), { 'knowledge:K2': 1, 'experience:E1': 1 })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('并发读取不丢计数', async () => {
  const root = await tempRoot('dsh-memory-status-concurrent-')
  try {
    const results = await Promise.all(
      Array.from({ length: 24 }, () => recordView(root, 'knowledge', 'K7')),
    )
    assert.deepEqual([...results].sort((left, right) => left - right), Array.from({ length: 24 }, (_, index) => index + 1))
    assert.equal((await readViews(root))['knowledge:K7'], 24)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('损坏的阅读账本单独留档，后续计数从新账本恢复', async () => {
  const root = await tempRoot('dsh-memory-status-corrupt-')
  try {
    const statusDir = join(root, 'status')
    await mkdir(statusDir, { recursive: true })
    await writeFile(join(statusDir, 'views.json'), '{broken', 'utf8')
    assert.deepEqual(await readViews(root), {})

    assert.equal(await recordView(root, 'experience', 'E4'), 1)
    const names = await readdir(statusDir)
    assert.ok(names.some((name) => name.startsWith('views.json.corrupt-')))
    assert.equal(names.some((name) => name.endsWith('.tmp')), false)
    assert.deepEqual(await readViews(root), { 'experience:E4': 1 })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('知识/经验列表读取状态目录计数，更新与废弃保留，删除清理', async () => {
  const root = await tempRoot('dsh-memory-status-stores-')
  try {
    const fixedNow = (): Date => new Date('2026-12-24T10:00:00.000Z')
    const knowledge = new KnowledgeStore(root, fixedNow)
    const experience = new ExperienceStore(root, fixedNow)
    const k1 = await knowledge.create(KNOWLEDGE_INPUT)
    const k2 = await knowledge.create({ ...KNOWLEDGE_INPUT, title: '第二条阅读数测试知识' })
    const e1 = await experience.create(EXPERIENCE_INPUT)
    assert.equal(k1.views, 0)
    assert.equal(k2.views, 0)
    assert.equal(e1.views, 0)

    await recordView(root, 'knowledge', 'K1')
    await recordView(root, 'knowledge', 'K2')
    await recordView(root, 'knowledge', 'K2')
    await recordView(root, 'experience', 'E1')
    assert.equal((await knowledge.get('K1')).views, 1)
    assert.equal((await experience.get('E1')).views, 1)
    assert.deepEqual(
      (await knowledge.list({ sort: 'views', reverse: true })).map((item) => [item.id, item.views]),
      [['K2', 2], ['K1', 1]],
    )
    assert.deepEqual((await knowledge.list({ minViews: 2 })).map((item) => item.id), ['K2'])
    assert.deepEqual((await experience.list({ minViews: 1 })).map((item) => item.id), ['E1'])
    await recordView(root, 'experience', 'E1')
    assert.deepEqual(
      (await experience.list({ sort: 'views', reverse: true })).map((item) => [item.id, item.views]),
      [['E1', 2]],
    )
    assert.deepEqual((await experience.list({ minViews: 2 })).map((item) => item.id), ['E1'])
    assert.deepEqual((await experience.list({ minViews: 3 })).map((item) => item.id), [])
    await assert.rejects(experience.list({ minViews: -1 }), /minViews/)

    const updatedK1 = await knowledge.update('K1', k1.version, {
      sections: { 局限性: '更新后仍保留阅读数。' },
      changeNote: '更新局限性',
    })
    assert.equal(updatedK1.views, 1)
    const expiredK1 = await knowledge.expire('K1', updatedK1.version, '测试废弃保留阅读数')
    assert.equal(expiredK1.views, 1)
    assert.equal((await readViews(root))['knowledge:K1'], 1)

    const updatedE1 = await experience.update('E1', e1.version, {
      sections: { 限制: '更新后仍保留阅读数。' },
      changeNote: '更新限制',
    })
    assert.equal(updatedE1.views, 2)
    const expiredE1 = await experience.expire('E1', updatedE1.version, '测试废弃保留阅读数')
    assert.equal(expiredE1.views, 2)

    await knowledge.remove('K2', k2.version)
    assert.equal('knowledge:K2' in (await readViews(root)), false)
    await experience.remove('E1', expiredE1.version)
    assert.equal('experience:E1' in (await readViews(root)), false)
    assert.equal('knowledge:K1' in (await readViews(root)), true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('service.read 只读详情，不增加阅读数', async () => {
  const workspace = await tempRoot('dsh-memory-status-service-')
  try {
    const root = join(workspace, '.lemon', 'memory')
    const knowledge = new KnowledgeStore(root)
    const experience = new ExperienceStore(root)
    const k1 = await knowledge.create(KNOWLEDGE_INPUT)
    const e1 = await experience.create(EXPERIENCE_INPUT)
    const ctx = {
      reflect: { provide: () => () => {} },
      get: (name: string) =>
        name === 'workspaceRegistry'
          ? { list: () => [{ id: 'project', title: '项目', path: workspace }] }
          : undefined,
    } as unknown as Context
    const service = new LemonMemoryService(ctx, '.lemon', 'full')

    assert.equal((await service.read(k1.path)).views, 0)
    assert.equal((await service.read(k1.path)).views, 0)
    assert.equal((await service.read(e1.path)).views, 0)
    assert.equal((await service.read(e1.path)).views, 0)
    assert.deepEqual(await readViews(root), {})
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('agent 工具读取详情累计阅读，列表展示计数但不增加', async () => {
  const project = await tempRoot('dsh-memory-status-agent-')
  try {
    await mkdir(join(project, '.lemon', 'memory'), { recursive: true })
    const exec: DshToolRunContext = {
      agent: { session: { header: { cwd: project } } },
      signal: new AbortController().signal,
    }
    const tool = (name: string): DshToolDefinition => {
      const found = MEMORY_TOOLS.find((item) => item.name === name)
      assert.ok(found, `缺少工具 ${name}`)
      return found
    }
    const create = async (module: 'knowledge' | 'experience'): Promise<void> => {
      const input = module === 'knowledge' ? KNOWLEDGE_INPUT : EXPERIENCE_INPUT
      await tool('lemon_memory_create').execute(
        {
          module,
          title: input.title,
          tags: input.tags,
          sources: input.sources,
          sections: Object.entries(input.sections).map(([name, text]) => ({ name, text })),
        },
        exec,
      )
    }
    const list = async (module: 'knowledge' | 'experience'): Promise<string> =>
      String(await tool('lemon_memory_list').execute({ module }, exec))
    const get = async (id: string): Promise<string> =>
      String(await tool('lemon_memory_get').execute({ id }, exec))

    assert.match(tool('lemon_memory_get').description, /views.*增加一次阅读数/)
    assert.match(tool('lemon_memory_list').description, /views.*列表读取不增加阅读数/)
    await create('knowledge')
    await create('experience')
    assert.match(await list('knowledge'), /views: 0/)
    assert.match(await list('experience'), /views: 0/)

    assert.match(await get('K1'), /views: 1/)
    assert.match(await get('K1'), /views: 2/)
    assert.match(await list('knowledge'), /views: 2/)
    assert.match(await list('knowledge'), /views: 2/)

    assert.match(await get('E1'), /views: 1/)
    assert.match(await list('experience'), /views: 1/)
    assert.match(await list('experience'), /views: 1/)

    const raw = await readFile(
      join(project, '.lemon', 'memory', 'knowledge', 'Items', 'K1-阅读数测试知识.md'),
      'utf8',
    )
    assert.doesNotMatch(raw, /views|positive_uses|negative_uses/)
  } finally {
    await rm(project, { recursive: true, force: true })
  }
})

test('状态账本不可读或不可写时不阻断列表、读取和删除，恢复后继续计数', async () => {
  const root = await tempRoot('dsh-memory-status-unavailable-')
  try {
    const knowledge = new KnowledgeStore(root)
    const k1 = await knowledge.create(KNOWLEDGE_INPUT)
    assert.equal(await recordView(root, 'knowledge', 'K1'), 1)
    const statusDir = join(root, 'status')
    const backupDir = join(root, 'status-backup')
    await rename(statusDir, backupDir)
    await writeFile(statusDir, '目录位置被同名文件占用', 'utf8')

    assert.deepEqual(await readViews(root), {})
    assert.equal((await knowledge.list()).length, 1)
    assert.equal((await knowledge.get('K1')).views, 0)
    assert.equal(await recordViewBestEffort(root, 'knowledge', 'K1'), undefined)
    await assert.doesNotReject(clearViewBestEffort(root, 'knowledge', 'K1'))
    await assert.doesNotReject(knowledge.remove('K1', k1.version))

    await rm(statusDir)
    await rename(backupDir, statusDir)
    assert.equal((await readViews(root))['knowledge:K1'], 1)
    const k2 = await knowledge.create(KNOWLEDGE_INPUT)
    assert.equal(k2.id, 'K1')
    assert.equal(k2.views, 0)
    assert.equal(await recordViewBestEffort(root, 'knowledge', k2.id), 1)
    assert.equal((await knowledge.get(k2.id)).views, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
