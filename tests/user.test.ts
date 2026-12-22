import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ConflictError, NotFoundError } from '../src/host/file-base/errors.ts'
import { exists } from '../src/host/file-base/core.ts'
import { ValidationError } from '../src/host/memory/errors.ts'
import { UserStore } from '../src/host/memory/user.ts'
import { LemonMemoryService } from '../src/host/lemon-memory-service.ts'

const TODAY = new Date(2026, 11, 4, 10, 0, 0)

async function tempRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'dsh-memory-user-'))
}

function store(root: string): UserStore {
  return new UserStore(root, () => TODAY)
}

const factSections = { 说明: '会写 React 组件和样式。', 来源: '- 2026-12-01 records/202612/2026-12-01.md：他自述。' }
const ruleSections = { 规则: '动手前先对齐方案。', 来源: '- 2026-12-01 records/202612/2026-12-01.md：他明确要求。', 例外: '无。' }
const patternSections = {
  说明: '没 deadline 就往后拖。',
  来源: '- 2026-12-01 records/202612/2026-12-01.md：项目拖了两周。',
  反证: '连续两次没 deadline 也按时完成。',
}

test('user create fact / rule 直接进维度并写 confirmed_at', async () => {
  const root = await tempRoot()
  try {
    const s = store(root)
    const fact = await s.create({
      kind: 'fact',
      dimension: 'capabilities',
      title: '会 React',
      tags: ['任意', 'tag'],
      sources: ['records/202612/2026-12-01.md'],
      sections: factSections,
    })
    assert.equal(fact.id, 'U1')
    assert.equal(fact.status, 'confirmed')
    assert.equal(fact.kind, 'fact')
    assert.equal(fact.dimension, 'capabilities')
    assert.equal(fact.preview, '会写 React 组件和样式。')
    assert.equal(fact.confirmedAt, '2026-12-04')
    assert.equal(await exists(fact.path), true)
    assert.match(fact.body, /## 说明/)
    assert.match(fact.sections['变更记录'] ?? '', /建为 fact/)

    const rule = await s.create({
      kind: 'rule',
      dimension: 'preferences',
      title: '先对齐方案',
      tags: ['任意', 'tag'],
      sources: ['records/202612/2026-12-01.md'],
      sections: ruleSections,
    })
    assert.equal(rule.id, 'U2')
    assert.equal(rule.kind, 'rule')
    assert.match(rule.body, /## 例外/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('user pattern 先进 Hypotheses，补满 3 天自动升 Observed', async () => {
  const root = await tempRoot()
  try {
    const s = store(root)
    const pattern = await s.create({
      kind: 'pattern',
      dimension: 'behavior',
      title: '有 deadline 才做完',
      tags: ['任意', 'tag'],
      sources: ['records/202612/2026-12-01.md'],
      sections: patternSections,
    })
    assert.equal(pattern.status, 'hypothesis')
    assert.equal(pattern.confirmedAt, undefined)
    assert.match(pattern.path, /Hypotheses/)

    const first = await s.addSource({
      id: pattern.id,
      version: pattern.version,
      source: 'records/202612/2026-12-02.md',
    })
    assert.equal(first.status, 'hypothesis')
    assert.equal(first.sourceDays, 2)

    const second = await s.addSource({
      id: pattern.id,
      version: first.version,
      source: 'records/202612/2026-12-03.md',
    })
    assert.equal(second.status, 'observed')
    assert.equal(second.sourceDays, 3)
    assert.match(second.path, /Observed/)
    assert.match(second.sections['验证记录'] ?? '', /来源覆盖 3 天/)
    assert.equal(await exists(pattern.path), false)

    const confirmed = await s.confirm({
      id: second.id,
      version: second.version,
      source: 'records/202612/2026-12-04.md',
      note: '确实如此',
    })
    assert.equal(confirmed.status, 'confirmed')
    assert.equal(confirmed.confirmedAt, '2026-12-04')
    assert.match(confirmed.path, /Behavior/)
    assert.match(confirmed.sections['验证记录'] ?? '', /他确认：确实如此/)
    assert.equal(confirmed.sourceDays, 4)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('user update 改标题/小节并追加变更记录', async () => {
  const root = await tempRoot()
  try {
    const s = store(root)
    const pattern = await s.create({
      kind: 'pattern',
      dimension: 'behavior',
      title: '旧标题',
      tags: ['任意', 'tag'],
      sources: ['records/202612/2026-12-01.md'],
      sections: patternSections,
    })
    const updated = await s.update({
      id: pattern.id,
      version: pattern.version,
      title: '新标题',
      tags: ['新标签', 'tag'],
      sections: { 反证: '新的反证。' },
      changeNote: '更新反证',
    })
    assert.equal(updated.title, '新标题')
    assert.deepEqual(updated.tags, ['新标签', 'tag'])
    assert.match(updated.sections['变更记录'] ?? '', /2026-12-04 更新反证/)
    assert.equal(await exists(pattern.path), false)
    assert.equal(await exists(updated.path), true)

    await assert.rejects(
      s.update({ id: pattern.id, version: updated.version, changeNote: '没有改动' }),
      ValidationError,
    )
    await assert.rejects(
      s.update({
        id: pattern.id,
        version: 'sha256:0000000000000000',
        title: '冲突',
        changeNote: '冲突',
      }),
      ConflictError,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('user update 替换来源会重算日期、保留状态并支持 sourceDate', async () => {
  const root = await tempRoot()
  try {
    const s = store(root)
    const pattern = await s.create({
      kind: 'pattern',
      dimension: 'behavior',
      title: '来源更新测试',
      tags: ['任意', 'tag'],
      sources: ['records/202612/2026-12-01.md'],
      sections: patternSections,
    })
    const updated = await s.update({
      id: pattern.id,
      version: pattern.version,
      sources: ['records/202612/2026-12-02.md'],
      changeNote: '修正来源路径',
    })
    assert.deepEqual(updated.meta.source_dates, {
      'records/202612/2026-12-02.md': '2026-12-02',
    })
    assert.equal(updated.status, 'hypothesis')
    assert.equal(updated.sourceDays, 1)
    assert.match(updated.sections['变更记录'] ?? '', /2026-12-04 修正来源路径/)

    await assert.rejects(
      s.update({
        id: pattern.id,
        version: updated.version,
        sources: ['session-abc'],
        changeNote: '漏了日期',
      }),
      ValidationError,
    )
    const dated = await s.update({
      id: pattern.id,
      version: updated.version,
      sources: ['session-abc'],
      sourceDate: '2026-12-03',
      changeNote: '改为会话来源',
    })
    assert.deepEqual(dated.meta.source_dates, { 'session-abc': '2026-12-03' })
    assert.equal(dated.status, 'hypothesis')

    await assert.rejects(
      s.update({
        id: pattern.id,
        version: dated.version,
        sources: [],
        changeNote: '空来源',
      }),
      ValidationError,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('user expire 进 Expired，保留原因且不可再改', async () => {
  const root = await tempRoot()
  try {
    const s = store(root)
    const fact = await s.create({
      kind: 'fact',
      dimension: 'constraints',
      title: 'ECS 带宽 5Mbps',
      tags: ['任意', 'tag'],
      sources: ['records/202612/2026-12-01.md'],
      sections: factSections,
    })
    const expired = await s.expire({
      id: fact.id,
      version: fact.version,
      reason: '已经换机器。',
    })
    assert.equal(expired.status, 'expired')
    assert.equal(expired.expiredAt, '2026-12-04')
    assert.match(expired.path, /Expired/)
    assert.match(expired.sections['变更记录'] ?? '', /移入 Expired，原因：已经换机器/)
    assert.equal(await exists(fact.path), false)

    await assert.rejects(
      s.update({ id: fact.id, version: expired.version, title: '改', changeNote: '改' }),
      ValidationError,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('user remove 删除文件并校验版本', async () => {
  const root = await tempRoot()
  try {
    const s = store(root)
    const fact = await s.create({
      kind: 'fact',
      dimension: 'capabilities',
      title: '会写 Go',
      tags: ['任意', 'tag'],
      sources: ['records/202612/2026-12-01.md'],
      sections: factSections,
    })
    const result = await s.remove(fact.id, fact.version)
    assert.deepEqual(result, {
      id: fact.id,
      path: fact.path,
      version: fact.version,
      deleted: true,
    })
    assert.equal(await exists(fact.path), false)
    await assert.rejects(s.get(fact.id), NotFoundError)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('service removeEntry 删除用户认知并把 module 映射为 userCognition', async () => {
  const root = await tempRoot()
  try {
    const s = store(root)
    const fact = await s.create({
      kind: 'fact',
      dimension: 'capabilities',
      title: '会写 Rust',
      tags: ['任意', 'tag'],
      sources: ['records/202612/2026-12-01.md'],
      sections: factSections,
    })
    const service = Object.create(LemonMemoryService.prototype) as Record<string, unknown>
    service.status = async () => ({ ok: true, workspace: null, memoryRoot: root })
    const result = await (service.remove as (path: string, version: string) => Promise<unknown>)(fact.path, fact.version)
    assert.deepEqual(result, {
      module: 'userCognition',
      id: fact.id,
      path: fact.path,
      version: fact.version,
      deleted: true,
    })
    assert.equal(await exists(fact.path), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('user 创建和补来源的边界校验', async () => {
  const root = await tempRoot()
  try {
    const s = store(root)
    await assert.rejects(
      s.create({
        kind: 'pattern',
        dimension: 'behavior',
        title: '两条来源',
        tags: ['任意', 'tag'],
        sources: ['records/202612/2026-12-01.md', 'records/202612/2026-12-02.md'],
        sections: patternSections,
      }),
      ValidationError,
    )
    await assert.rejects(
      s.create({
        kind: 'fact',
        dimension: 'capabilities',
        title: '缺来源日期',
        tags: ['任意', 'tag'],
        sources: ['session-abc'],
        sections: factSections,
      }),
      ValidationError,
    )
    await assert.rejects(
      s.create({
        kind: 'fact',
        dimension: 'capabilities',
        title: '缺小节',
        tags: ['任意', 'tag'],
        sources: ['records/202612/2026-12-01.md'],
        sections: { 说明: '只有说明。' },
      }),
      ValidationError,
    )
    await assert.rejects(
      s.create({
        kind: 'fact',
        dimension: 'capabilities',
        title: '标签太少',
        tags: ['一个'],
        sources: ['records/202612/2026-12-01.md'],
        sections: factSections,
      }),
      ValidationError,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('user list / get 跨维度和队列读取，未知 ID 报 NotFound', async () => {
  const root = await tempRoot()
  try {
    const s = store(root)
    const fact = await s.create({
      kind: 'fact',
      dimension: 'capabilities',
      title: '会 TypeScript',
      tags: ['任意', 'tag'],
      sources: ['records/202612/2026-12-01.md'],
      sections: factSections,
    })
    const pattern = await s.create({
      kind: 'pattern',
      dimension: 'behavior',
      title: '先查证据',
      tags: ['任意', 'tag'],
      sources: ['records/202612/2026-12-01.md'],
      sections: patternSections,
    })
    const list = await s.list()
    assert.equal(list.diagnostics.length, 0)
    assert.deepEqual(list.items.map((item) => item.id), [fact.id, pattern.id])
    const detail = await s.get(pattern.id)
    assert.equal(detail.status, 'hypothesis')
    await assert.rejects(s.get('U999'), NotFoundError)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
