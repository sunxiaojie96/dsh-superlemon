import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ConflictError, InvalidDocumentError, NotFoundError } from '../src/host/file-base/errors.ts'
import { exists, writeFixture } from '../src/host/file-base/core.ts'
import { renderDocument } from '../src/host/file-base/document.ts'
import { ValidationError } from '../src/host/memory/errors.ts'
import { RecordsStore } from '../src/host/memory/records.ts'

interface DocEntry {
  time: string
  title: string
  body: string
}

function recordDoc(options: {
  date: string
  title?: string
  summary?: string
  tags?: string[]
  sessions?: string[]
  entries?: DocEntry[]
}): string {
  const title = options.title ?? '测试日'
  const summary = options.summary ?? '这一天的摘要。'
  const body = [
    `# ${title}`,
    '',
    '## 今日摘要',
    '',
    summary,
    '',
    '## 记录',
    '',
  ]
  for (const entry of options.entries ?? []) {
    body.push(`### ${entry.time} ${entry.title}`, '', entry.body, '')
  }
  return renderDocument(
    {
      title,
      summary,
      date: options.date,
      sessions: options.sessions ?? [],
      tags: options.tags ?? ['工作区/记忆系统', '测试'],
    },
    body.join('\n'),
  )
}

async function tempRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'dsh-memory-records-'))
}

async function writeRecord(root: string, date: string, text: string): Promise<string> {
  const path = join(root, 'records', date.slice(0, 7).replace('-', ''), `${date}.md`)
  await writeFixture(path, text)
  return path
}

function store(root: string): RecordsStore {
  return new RecordsStore(root, () => new Date(2026, 11, 3, 10, 0, 0))
}

test('records list / latest / get 按日期读取并解析条目', async () => {
  const root = await tempRoot()
  try {
    await writeRecord(root, '2026-12-03', recordDoc({
      date: '2026-12-03',
      entries: [{ time: '09:00', title: '第一条', body: '第一段。' }],
    }))
    await writeRecord(root, '2026-11-28', recordDoc({
      date: '2026-11-28',
      title: '旧记录',
      summary: '旧摘要。',
      sessions: ['session-b'],
      entries: [{ time: '21:10', title: '旧条目', body: '旧正文。' }],
    }))
    await writeRecord(root, '2026-11-01', recordDoc({ date: '2026-11-01' }))

    const s = store(root)
    assert.deepEqual((await s.list()).map((item) => item.date), [
      '2026-12-03',
      '2026-11-28',
      '2026-11-01',
    ])
    assert.deepEqual((await s.latest(7)).map((item) => item.date), ['2026-12-03', '2026-11-28'])
    assert.deepEqual((await s.latest(2)).map((item) => item.date), ['2026-12-03'])

    const view = await s.get('2026-12-03')
    assert.equal(view.title, '测试日')
    assert.equal(view.summary, '这一天的摘要。')
    assert.equal(view.entryCount, 1)
    assert.equal(view.entries[0]?.time, '09:00')
    assert.equal(view.entries[0]?.title, '第一条')
    assert.equal(view.entries[0]?.body, '第一段。')
    assert.equal(view.sections['今日摘要'], '这一天的摘要。')

    const now = await s.now()
    assert.equal(now?.date, '2026-12-03')
    await assert.rejects(s.get('2026-12-02'), NotFoundError)
    await assert.rejects(s.get('bad-date'), ValidationError)
    await assert.rejects(s.latest(0), ValidationError)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('records 读取校验：H1、summary、记录小节必须一致', async () => {
  const cases: string[] = [
    recordDoc({ date: '2026-12-03', summary: '摘要。' }).replace(
      '## 今日摘要\n\n摘要。',
      '## 今日摘要\n\n另一个摘要。',
    ),
    recordDoc({ date: '2026-12-03', title: '标题' }).replace('# 标题', '# 别的标题'),
    recordDoc({ date: '2026-12-03' }).replace('## 记录', '## 其它'),
  ]

  for (const text of cases) {
    const root = await tempRoot()
    try {
      await writeRecord(root, '2026-12-03', text)
      await assert.rejects(store(root).get('2026-12-03'), InvalidDocumentError)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
})

test('records create 创建空壳，拒绝重复和未来日期', async () => {
  const root = await tempRoot()
  try {
    const s = store(root)
    const created = await s.create({
      date: '2026-12-03',
      title: '新的一天',
      summary: '新的摘要。',
      tags: ['任意标签', 'with space'],
    })
    assert.equal(created.created, true)
    assert.equal(created.changed, true)
    assert.equal(await exists(created.path), true)

    const view = await s.get('2026-12-03')
    assert.equal(view.title, '新的一天')
    assert.equal(view.summary, '新的摘要。')
    assert.deepEqual(view.tags, ['任意标签', 'with space'])
    assert.equal(view.entries.length, 0)
    assert.equal(view.sections['今日摘要'], '新的摘要。')

    await assert.rejects(
      s.create({ date: '2026-12-03', title: '重复', summary: '重复。', tags: ['测试'] }),
      ConflictError,
    )
    await assert.rejects(
      s.create({ date: '2026-12-04', title: '未来', summary: '未来。', tags: ['测试'] }),
      ValidationError,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('records append 按时间插入、幂等，并校验正文', async () => {
  const root = await tempRoot()
  try {
    const s = store(root)
    await s.create({ date: '2026-12-03', title: '当天', summary: '摘要。', tags: ['测试'] })

    const late = await s.append({
      date: '2026-12-03',
      at: '10:00',
      topic: '上午的结论',
      body: '决定：先做只读。',
    })
    assert.equal(late.entryAt, '10:00')
    assert.equal(late.changed, true)

    const early = await s.append({
      date: '2026-12-03',
      at: '09:00',
      topic: '早上的证据',
      body: '证据：日志显示 429。',
    })
    assert.equal(early.changed, true)

    const duplicated = await s.append({
      date: '2026-12-03',
      at: '10:00',
      topic: '上午的结论',
      body: '决定：先做只读。',
    })
    assert.equal(duplicated.changed, false)

    const view = await s.get('2026-12-03')
    assert.deepEqual(view.entries.map((entry) => entry.time), ['09:00', '10:00'])
    assert.equal(view.entries[0]?.title, '早上的证据')
    assert.equal(view.entries[1]?.title, '上午的结论')

    await assert.rejects(
      s.append({ date: '2026-12-03', at: '09:30', topic: '重复', body: '## 不允许' }),
      ValidationError,
    )
    await assert.rejects(
      s.append({ date: '2026-12-03', at: '11:00', topic: '未来', body: '正文。' }),
      ValidationError,
    )
    await assert.rejects(
      s.append({ date: '2026-12-02', topic: '缺天', body: '正文。' }),
      NotFoundError,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('records edit 修改头部和单条，要求版本并保护时间前缀', async () => {
  const root = await tempRoot()
  try {
    await writeRecord(root, '2026-12-03', recordDoc({
      date: '2026-12-03',
      entries: [{ time: '11:00', title: '旧条目标题', body: '旧正文。' }],
    }))
    const s = store(root)
    const before = await s.get('2026-12-03')

    const after = await s.edit({
      date: '2026-12-03',
      version: before.version,
      title: '新的一天',
      summary: '新摘要。',
      tags: ['新标签', '另一个'],
      entryHeading: '11:00 旧条目标题',
      content: '新正文。',
    })
    assert.equal(after.changed, true)

    const view = await s.get('2026-12-03')
    assert.equal(view.title, '新的一天')
    assert.equal(view.summary, '新摘要。')
    assert.deepEqual(view.tags, ['新标签', '另一个'])
    assert.equal(view.entries[0]?.title, '旧条目标题')
    assert.equal(view.entries[0]?.body, '新正文。')
    assert.equal(view.sections['今日摘要'], '新摘要。')

    const renamed = await s.edit({
      date: '2026-12-03',
      version: view.version,
      entryHeading: '11:00 旧条目标题',
      newHeading: '11:00 新条目标题',
    })
    assert.equal(renamed.changed, true)
    assert.equal((await s.get('2026-12-03')).entries[0]?.title, '新条目标题')

    const current = await s.get('2026-12-03')
    await assert.rejects(
      s.edit({ date: '2026-12-03', version: current.version, entryHeading: '11:00 新条目标题', newHeading: '12:00 改时间' }),
      ValidationError,
    )
    await assert.rejects(
      s.edit({ date: '2026-12-03', version: 'sha256:0000000000000000', summary: '冲突。' }),
      ConflictError,
    )
    const noop = await s.edit({ date: '2026-12-03', version: current.version })
    assert.equal(noop.changed, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('records remove 删除整天并校验版本', async () => {
  const root = await tempRoot()
  try {
    const path = await writeRecord(root, '2026-12-03', recordDoc({ date: '2026-12-03' }))
    const s = store(root)
    const before = await s.get('2026-12-03')

    await assert.rejects(
      s.remove({ date: '2026-12-03', version: 'sha256:0000000000000000' }),
      ConflictError,
    )
    const removed = await s.remove({ date: '2026-12-03', version: before.version })
    assert.deepEqual(removed, {
      date: '2026-12-03',
      path,
      version: before.version,
      deleted: true,
    })
    assert.equal(await exists(path), false)
    await assert.rejects(s.get('2026-12-03'), NotFoundError)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('records removeEntry 只删指定条目，保留其余时间线', async () => {
  const root = await tempRoot()
  try {
    await writeRecord(root, '2026-12-03', recordDoc({
      date: '2026-12-03',
      entries: [
        { time: '09:00', title: '第一条', body: '第一段。' },
        { time: '10:00', title: '第二条', body: '第二段。' },
        { time: '11:00', title: '第三条', body: '第三段。' },
      ],
    }))
    const s = store(root)
    const before = await s.get('2026-12-03')

    await assert.rejects(
      s.removeEntry({
        date: '2026-12-03',
        heading: '10:00 第二条',
        version: 'sha256:0000000000000000',
      }),
      ConflictError,
    )

    const removed = await s.removeEntry({
      date: '2026-12-03',
      heading: '10:00 第二条',
      version: before.version,
    })
    assert.equal(removed.changed, true)

    const view = await s.get('2026-12-03')
    assert.deepEqual(view.entries.map((entry) => entry.title), ['第一条', '第三条'])
    assert.equal(view.sections['今日摘要'], '这一天的摘要。')

    const current = await s.get('2026-12-03')
    await assert.rejects(
      s.removeEntry({
        date: '2026-12-03',
        heading: '10:00 第二条',
        version: current.version,
      }),
      NotFoundError,
    )

    const last = await s.get('2026-12-03')
    await s.removeEntry({
      date: '2026-12-03',
      heading: '11:00 第三条',
      version: last.version,
    })
    await s.removeEntry({
      date: '2026-12-03',
      heading: '09:00 第一条',
      version: (await s.get('2026-12-03')).version,
    })
    const empty = await s.get('2026-12-03')
    assert.equal(empty.entries.length, 0)
    assert.equal(empty.sections['记录'], '')
    assert.equal(empty.sections['今日摘要'], '这一天的摘要。')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('records link / unlink 只改 sessions，并支持幂等', async () => {
  const root = await tempRoot()
  try {
    await writeRecord(root, '2026-12-03', recordDoc({
      date: '2026-12-03',
      sessions: ['session-a'],
    }))
    const s = store(root)
    const before = await s.get('2026-12-03')

    const linked = await s.link({ date: '2026-12-03', session: 'session-b' })
    assert.equal(linked.changed, true)
    assert.deepEqual((await s.get('2026-12-03')).sessions, ['session-a', 'session-b'])

    const duplicate = await s.link({ date: '2026-12-03', session: 'session-b' })
    assert.equal(duplicate.changed, false)

    const unlinked = await s.unlink({ date: '2026-12-03', session: 'session-a' })
    assert.equal(unlinked.changed, true)
    assert.deepEqual((await s.get('2026-12-03')).sessions, ['session-b'])

    const missing = await s.unlink({ date: '2026-12-03', session: 'session-a' })
    assert.equal(missing.changed, false)

    await assert.rejects(
      s.link({ date: '2026-12-03', session: 'session-c', version: before.version }),
      ConflictError,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
