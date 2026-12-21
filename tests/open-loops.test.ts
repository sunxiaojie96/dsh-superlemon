import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ConflictError, InvalidDocumentError, NotFoundError } from '../src/host/file-base/errors.ts'
import { exists, writeFixture } from '../src/host/file-base/core.ts'
import { renderDocument } from '../src/host/file-base/document.ts'
import { ValidationError } from '../src/host/memory/errors.ts'
import { OpenLoopsStore } from '../src/host/memory/open-loops.ts'
import { OPEN_LOOP_SPECS } from '../src/shared/open-loops.ts'
import type { OpenLoopGroup } from '../src/shared/open-loops.ts'
import { renderH2Sections, slugOf } from '../src/host/memory/validation.ts'

const TODAY = new Date(2026, 11, 4, 10, 0, 0)

function sectionsFor(group: OpenLoopGroup, overrides: Record<string, string> = {}): Record<string, string> {
  const spec = OPEN_LOOP_SPECS[group]
  const result: Record<string, string> = {}
  for (const name of spec.sections) {
    result[name] = name === spec.logSection ? '' : `${name}内容。`
  }
  return { ...result, ...overrides }
}

function loopDoc(options: {
  id: string
  group: OpenLoopGroup
  title?: string
  summary?: string
  priority?: '高' | '中' | '低'
  due?: string
  dueReason?: string
  nextReview?: string
  reporter?: string
  tags?: string[]
  sections?: Record<string, string>
  createTime?: string
  updateTime?: string
}): string {
  const spec = OPEN_LOOP_SPECS[options.group]
  const title = options.title ?? `${options.group} 测试`
  const summary = options.summary ?? '一句话摘要。'
  const sections = sectionsFor(options.group, options.sections)
  const meta: Record<string, unknown> = {
    id: options.id,
    title,
    group: options.group,
    summary,
    tags: options.tags ?? ['测试', 'open-loops'],
    create_time: options.createTime ?? '2026-12-01',
    update_time: options.updateTime ?? '2026-12-01',
  }
  if (options.priority !== undefined) meta.priority = options.priority
  if (options.due !== undefined) {
    meta.due = options.due
    meta.due_reason = options.dueReason ?? '到期原因。'
  }
  if (options.nextReview !== undefined) meta.next_review = options.nextReview
  if (options.reporter !== undefined) meta.reporter = options.reporter
  return renderDocument(meta, `# ${title}\n\n${renderH2Sections(spec.sections, sections)}`)
}

async function tempRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'dsh-memory-open-loops-'))
}

async function writeLoop(root: string, text: string, group: OpenLoopGroup, id: string, title: string): Promise<string> {
  const path = join(root, 'open-loops', OPEN_LOOP_SPECS[group].folder, `${id}-${slugOf(title)}.md`)
  await writeFixture(path, text)
  return path
}

function store(root: string): OpenLoopsStore {
  return new OpenLoopsStore(root, () => TODAY)
}

test('open-loops list / get 解析七组字段、预览和正文', async () => {
  const root = await tempRoot()
  try {
    await writeLoop(root, loopDoc({
      id: 'OL-0001',
      group: 'W',
      reporter: 'testWorker',
      priority: '高',
      due: '2026-12-05',
      nextReview: '2026-12-04',
      sections: { 需求: '需要主对话处理。' },
    }), 'W', 'OL-0001', 'W 测试')
    await writeLoop(root, loopDoc({
      id: 'OL-0002',
      group: 'A',
      priority: '中',
      due: '2026-12-10',
      nextReview: '2026-12-08',
      sections: { 决定事项: '要不要继续。' },
    }), 'A', 'OL-0002', 'A 测试')
    await writeLoop(root, loopDoc({
      id: 'OL-0003',
      group: 'N',
      summary: '长期关注摘要。',
    }), 'N', 'OL-0003', 'N 测试')

    const s = store(root)
    const list = await s.list()
    assert.equal(list.diagnostics.length, 0)
    assert.deepEqual(list.items.map((item) => item.id).sort(), ['OL-0001', 'OL-0002', 'OL-0003'])
    const w = list.items.find((item) => item.id === 'OL-0001')
    assert.equal(w?.group, 'W')
    assert.equal(w?.reporter, 'testWorker')
    assert.equal(w?.preview, '需要主对话处理。')
    const n = list.items.find((item) => item.id === 'OL-0003')
    assert.equal(n?.preview, '长期关注摘要。')

    const detail = await s.get('OL-0002')
    assert.equal(detail.group, 'A')
    assert.equal(detail.nextReview, '2026-12-08')
    assert.match(detail.body, /## 决定事项/)
    await assert.rejects(s.get('OL-9999'), NotFoundError)
    await assert.rejects(s.get('bad'), ValidationError)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('open-loops list 跳过坏文件并记录诊断', async () => {
  const root = await tempRoot()
  try {
    await writeLoop(root, loopDoc({ id: 'OL-0001', group: 'C', priority: '中' }), 'C', 'OL-0001', 'C 测试')
    await writeLoop(root, '# 坏文件\n\n## 任务\n\n只有一节。\n', 'C', 'OL-0002', '坏文件')
    const result = await store(root).list()
    assert.deepEqual(result.items.map((item) => item.id), ['OL-0001'])
    assert.equal(result.diagnostics.length, 1)
    assert.match(result.diagnostics[0]?.message ?? '', /OL-0002/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('open-loops create 校验组字段并分配全局 ID', async () => {
  const root = await tempRoot()
  try {
    const s = store(root)
    const c = await s.create({
      group: 'C',
      title: '我的任务',
      summary: '要做。',
      priority: '中',
      tags: ['任意', 'tag'],
      sections: sectionsFor('C'),
    })
    assert.equal(c.id, 'OL-0001')
    assert.equal(c.group, 'C')
    assert.equal(await exists(c.path), true)

    const next = await s.create({
      group: 'C',
      title: '第二个任务',
      summary: '第二个。',
      priority: '低',
      tags: ['任意', 'tag'],
      sections: sectionsFor('C'),
    })
    assert.equal(next.id, 'OL-0002')

    await assert.rejects(
      s.create({
        group: 'A',
        title: '缺 next_review',
        summary: '缺字段。',
        priority: '高',
        tags: ['任意', 'tag'],
        sections: sectionsFor('A'),
      }),
      ValidationError,
    )
    await assert.rejects(
      s.create({
        group: 'W',
        title: '缺 reporter',
        summary: '缺 reporter。',
        priority: '中',
        tags: ['任意', 'tag'],
        sections: sectionsFor('W'),
      }),
      ValidationError,
    )
    await assert.rejects(
      s.create({
        group: 'N',
        title: 'N 不能有 priority',
        summary: 'N。',
        priority: '高',
        tags: ['任意', 'tag'],
        sections: sectionsFor('N'),
      }),
      ValidationError,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('open-loops update 改字段/正文、追加日志并支持改名', async () => {
  const root = await tempRoot()
  try {
    const path = await writeLoop(root, loopDoc({
      id: 'OL-0001',
      group: 'A',
      priority: '中',
      due: '2026-12-10',
      nextReview: '2026-12-08',
    }), 'A', 'OL-0001', 'A 测试')
    const s = store(root)
    const before = await s.get('OL-0001')

    const after = await s.update({
      id: 'OL-0001',
      version: before.version,
      title: 'A 新标题',
      summary: '新摘要。',
      sections: { 决定事项: '新的决定事项。' },
      changeNote: '补充决定事项',
    })
    assert.equal(after.title, 'A 新标题')
    assert.equal(after.summary, '新摘要。')
    assert.match(after.sections['变动记录'] ?? '', /2026-12-04 补充决定事项/)
    assert.equal(await exists(path), false)
    assert.equal(await exists(after.path), true)
    assert.equal(after.updateTime, '2026-12-04')

    await assert.rejects(
      s.update({ id: 'OL-0001', version: after.version, changeNote: '只写说明' }),
      ValidationError,
    )
    await assert.rejects(
      s.update({
        id: 'OL-0001',
        version: 'sha256:0000000000000000',
        summary: '冲突。',
        changeNote: '冲突',
      }),
      ConflictError,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('open-loops review 只追加复核并更新 next_review', async () => {
  const root = await tempRoot()
  try {
    await writeLoop(root, loopDoc({
      id: 'OL-0001',
      group: 'A',
      priority: '中',
      due: '2026-12-10',
      nextReview: '2026-12-08',
    }), 'A', 'OL-0001', 'A 测试')
    const s = store(root)
    const before = await s.get('OL-0001')
    const after = await s.recordReview({
      id: 'OL-0001',
      version: before.version,
      note: '复核过，仍未决定',
      nextReview: '2026-12-09',
    })
    assert.equal(after.nextReview, '2026-12-09')
    assert.match(after.sections['变动记录'] ?? '', /2026-12-04 复核过，仍未决定/)
    assert.equal(after.summary, before.summary)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('open-loops remove 推进 sequence，ID 不复用', async () => {
  const root = await tempRoot()
  try {
    const s = store(root)
    const first = await s.create({
      group: 'C',
      title: '第一个',
      summary: '第一个。',
      priority: '中',
      tags: ['任意', 'tag'],
      sections: sectionsFor('C'),
    })
    const second = await s.create({
      group: 'C',
      title: '第二个',
      summary: '第二个。',
      priority: '中',
      tags: ['任意', 'tag'],
      sections: sectionsFor('C'),
    })
    await s.remove({ id: second.id, version: second.version })
    const third = await s.create({
      group: 'C',
      title: '第三个',
      summary: '第三个。',
      priority: '中',
      tags: ['任意', 'tag'],
      sections: sectionsFor('C'),
    })
    assert.equal(third.id, 'OL-0003')
    assert.equal(await exists(first.path), true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('open-loops move 先建新组再删旧组，不做内容转换', async () => {
  const root = await tempRoot()
  try {
    await writeLoop(root, loopDoc({
      id: 'OL-0001',
      group: 'A',
      priority: '中',
      due: '2026-12-10',
      nextReview: '2026-12-08',
    }), 'A', 'OL-0001', 'A 测试')
    const s = store(root)
    const source = await s.get('OL-0001')
    const targetSections = sectionsFor('C', {
      任务: '目标组自己的任务。',
      下一步: '目标组自己的下一步。',
    })
    const moved = await s.move({
      id: 'OL-0001',
      version: source.version,
      targetGroup: 'C',
      create: {
        title: 'C 新内容',
        summary: 'C 的摘要。',
        priority: '低',
        tags: ['新组', 'tag'],
        sections: targetSections,
      },
    })
    assert.equal(moved.id, 'OL-0001')
    assert.equal(moved.group, 'C')
    assert.equal(moved.title, 'C 新内容')
    assert.equal(await exists(source.path), false)
    assert.equal(await exists(moved.path), true)
    assert.equal(moved.createTime, source.createTime)
    assert.match(moved.sections['任务'] ?? '', /目标组自己的任务/)
    assert.equal(moved.sections['决定事项'], undefined)

    await assert.rejects(
      s.move({
        id: 'OL-0001',
        version: moved.version,
        targetGroup: 'C',
        create: {
          title: '同组',
          summary: '同组。',
          priority: '中',
          tags: ['任意', 'tag'],
          sections: sectionsFor('C'),
        },
      }),
      ValidationError,
    )
    assert.equal(await exists(moved.path), true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('open-loops 读取校验 group 和目录必须一致', async () => {
  const root = await tempRoot()
  try {
    await writeLoop(root, loopDoc({ id: 'OL-0001', group: 'C', priority: '中' }), 'C', 'OL-0001', 'C 测试')
    const path = join(root, 'open-loops', OPEN_LOOP_SPECS.A.folder, 'OL-0001-C 测试.md')
    await writeFixture(path, loopDoc({ id: 'OL-0001', group: 'C', priority: '中' }))
    await assert.rejects(store(root).get('OL-0001'), InvalidDocumentError)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
