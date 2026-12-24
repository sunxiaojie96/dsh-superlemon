import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ConflictError, NotFoundError } from '../src/host/file-base/errors.ts'
import { ExperienceStore } from '../src/host/memory/experience.ts'
import { ValidationError } from '../src/host/memory/errors.ts'
import { exists, writeFixture } from '../src/host/file-base/core.ts'

const FIXTURE = join(process.cwd(), 'tests/fixtures/project/.lemon')
const MEMORY_ROOT = join(FIXTURE, 'memory')

async function store(): Promise<ExperienceStore> {
  return new ExperienceStore(MEMORY_ROOT)
}

const VALID_SECTIONS = [
  '## 概览',
  '',
  '概览正文。',
  '',
  '## 经验',
  '',
  '经验正文。',
  '',
  '## 适用范围',
  '',
  '适用范围。',
  '',
  '## 限制',
  '',
  '限制。',
  '',
  '## 变更记录',
  '',
  '- 2026-11-01 建为 E1（Active）。',
].join('\n')

function doc(
  title: string,
  extra = '',
  body = VALID_SECTIONS,
  tags = '[编码/API请求, 测试]',
): string {
  return [
    '---',
    `title: ${title}`,
    `tags: ${tags}`,
    'sources:',
    '  - records/202611/2026-11-01.md',
    'create_time: 2026-11-01',
    'update_time: 2026-11-01',
    'last_verified: 2026-11-01',
    ...(extra ? [extra] : []),
    '---',
    '',
    body,
    '',
  ].join('\n')
}

async function tempRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'dsh-memory-experience-'))
}

test('experience list 默认 active，支持状态/标签/查询/排序', async () => {
  const s = await store()

  const active = await s.list()
  assert.deepEqual(active.map((item) => item.id), ['E1', 'E2'])
  assert.equal(
    active[0]?.preview,
    '限流 API 把并发压到 2 左右，遇到 429 用指数退避重试；适用于短连接、按时间窗限流的 HTTP 接口；只在单个接口验证过，长连接和流式接口不适用。',
  )

  assert.deepEqual((await s.list({ status: 'active' })).map((item) => item.id), ['E1', 'E2'])
  assert.deepEqual((await s.list({ status: 'expired' })).map((item) => item.id), ['E3'])
  assert.deepEqual(
    (await s.list({ status: 'all' })).map((item) => item.id).sort(),
    ['E1', 'E2', 'E3'],
  )
  assert.equal((await s.list({ sort: 'update_time', reverse: true }))[0]?.id, 'E2')
  assert.equal((await s.list({ sort: 'id', reverse: true }))[0]?.id, 'E2')
  assert.deepEqual((await s.list({ limit: 1 })).map((item) => item.id), ['E1'])
  assert.deepEqual((await s.list({ query: '分批' })).map((item) => item.id), ['E2'])
  assert.deepEqual((await s.list({ tag: '编码/API请求' })).map((item) => item.id), ['E1'])
})

test('experience list 参数校验', async () => {
  const s = await store()
  await assert.rejects(s.list({ status: 'bad' as never }), ValidationError)
  await assert.rejects(s.list({ sort: 'bad' as never }), ValidationError)
  await assert.rejects(s.list({ limit: 0 }), ValidationError)
})

test('experience get 返回状态，Expired 可读', async () => {
  const s = await store()
  const e1 = await s.get('E1')
  assert.equal(e1.status, 'active')
  assert.equal(e1.views, 0)
  assert.equal(e1.meta.uses, undefined)
  assert.equal(e1.meta.negative_uses, undefined)
  assert.match(e1.sections['概览'] ?? '', /并发压到 2/)
  assert.match(e1.sections['经验'] ?? '', /并发压到 2/)

  const e2 = await s.get('E2')
  assert.equal(e2.status, 'active')

  const e3 = await s.get('E3')
  assert.equal(e3.status, 'expired')
  assert.equal(e3.expiredAt, '2026-11-05')

  await assert.rejects(s.get('E9'), NotFoundError)
  await assert.rejects(s.get('bad'), ValidationError)
})

test('experience search 默认不含 Expired', async () => {
  const s = await store()
  assert.deepEqual((await s.search('接口')).map((item) => item.id), ['E1'])
  assert.deepEqual(
    (await s.search('接口', { includeExpired: true })).map((item) => item.id),
    ['E1', 'E3'],
  )
  assert.deepEqual((await s.search('批量', { tag: '编码/并发' })).map((item) => item.id), ['E2'])
  assert.deepEqual((await s.search('接口', { limit: 1 })).map((item) => item.id), ['E1'])
  await assert.rejects(s.search(''), ValidationError)
})

test('experience update 原地修改，不重置任何状态', async () => {
  const root = await tempRoot()
  try {
    const path = join(root, 'experience', 'Active', 'E1-旧结论.md')
    await writeFixture(path, doc('旧结论'))
    const s = new ExperienceStore(root, () => new Date(2026, 11, 3, 10, 0, 0))
    const before = await s.get('E1')

    const after = await s.update('E1', before.version, {
      sections: { 限制: '长连接不适用。' },
      changeNote: '补长连接限制',
    })

    assert.equal(after.status, 'active')
    assert.equal(after.path, path)
    assert.equal(after.lastVerified, '2026-12-03')
    assert.equal(after.sections['限制'], '长连接不适用。')
    assert.match(after.sections['变更记录'] ?? '', /2026-12-03 补长连接限制/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('experience update 改结论也不换目录、不重置', async () => {
  const root = await tempRoot()
  try {
    const path = join(root, 'experience', 'Active', 'E1-旧结论.md')
    await writeFixture(path, doc('旧结论'))
    const s = new ExperienceStore(root, () => new Date(2026, 11, 3))
    const before = await s.get('E1')

    const after = await s.update('E1', before.version, {
      sections: { 经验: '新结论正文。' },
      changeNote: '改结论',
    })

    assert.equal(after.status, 'active')
    assert.equal(after.path, path)
    assert.equal(await exists(path), true)
    assert.match(after.sections['变更记录'] ?? '', /2026-12-03 改结论/)
    assert.doesNotMatch(after.sections['变更记录'] ?? '', /重置|Candidates|Validated/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('experience update 拒绝无说明修改和版本冲突', async () => {
  const root = await tempRoot()
  try {
    const path = join(root, 'experience', 'Active', 'E1-旧结论.md')
    await writeFixture(path, doc('旧结论'))
    const s = new ExperienceStore(root, () => new Date(2026, 11, 3))
    const before = await s.get('E1')

    await assert.rejects(
      s.update('E1', before.version, { sections: { 限制: '新的限制。' } }),
      ValidationError,
    )

    await writeFixture(path, doc('旧结论').replace('经验正文。', '外部改过的经验正文。'))
    await assert.rejects(
      s.update('E1', before.version, {
        sections: { 限制: '新的限制。' },
        changeNote: '改限制',
      }),
      ConflictError,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('experience create 直接进 Active，不写旧计数', async () => {
  const root = await tempRoot()
  try {
    const s = new ExperienceStore(root, () => new Date(2026, 11, 3))
    const created = await s.create({
      title: '新结论',
      tags: ['编码/测试', '新条目'],
      sources: ['records/202612/2026-12-03.md'],
      sections: {
        概览: '概览。',
        经验: '经验。',
        适用范围: '适用范围。',
        限制: '限制。',
      },
    })

    assert.equal(created.id, 'E1')
    assert.equal(created.status, 'active')
    assert.equal(created.path, join(root, 'experience', 'Active', 'E1-新结论.md'))
    assert.equal(created.meta.uses, undefined)
    assert.equal(created.meta.negative_uses, undefined)
    assert.equal(created.views, 0)
    assert.equal(created.meta.validated_at, undefined)
    assert.match(created.sections['变更记录'] ?? '', /建为 E1（Active）/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('experience expire 移入 Expired 并支持 supersededBy', async () => {
  const root = await tempRoot()
  try {
    const activePath = join(root, 'experience', 'Active', 'E1-旧结论.md')
    await writeFixture(activePath, doc('旧结论'))
    const s = new ExperienceStore(root, () => new Date(2026, 11, 3))
    const before = await s.get('E1')

    const after = await s.expire('E1', before.version, '被新经验替代', 'E9')
    assert.equal(after.status, 'expired')
    assert.equal(after.path, join(root, 'experience', 'Expired', 'E1-旧结论.md'))
    assert.equal(after.expiredAt, '2026-12-03')
    assert.equal(after.meta.expired_reason, '被新经验替代')
    assert.equal(after.meta.superseded_by, 'E9')
    assert.match(after.sections['变更记录'] ?? '', /2026-12-03 移入 Expired，原因：被新经验替代/)
    assert.equal(await exists(activePath), false)
    await assert.rejects(s.expire('E1', after.version, '再次废弃'), ValidationError)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('experience remove 删除文件并校验版本', async () => {
  const root = await tempRoot()
  try {
    const path = join(root, 'experience', 'Active', 'E1-旧结论.md')
    await writeFixture(path, doc('旧结论'))
    const s = new ExperienceStore(root, () => new Date(2026, 11, 3))
    const before = await s.get('E1')

    await assert.rejects(s.remove('E1', 'sha256:0000000000000000'), ConflictError)
    const result = await s.remove('E1', before.version)
    assert.deepEqual(result, { id: 'E1', path, version: before.version, deleted: true })
    assert.equal(await exists(path), false)
    await assert.rejects(s.get('E1'), NotFoundError)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('experience 读取校验：坏文件跳过并记诊断，不影响其它条目', async () => {
  const cases: Array<{ folder: string; name: string; text: string }> = [
    {
      folder: 'Expired',
      name: 'E1-缺过期时间.md',
      text: doc('缺过期时间'),
    },
    {
      folder: 'Active',
      name: 'E1-正常条目带过期时间.md',
      text: doc('正常条目带过期时间', 'expired_at: 2026-11-02'),
    },
    {
      folder: 'Active',
      name: 'E1-正常条目带替代.md',
      text: doc('正常条目带替代', 'superseded_by: E2'),
    },
    {
      folder: 'Active',
      name: 'E1-残留使用记录.md',
      text: doc(
        '残留使用记录',
        '',
        [
          '## 概览',
          '',
          '概览。',
          '',
          '## 经验',
          '',
          '经验。',
          '',
          '## 适用范围',
          '',
          '适用范围。',
          '',
          '## 限制',
          '',
          '限制。',
          '',
          '## 使用记录',
          '',
          '- 2026-11-01 +1。',
          '',
          '## 变更记录',
          '',
          '- 2026-11-01 建为 E1（Active）。',
        ].join('\n'),
      ),
    },
    {
      folder: 'Active',
      name: 'E1-缺正文节.md',
      text: doc('缺正文节', '', '## 经验\n\n只有经验。'),
    },
    {
      folder: 'Active',
      name: 'E1-标签不足.md',
      text: doc('标签不足', '', VALID_SECTIONS, '[只有一个]'),
    },
  ]

  for (const item of cases) {
    const root = await tempRoot()
    try {
      await writeFixture(join(root, 'experience', item.folder, item.name), item.text)
      await writeFixture(
        join(root, 'experience', 'Active', 'E9-正常条目.md'),
        doc('正常条目'),
      )
      const result = await new ExperienceStore(root).listResult({ status: 'all' })
      assert.deepEqual(result.items.map((entry) => entry.id), ['E9'])
      assert.equal(result.diagnostics.length, 1)
      assert.ok(result.diagnostics[0]?.path.endsWith(item.name))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
})

test('experience 接受任意 tag，不依赖外部词表', async () => {
  const root = await tempRoot()
  try {
    const path = join(root, 'experience', 'Active', 'E1-自由标签.md')
    await writeFixture(path, doc('自由标签', '', VALID_SECTIONS, '[完全自由/标签, 随便写, with space]'))
    const s = new ExperienceStore(root, () => new Date(2026, 11, 3))
    const item = await s.get('E1')
    assert.deepEqual(item.tags, ['完全自由/标签', '随便写', 'with space'])

    const updated = await s.update('E1', item.version, {
      tags: ['另一个/路径', '任意 tag'],
      changeNote: '换成任意标签',
    })
    assert.deepEqual(updated.tags, ['另一个/路径', '任意 tag'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('experience update 置顶与取消置顶只改元数据，不写变更记录', async () => {
  const root = await tempRoot()
  try {
    const path = join(root, 'experience', 'Active', 'E1-旧结论.md')
    await writeFixture(path, doc('旧结论'))
    const s = new ExperienceStore(root, () => new Date(2026, 11, 3))
    const before = await s.get('E1')

    const pinned = await s.update('E1', before.version, {
      pinned: true,
      pinnedReason: '  每次写代码前看  ',
    })
    assert.equal(pinned.pinned, true)
    assert.equal(pinned.pinnedReason, '每次写代码前看')
    assert.equal(pinned.meta.update_time, '2026-11-01')
    assert.equal(pinned.lastVerified, '2026-11-01')
    assert.equal(pinned.sections['变更记录'], before.sections['变更记录'])
    assert.equal(pinned.path, path)

    const reasonUpdated = await s.update('E1', pinned.version, {
      pinned: true,
      pinnedReason: '换成新理由',
    })
    assert.equal(reasonUpdated.pinnedReason, '换成新理由')
    assert.equal(reasonUpdated.sections['变更记录'], before.sections['变更记录'])

    const unpinned = await s.update('E1', reasonUpdated.version, { pinned: false })
    assert.equal(unpinned.pinned, false)
    assert.equal(unpinned.pinnedReason, undefined)
    assert.equal(Object.hasOwn(unpinned.meta, 'pinned'), false)
    assert.equal(Object.hasOwn(unpinned.meta, 'pinned_reason'), false)
    assert.equal(unpinned.sections['变更记录'], before.sections['变更记录'])

    await assert.rejects(
      s.update('E1', unpinned.version, { pinned: true }),
      ValidationError,
    )
    await assert.rejects(
      s.update('E1', unpinned.version, { pinned: true, pinnedReason: '第一行\n第二行' }),
      ValidationError,
    )
    await assert.rejects(
      s.update('E1', unpinned.version, { pinned: false, pinnedReason: '多余的' }),
      ValidationError,
    )
    await assert.rejects(
      s.update('E1', unpinned.version, { pinnedReason: '没有置顶' }),
      ValidationError,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
