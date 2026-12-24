import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ConflictError, NotFoundError } from '../src/host/file-base/errors.ts'
import { KnowledgeStore } from '../src/host/memory/knowledge.ts'
import { ValidationError } from '../src/host/memory/errors.ts'
import { exists, writeFixture } from '../src/host/file-base/core.ts'

const FIXTURE = join(process.cwd(), 'tests/fixtures/project/.lemon')
const MEMORY_ROOT = join(FIXTURE, 'memory')

async function store(): Promise<KnowledgeStore> {
  return new KnowledgeStore(MEMORY_ROOT)
}

const VALID_SECTIONS = [
  '## 概览',
  '',
  '概览正文。',
  '',
  '## 机制和事实',
  '',
  '事实正文。',
  '',
  '## 适用条件',
  '',
  '适用条件。',
  '',
  '## 局限性',
  '',
  '局限性。',
  '',
  '## 依据来源',
  '',
  '- 测试。',
  '',
  '## 修改记录',
  '',
  '- 2026-11-01 建 K1。',
].join('\n')

function doc(title: string, tags = '[编码/API请求, 测试]', extra = '', body = VALID_SECTIONS): string {
  return [
    '---',
    `title: ${title}`,
    `tags: ${tags}`,
    'sources:',
    '  - records/202611/2026-11-01.md',
    'positive_uses: 0',
    'negative_uses: 0',
    'create_time: 2026-11-01',
    'update_time: 2026-11-01',
    ...(extra ? [extra] : []),
    '---',
    '',
    body,
    '',
  ].join('\n')
}

async function tempRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'dsh-memory-knowledge-'))
}

test('knowledge list 默认只看 Items，并支持状态/标签/查询/排序', async () => {
  const s = await store()

  const items = await s.list()
  assert.deepEqual(items.map((item) => item.id), ['K1', 'K2'])
  assert.equal(items[0]?.title, '东财接口单次最多返回100条')
  assert.equal(
    items[0]?.preview,
    '东财接口单次最多返回 100 条，翻页要带上一次的最后一条 ID；适用于 AKShare 的 stock_zh_a_hist 东财源日线；上限可能随版本变化，分钟线未测。',
  )
  assert.equal(items[0]?.views, 0)

  assert.deepEqual((await s.list({ status: 'expired' })).map((item) => item.id), ['K3'])
  assert.deepEqual((await s.list({ status: 'all' })).map((item) => item.id), ['K1', 'K2', 'K3'])
  assert.deepEqual((await s.list({ tag: '编码/API请求' })).map((item) => item.id), ['K1', 'K2'])
  assert.deepEqual((await s.list({ tag: '编码/API请求', status: 'all' })).map((item) => item.id), ['K1', 'K2', 'K3'])
  assert.deepEqual((await s.list({ query: '限流' })).map((item) => item.id), ['K2'])
  assert.deepEqual((await s.list({ status: 'all', minViews: 1 })).map((item) => item.id), [])
  assert.deepEqual((await s.list({ sort: 'update_time', reverse: true })).map((item) => item.id), ['K2', 'K1'])
  assert.deepEqual((await s.list({ limit: 1 })).map((item) => item.id), ['K1'])
})

test('knowledge list 参数校验', async () => {
  const s = await store()
  await assert.rejects(s.list({ status: 'bad' as never }), ValidationError)
  await assert.rejects(s.list({ sort: 'bad' as never }), ValidationError)
  await assert.rejects(s.list({ limit: 0 }), ValidationError)
  await assert.rejects(s.list({ limit: 501 }), ValidationError)
  await assert.rejects(s.list({ minViews: -1 }), ValidationError)
})

test('knowledge get 返回详情，Expired 可读，缺失/非法 id 报错', async () => {
  const s = await store()
  const k1 = await s.get('K1')
  assert.equal(k1.title, '东财接口单次最多返回100条')
  assert.equal(k1.status, 'items')
  assert.equal(k1.views, 0)
  assert.equal('positiveUses' in k1, false)
  assert.equal('negativeUses' in k1, false)
  assert.equal('使用记录' in k1.sections, false)
  assert.match(k1.sections['概览'] ?? '', /最多返回 100 条/)
  assert.match(k1.sections['机制和事实'] ?? '', /最多返回 100 条/)
  assert.match(k1.body, /## 依据来源/)
  assert.doesNotMatch(k1.body, /## 使用记录|\+1（来源/)

  const k3 = await s.get('K3')
  assert.equal(k3.status, 'expired')
  assert.equal(k3.expiredAt, '2026-11-13')

  await assert.rejects(s.get('K9'), NotFoundError)
  await assert.rejects(s.get('bad'), ValidationError)
})

test('knowledge search 默认不含 Expired，includeExpired 后包含', async () => {
  const s = await store()
  assert.deepEqual((await s.search('东财')).map((item) => item.id), ['K1'])
  assert.deepEqual(
    (await s.search('东财', { includeExpired: true })).map((item) => item.id),
    ['K1', 'K3'],
  )
  assert.deepEqual((await s.search('限流', { tag: '编码/API请求' })).map((item) => item.id), ['K2'])
  assert.deepEqual(await s.search('跑通'), [])
  assert.deepEqual((await s.search('东财', { limit: 1 })).map((item) => item.id), ['K1'])
  await assert.rejects(s.search(''), ValidationError)
})

test('knowledge update 修改正文、追加修改记录并按标题改名', async () => {
  const root = await tempRoot()
  try {
    const oldPath = join(root, 'knowledge', 'Items', 'K1-旧标题.md')
    await writeFixture(oldPath, doc('旧标题'))
    const s = new KnowledgeStore(root, () => new Date(2026, 11, 3, 10, 0, 0))
    const before = await s.get('K1')

    const after = await s.update('K1', before.version, {
      title: '新标题',
      tags: ['编码/API请求', '测试', '新词'],
      sections: { 局限性: '并发高时会 429。' },
      changeNote: '收紧局限性并改标题',
    })

    assert.equal(after.title, '新标题')
    assert.equal(after.path, join(root, 'knowledge', 'Items', 'K1-新标题.md'))
    assert.equal(after.meta.update_time, '2026-12-03')
    assert.equal(after.sections['局限性'], '并发高时会 429。')
    assert.match(after.sections['修改记录'] ?? '', /2026-12-03 收紧局限性并改标题/)
    assert.equal(await exists(oldPath), false)

    const reread = await s.get('K1')
    assert.equal(reread.path, after.path)
    assert.equal(reread.sections['局限性'], '并发高时会 429。')
    assert.ok(reread.tags.includes('新词'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('knowledge 对外隐藏历史使用记录，写回时保留原文并清除旧正负向字段', async () => {
  const root = await tempRoot()
  try {
    const oldPath = join(root, 'knowledge', 'Items', 'K1-旧标题.md')
    const legacyBody = VALID_SECTIONS.replace(
      '## 修改记录',
      '## 使用记录\n\n- 2026-11-01 按旧结论操作，跑通。+1（来源为 records/202611/2026-11-01.md）\n\n## 修改记录',
    )
    await writeFixture(oldPath, doc('旧标题', '[编码/API请求, 测试]', '', legacyBody))
    const s = new KnowledgeStore(root, () => new Date(2026, 11, 3, 10, 0, 0))
    const before = await s.get('K1')
    assert.equal('使用记录' in before.sections, false)
    assert.doesNotMatch(before.body, /使用记录|跑通|\+1/)
    assert.deepEqual(await s.search('跑通'), [])

    const after = await s.update('K1', before.version, {
      sections: { 局限性: '新的限制。' },
      changeNote: '收紧限制',
    })
    assert.equal('使用记录' in after.sections, false)
    assert.doesNotMatch(after.body, /使用记录|跑通|\+1/)
    assert.match(after.sections['修改记录'] ?? '', /收紧限制/)

    const raw = await readFile(after.path, 'utf8')
    assert.doesNotMatch(raw, /positive_uses|negative_uses/)
    assert.match(raw, /## 使用记录[\s\S]*跑通。\+1/)
    assert.equal((await s.get('K1')).sections['使用记录'], undefined)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('knowledge update 清空选填节会从正文移除，必填节仍拒绝清空', async () => {
  const root = await tempRoot()
  try {
    const path = join(root, 'knowledge', 'Items', 'K1-旧标题.md')
    const body = VALID_SECTIONS.replace(
      '## 依据来源',
      '## 关联知识\n\n- K2：相关说明。\n\n## 依据来源',
    )
    await writeFixture(path, doc('旧标题', '[编码/API请求, 测试]', '', body))
    const s = new KnowledgeStore(root, () => new Date(2026, 11, 3))
    const before = await s.get('K1')
    assert.ok(before.sections['关联知识'])

    const after = await s.update('K1', before.version, {
      sections: { 关联知识: '' },
      changeNote: '清空关联知识',
    })
    assert.equal(after.sections['关联知识'], undefined)
    assert.ok(!after.body.includes('## 关联知识'))

    await assert.rejects(
      s.update('K1', after.version, { sections: { 局限性: '' }, changeNote: '清空局限性' }),
      ValidationError,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('knowledge update 拒绝无说明修改和版本冲突', async () => {
  const root = await tempRoot()
  try {
    const path = join(root, 'knowledge', 'Items', 'K1-旧标题.md')
    await writeFixture(path, doc('旧标题'))
    const s = new KnowledgeStore(root, () => new Date(2026, 11, 3))
    const before = await s.get('K1')

    await assert.rejects(
      s.update('K1', before.version, { sections: { 局限性: '新的。' } }),
      ValidationError,
    )

    await writeFixture(path, doc('旧标题').replace('事实正文。', '外部改过的事实正文。'))
    await assert.rejects(
      s.update('K1', before.version, {
        sections: { 局限性: '新的。' },
        changeNote: '改局限性',
      }),
      ConflictError,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('knowledge expire 移入 Expired 并写废弃原因', async () => {
  const root = await tempRoot()
  try {
    const itemsPath = join(root, 'knowledge', 'Items', 'K1-旧标题.md')
    await writeFixture(itemsPath, doc('旧标题'))
    const s = new KnowledgeStore(root, () => new Date(2026, 11, 3))
    const before = await s.get('K1')

    const after = await s.expire('K1', before.version, '接口下线')
    assert.equal(after.status, 'expired')
    assert.equal(after.path, join(root, 'knowledge', 'Expired', 'K1-旧标题.md'))
    assert.equal(after.expiredAt, '2026-12-03')
    assert.equal(after.meta.expired_reason, '接口下线')
    assert.match(after.sections['修改记录'] ?? '', /2026-12-03 移入 Expired，原因：接口下线/)
    assert.equal(await exists(itemsPath), false)
    await assert.rejects(s.expire('K1', after.version, '再次废弃'), ValidationError)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('knowledge remove 删除文件并校验版本', async () => {
  const root = await tempRoot()
  try {
    const path = join(root, 'knowledge', 'Items', 'K1-旧标题.md')
    await writeFixture(path, doc('旧标题'))
    const s = new KnowledgeStore(root, () => new Date(2026, 11, 3))
    const before = await s.get('K1')

    await assert.rejects(s.remove('K1', 'sha256:0000000000000000'), ConflictError)
    const result = await s.remove('K1', before.version)
    assert.deepEqual(result, { id: 'K1', path, version: before.version, deleted: true })
    assert.equal(await exists(path), false)
    await assert.rejects(s.get('K1'), NotFoundError)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('knowledge 读取校验：坏文件跳过并记诊断，不影响其它条目', async () => {
  const cases: Array<{ name: string; text: string }> = [
    {
      name: 'K1-Wrong.md',
      text: doc('正确标题'),
    },
    {
      name: 'K1-缺节.md',
      text: doc('缺节', '[编码/API请求, 测试]', '', '## 机制和事实\n\n正文\n'),
    },
    {
      name: 'K1-过期字段.md',
      text: doc('过期字段', '[编码/API请求, 测试]', 'expired_at: 2026-11-02\nexpired_reason: 测试'),
    },
    {
      name: 'K1-标签不足.md',
      text: doc('标签不足', '[只有一个]'),
    },
  ]

  for (const item of cases) {
    const root = await tempRoot()
    try {
      await writeFixture(join(root, 'knowledge', 'Items', item.name), item.text)
      await writeFixture(join(root, 'knowledge', 'Items', 'K9-正常条目.md'), doc('正常条目'))
      const result = await new KnowledgeStore(root).listResult()
      assert.deepEqual(result.items.map((entry) => entry.id), ['K9'])
      assert.equal(result.diagnostics.length, 1)
      assert.ok(result.diagnostics[0]?.path.endsWith(item.name))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
})

test('knowledge 接受任意 tag，不依赖外部词表', async () => {
  const root = await tempRoot()
  try {
    const path = join(root, 'knowledge', 'Items', 'K1-自由标签.md')
    await writeFixture(path, doc('自由标签', '[完全自由/标签, 随便写, with space]'))
    const s = new KnowledgeStore(root, () => new Date(2026, 11, 3))
    const item = await s.get('K1')
    assert.deepEqual(item.tags, ['完全自由/标签', '随便写', 'with space'])

    const updated = await s.update('K1', item.version, {
      tags: ['另一个/路径', '任意 tag'],
      changeNote: '换成任意标签',
    })
    assert.deepEqual(updated.tags, ['另一个/路径', '任意 tag'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('knowledge update 置顶与取消置顶只改元数据，不写修改记录', async () => {
  const root = await tempRoot()
  try {
    const path = join(root, 'knowledge', 'Items', 'K1-旧标题.md')
    await writeFixture(path, doc('旧标题'))
    const s = new KnowledgeStore(root, () => new Date(2026, 11, 3))
    const before = await s.get('K1')

    const pinned = await s.update('K1', before.version, {
      pinned: true,
      pinnedReason: '  动手前先看  ',
    })
    assert.equal(pinned.pinned, true)
    assert.equal(pinned.pinnedReason, '动手前先看')
    assert.equal(pinned.meta.update_time, '2026-11-01')
    assert.equal(pinned.sections['修改记录'], before.sections['修改记录'])
    assert.equal(pinned.path, path)

    const reasonUpdated = await s.update('K1', pinned.version, {
      pinned: true,
      pinnedReason: '换成新理由',
    })
    assert.equal(reasonUpdated.pinnedReason, '换成新理由')
    assert.equal(reasonUpdated.sections['修改记录'], before.sections['修改记录'])

    const unpinned = await s.update('K1', reasonUpdated.version, { pinned: false })
    assert.equal(unpinned.pinned, false)
    assert.equal(unpinned.pinnedReason, undefined)
    assert.equal(Object.hasOwn(unpinned.meta, 'pinned'), false)
    assert.equal(Object.hasOwn(unpinned.meta, 'pinned_reason'), false)
    assert.equal(unpinned.sections['修改记录'], before.sections['修改记录'])

    await assert.rejects(
      s.update('K1', unpinned.version, { pinned: true }),
      ValidationError,
    )
    await assert.rejects(
      s.update('K1', unpinned.version, { pinned: true, pinnedReason: '第一行\n第二行' }),
      ValidationError,
    )
    await assert.rejects(
      s.update('K1', unpinned.version, { pinned: false, pinnedReason: '多余的' }),
      ValidationError,
    )
    await assert.rejects(
      s.update('K1', unpinned.version, { pinnedReason: '没有置顶' }),
      ValidationError,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
