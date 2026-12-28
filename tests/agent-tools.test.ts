import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { exists } from '../src/host/file-base/core.ts'
import { MEMORY_TOOLS } from '../src/host/agent/tools.ts'
import { OPEN_LOOP_TOOLS } from '../src/host/agent/open-loops-tools.ts'
import { MEMORY_POLICY, MEMORY_READ_POLICY, memoryPolicyForAgent, memoryPolicyForMode } from '../src/host/agent/prompt.ts'
import { WORKER_MEMORY_READ_POLICY } from '../src/host/prompts.ts'
import { findMemoryRoot, hasMemorySync } from '../src/host/agent/workspace.ts'
import type { DshToolDefinition, DshToolRunContext } from '../src/host/agent/contracts.ts'
import { markLemonWorker } from '../src/host/worker/marker.ts'

async function tempProject(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-superlemon-agent-'))
  await mkdir(join(root, '.lemon', 'memory'), { recursive: true })
  return root
}

function tool(name: string): DshToolDefinition {
  const found = MEMORY_TOOLS.find((item) => item.name === name)
  assert.ok(found, `缺少工具 ${name}`)
  return found
}

function context(project: string): DshToolRunContext {
  return {
    agent: { session: { header: { cwd: project } } },
    signal: new AbortController().signal,
  }
}

test('agent workspace 能从子目录向上找到记忆库', async () => {
  const project = await tempProject()
  try {
    const nested = join(project, 'src', 'deep')
    await mkdir(nested, { recursive: true })
    assert.equal(await findMemoryRoot(nested), join(project, '.lemon', 'memory'))
    assert.equal(hasMemorySync(nested), true)
    assert.match(MEMORY_POLICY, /记忆库与自动化能力/)
  } finally {
    await rm(project, { recursive: true, force: true })
  }
})

test('agent 工具能记录、搜索、创建、读取和修改记忆', async () => {
  const project = await tempProject()
  const exec = context(project)
  try {
    const recorded = String(
      await tool('lemon_memory_record').execute(
        { title: '测试记录', body: '走通记录链路。', date: '2026-01-02', at: '09:30' },
        exec,
      ),
    )
    assert.match(recorded, /已记录到 2026-01-02 09:30/)
    assert.doesNotMatch(recorded, /path:|\.lemon|\.md\b/)
    assert.equal(
      await exists(join(project, '.lemon', 'memory', 'records', '202601', '2026-01-02.md')),
      true,
    )

    const foundRecord = String(
      await tool('lemon_memory_search').execute(
        { module: 'records', query: '测试记录' },
        exec,
      ),
    )
    assert.match(foundRecord, /2026-01-02/)

    const multiRecord = String(
      await tool('lemon_memory_search').execute(
        { module: 'records', query: '测试记录,链路' },
        exec,
      ),
    )
    assert.match(multiRecord, /2026-01-02/)

    const createdKnowledge = String(
      await tool('lemon_memory_create').execute(
        {
          module: 'knowledge',
          title: '测试知识',
          tags: ['测试', '知识'],
          sources: ['records/202601/2026-01-02.md'],
          sections: [
            { name: '概览', text: '这是一条测试知识，仅用于测试。' },
            { name: '机制和事实', text: '这是一条测试知识。' },
            { name: '适用条件', text: '测试环境。' },
            { name: '局限性', text: '仅用于测试。' },
            { name: '依据来源', text: '- records/202601/2026-01-02.md' },
          ],
        },
        exec,
      ),
    )
    assert.match(createdKnowledge, /\[K1\]/)
    assert.doesNotMatch(createdKnowledge, /path:|\.lemon|\.md\b/)

    const multiKnowledge = String(
      await tool('lemon_memory_search').execute(
        { module: 'knowledge', query: '测试,知识' },
        exec,
      ),
    )
    assert.match(multiKnowledge, /\[K1\]/)

    const detail = String(await tool('lemon_memory_get').execute({ id: 'K1' }, exec))
    assert.match(detail, /## 机制和事实/)
    const version = /version: (\S+)/.exec(detail)?.[1]
    assert.ok(version, '详情里应该有 version')

    const updated = String(
      await tool('lemon_memory_update').execute(
        {
          id: 'K1',
          version,
          title: '测试知识（改）',
          changeNote: '测试修改',
          sections: [{ name: '局限性', text: '仅用于测试，已更新。' }],
        },
        exec,
      ),
    )
    assert.match(updated, /测试知识（改）/)
    assert.match(updated, /新 version/)
    assert.doesNotMatch(updated, /path:|\.lemon|\.md\b/)

    const createdExperience = String(
      await tool('lemon_memory_create').execute(
        {
          module: 'experience',
          title: '测试经验',
          tags: ['测试', '经验'],
          sources: ['records/202601/2026-01-02.md'],
          sections: [
            { name: '概览', text: '改动前先写测试，仅用于有明确输入输出的场景。' },
            { name: '经验', text: '先写测试再改实现。' },
            { name: '适用范围', text: '有明确输入输出的改动。' },
            { name: '限制', text: '探索性任务不适用。' },
          ],
        },
        exec,
      ),
    )
    assert.match(createdExperience, /\[E1\]/)
    assert.doesNotMatch(createdExperience, /path:|\.lemon|\.md\b/)
    const experienceDetail = String(await tool('lemon_memory_get').execute({ id: 'E1' }, exec))
    assert.match(experienceDetail, /## 经验/)
    assert.match(experienceDetail, /status: active/)

    const createdUser = String(
      await tool('lemon_memory_create').execute(
        {
          module: 'user',
          kind: 'rule',
          dimension: 'preferences',
          title: '测试规则',
          tags: ['测试', '规则'],
          sources: ['records/202601/2026-01-02.md'],
          sections: [
            { name: '规则', text: '测试时先对齐方案。' },
            { name: '来源', text: '- records/202601/2026-01-02.md' },
          ],
        },
        exec,
      ),
    )
    assert.match(createdUser, /\[U1\]/)
    assert.doesNotMatch(createdUser, /path:|\.lemon|\.md\b/)
    const multiUser = String(
      await tool('lemon_memory_search').execute(
        { module: 'user', query: '规则 测试' },
        exec,
      ),
    )
    assert.match(multiUser, /\[U1\]/)
    const userDetail = String(await tool('lemon_memory_get').execute({ id: 'U1' }, exec))
    assert.match(userDetail, /kind: rule/)
    assert.match(userDetail, /dimension: preferences/)

    const versionOf = async (id: string): Promise<string> => {
      const detail = String(await tool('lemon_memory_get').execute({ id }, exec))
      const version = /version: (\S+)/.exec(detail)?.[1]
      assert.ok(version, `详情里应该有 ${id} 的 version`)
      return version
    }

    for (const id of ['K1', 'E1', 'U1']) {
      const version = await versionOf(id)
      const updatedSources = String(
        await tool('lemon_memory_update').execute(
          {
            id,
            version,
            sources: ['records/202601/2026-01-03.md'],
            changeNote: '修正来源',
          },
          exec,
        ),
      )
      assert.match(updatedSources, /新 version/)
      assert.doesNotMatch(updatedSources, /path:|\.lemon|\.md\b/)
      const detail = String(await tool('lemon_memory_get').execute({ id }, exec))
      assert.match(detail, /sources: records\/202601\/2026-01-03\.md/)
    }

    await assert.rejects(
      tool('lemon_memory_update').execute(
        {
          id: 'U1',
          version: await versionOf('U1'),
          sources: [],
          changeNote: '空来源应拒绝',
        },
        exec,
      ),
      /至少一条/,
    )
  } finally {
    await rm(project, { recursive: true, force: true })
  }
})

test('长小节分段续读：首次给出总字数和 offset，续读补全剩余内容', async () => {
  const project = await tempProject()
  const exec = context(project)
  try {
    const longText = `${'甲'.repeat(4100)}中段标记${'乙'.repeat(1400)}`
    const total = longText.length
    const created = String(
      await tool('lemon_memory_create').execute(
        {
          module: 'knowledge',
          title: '长小节测试',
          tags: ['测试', '长文'],
          sources: ['records/202601/2026-01-02.md'],
          sections: [
            { name: '概览', text: '短概览。' },
            { name: '机制和事实', text: longText },
            { name: '适用条件', text: '测试环境。' },
            { name: '局限性', text: '仅测试。' },
            { name: '依据来源', text: '- records/202601/2026-01-02.md' },
          ],
        },
        exec,
      ),
    )
    assert.match(created, /\[K1\]/)

    const first = String(await tool('lemon_memory_get').execute({ id: 'K1' }, exec))
    assert.match(first, /## 概览\n\n短概览。/)
    assert.ok(first.includes(longText.slice(0, 4000)), '首次应显示长小节前 4000 字')
    assert.ok(!first.includes('中段标记'), '首次不应显示 4000 字之后的内容')
    assert.match(first, new RegExp(`本节共 ${total} 字，已显示第 1–4000 字，传 offset=4000 继续读`))

    // 续读只补长小节的后续部分，不再重复第一次已完整显示的短小节。
    const second = String(await tool('lemon_memory_get').execute({ id: 'K1', offset: 4000 }, exec))
    assert.match(second, /^\[K1\]/)
    assert.match(second, /前 4000 字已略，从第 4001 字开始/)
    assert.ok(second.includes(longText.slice(4000)), '续读应包含 4000 字之后的全部内容')
    assert.ok(second.endsWith(longText.slice(4000)), '续读到最后应是剩余正文')
    assert.ok(!second.includes('## 概览'), '续读不应重复已完整显示的短小节')
    assert.doesNotMatch(second, /继续读/)

    // offset 越界时明确告知没有更多内容，而不是悄悄返回空。
    const past = String(await tool('lemon_memory_get').execute({ id: 'K1', offset: total + 100 }, exec))
    assert.match(past, new RegExp(`本节共 ${total} 字，没有更多内容`))
    await assert.rejects(
      tool('lemon_memory_get').execute({ id: 'K1', offset: -1 }, exec),
      /INVALID_ARGUMENT/,
    )
  } finally {
    await rm(project, { recursive: true, force: true })
  }
})

test('agent 工具跨模块搜索、正文匹配与 records 日期前缀', async () => {
  const project = await tempProject()
  const exec = context(project)
  try {
    await tool('lemon_memory_create').execute(
      {
        module: 'knowledge',
        title: '跨模块知识',
        tags: ['检索', '测试'],
        sources: ['records/202601/2026-01-02.md'],
        sections: [
          { name: '概览', text: '用于跨模块搜索测试。' },
          { name: '机制和事实', text: '正文里有独特词蓝鲸。' },
          { name: '适用条件', text: '测试环境。' },
          { name: '局限性', text: '仅测试。' },
          { name: '依据来源', text: '- records/202601/2026-01-02.md' },
        ],
      },
      exec,
    )
    await tool('lemon_memory_create').execute(
      {
        module: 'experience',
        title: '跨模块经验',
        tags: ['检索', '测试'],
        sources: ['records/202601/2026-01-02.md'],
        sections: [
          { name: '概览', text: '用于跨模块搜索测试。' },
          { name: '经验', text: '正文里有独特词蓝鲸。' },
          { name: '适用范围', text: '测试环境。' },
          { name: '限制', text: '仅测试。' },
        ],
      },
      exec,
    )
    await tool('lemon_memory_record').execute(
      { title: '第一天', body: '记录正文一。', date: '2026-01-02', at: '09:00' },
      exec,
    )
    await tool('lemon_memory_record').execute(
      { title: '第二天', body: '记录正文二。', date: '2026-01-03', at: '09:00' },
      exec,
    )

    const cross = String(
      await tool('lemon_memory_search').execute({ query: '蓝鲸' }, exec),
    )
    assert.match(cross, /\[K1\]/)
    assert.match(cross, /\[E1\]/)
    assert.match(cross, /knowledge/)
    assert.match(cross, /K=知识/)
    assert.match(cross, /lemon_memory_get/)

    const partial = String(
      await tool('lemon_memory_search').execute({ query: '蓝鲸 量子' }, exec),
    )
    assert.match(partial, /\[K1\]/)
    assert.match(partial, /\[E1\]/)
    assert.match(partial, /蓝鲸/)

    const onlyKnowledge = String(
      await tool('lemon_memory_search').execute({ module: 'knowledge', query: '蓝鲸' }, exec),
    )
    assert.match(onlyKnowledge, /\[K1\]/)
    assert.doesNotMatch(onlyKnowledge, /\[E1\]/)

    const january = String(
      await tool('lemon_memory_search').execute(
        { module: 'records', query: '记录', status: '2026-01' },
        exec,
      ),
    )
    assert.match(january, /2026-01-02/)
    assert.match(january, /2026-01-03/)

    await assert.rejects(
      tool('lemon_memory_search').execute({}, exec),
      /INVALID_ARGUMENT: query/,
    )
    await assert.rejects(
      tool('lemon_memory_search').execute({ module: 'nope', query: '蓝鲸' }, exec),
      /INVALID_ARGUMENT/,
    )
  } finally {
    await rm(project, { recursive: true, force: true })
  }
})

test('agent 工具能列出各模块全部摘要并分页', async () => {
  const project = await tempProject()
  const exec = context(project)
  try {
    const create = async (module: 'knowledge' | 'experience', title: string): Promise<void> => {
      const sections = module === 'knowledge'
        ? [
            { name: '概览', text: '列表测试。' },
            { name: '机制和事实', text: '列表测试。' },
            { name: '适用条件', text: '列表测试。' },
            { name: '局限性', text: '列表测试。' },
            { name: '依据来源', text: '- 列表测试。' },
          ]
        : [
            { name: '概览', text: '列表测试。' },
            { name: '经验', text: '列表测试。' },
            { name: '适用范围', text: '列表测试。' },
            { name: '限制', text: '列表测试。' },
          ]
      await tool('lemon_memory_create').execute(
        {
          module,
          title,
          tags: ['列表', '测试'],
          sources: ['records/202601/2026-01-02.md'],
          sections,
        },
        exec,
      )
    }
    const versionOf = async (id: string): Promise<string> => {
      const detail = String(await tool('lemon_memory_get').execute({ id }, exec))
      const version = /version: (\S+)/.exec(detail)?.[1]
      assert.ok(version, `详情里应该有 ${id} 的 version`)
      return version
    }

    await create('knowledge', '第一条知识')
    await create('knowledge', '第二条知识')
    await tool('lemon_memory_expire').execute(
      { id: 'K2', version: await versionOf('K2'), reason: '列表测试' },
      exec,
    )
    await create('experience', '第一条经验')

    await tool('lemon_memory_create').execute(
      {
        module: 'user',
        kind: 'rule',
        dimension: 'preferences',
        title: '用户规则',
        tags: ['列表', '用户'],
        sources: ['records/202601/2026-01-02.md'],
        sections: [
          { name: '规则', text: '用户规则。' },
          { name: '来源', text: '- 列表测试。' },
        ],
      },
      exec,
    )
    await tool('lemon_memory_create').execute(
      {
        module: 'user',
        kind: 'pattern',
        dimension: 'behavior',
        title: '用户行为观察',
        tags: ['列表', '用户'],
        sources: ['records/202601/2026-01-02.md'],
        sections: [
          { name: '说明', text: '用户行为观察。' },
          { name: '来源', text: '- 列表测试。' },
          { name: '反证', text: '- 暂未观察到反证。' },
        ],
      },
      exec,
    )
    await tool('lemon_memory_expire').execute(
      { id: 'U1', version: await versionOf('U1'), reason: '列表测试' },
      exec,
    )

    await tool('lemon_memory_record').execute(
      { title: '第一天', body: '内容一。', date: '2026-01-02', at: '09:00' },
      exec,
    )
    await tool('lemon_memory_record').execute(
      { title: '第二天', body: '内容二。', date: '2026-01-03', at: '09:00' },
      exec,
    )
    await tool('lemon_memory_record').execute(
      { title: '第二天补充', body: '内容三。', date: '2026-01-03', at: '10:00' },
      exec,
    )

    const defaultKnowledge = String(
      await tool('lemon_memory_list').execute({ module: 'knowledge' }, exec),
    )
    assert.match(defaultKnowledge, /knowledge（items，共 1 条/)
    assert.match(defaultKnowledge, /\[K1\] 第一条知识/)
    assert.doesNotMatch(defaultKnowledge, /\[K2\]/)
    assert.doesNotMatch(defaultKnowledge, /\.md|\.lemon|## 概览/)

    const firstPage = String(
      await tool('lemon_memory_list').execute(
        { module: 'knowledge', status: 'all', limit: 1 },
        exec,
      ),
    )
    assert.match(firstPage, /共 2 条，显示第 1–1 条，还有 1 条，下一页 offset=1/)
    assert.match(firstPage, /\[K1\]/)
    assert.doesNotMatch(firstPage, /\[K2\]/)

    const secondPage = String(
      await tool('lemon_memory_list').execute(
        { module: 'knowledge', status: 'all', offset: 1, limit: 1 },
        exec,
      ),
    )
    assert.match(secondPage, /显示第 2–2 条，已到末尾/)
    assert.match(secondPage, /\[K2\] 第二条知识/)

    const defaultExperience = String(
      await tool('lemon_memory_list').execute({ module: 'experience' }, exec),
    )
    assert.match(defaultExperience, /experience（active，共 1 条/)
    assert.match(defaultExperience, /\[E1\] 第一条经验/)

    const defaultUser = String(
      await tool('lemon_memory_list').execute({ module: 'user' }, exec),
    )
    assert.match(defaultUser, /user（未过期，共 1 条/)
    assert.match(defaultUser, /\[U2\] 用户行为观察/)
    assert.match(defaultUser, /status: hypothesis/)
    assert.doesNotMatch(defaultUser, /\[U1\]/)

    const hypothesis = String(
      await tool('lemon_memory_list').execute(
        { module: 'user', status: 'hypothesis' },
        exec,
      ),
    )
    assert.match(hypothesis, /\[U2\]/)
    assert.doesNotMatch(hypothesis, /\[U1\]/)

    const records = String(
      await tool('lemon_memory_list').execute({ module: 'records' }, exec),
    )
    assert.match(records, /records（全部日期，共 2 条/)
    assert.ok(records.indexOf('[2026-01-03]') < records.indexOf('[2026-01-02]'))
    assert.match(records, /entryCount: 2/)

    const allDefaults = String(
      await tool('lemon_memory_list').execute({}, exec),
    )
    assert.match(
      allDefaults,
      /^全部记忆（knowledge\/experience\/user\/records 的未过期视图，共 5 条，显示第 1–5 条，已到末尾）：/,
    )
    assert.ok(allDefaults.indexOf('[knowledge][K1]') < allDefaults.indexOf('[experience][E1]'))
    assert.ok(allDefaults.indexOf('[experience][E1]') < allDefaults.indexOf('[user][U2]'))
    assert.ok(allDefaults.indexOf('[user][U2]') < allDefaults.indexOf('[records][2026-01-03]'))
    assert.ok(allDefaults.indexOf('[records][2026-01-03]') < allDefaults.indexOf('[records][2026-01-02]'))
    assert.match(allDefaults, /\[knowledge\]\[K1\] 第一条知识/)
    assert.match(allDefaults, /\[experience\]\[E1\] 第一条经验/)
    assert.match(allDefaults, /\[user\]\[U2\] 用户行为观察/)
    assert.doesNotMatch(allDefaults, /\[K2\]|\[U1\]/)

    const allPage = String(
      await tool('lemon_memory_list').execute({ limit: 2, offset: 1 }, exec),
    )
    assert.match(allPage, /共 5 条，显示第 2–3 条，还有 2 条，下一页 offset=3/)
    assert.match(allPage, /\[experience\]\[E1\] 第一条经验/)
    assert.match(allPage, /\[user\]\[U2\] 用户行为观察/)
    assert.doesNotMatch(allPage, /\[K1\]|\[2026-01-03\]/)

    const recordsWithAllStatus = String(
      await tool('lemon_memory_list').execute({ module: 'records', status: 'all', limit: 30 }, exec),
    )
    assert.equal(recordsWithAllStatus, records)

    const januaryThird = String(
      await tool('lemon_memory_list').execute(
        { module: 'records', from: '2026-01-03', to: '2026-01-03' },
        exec,
      ),
    )
    assert.match(januaryThird, /共 1 条/)
    assert.match(januaryThird, /\[2026-01-03\]/)
    assert.doesNotMatch(januaryThird, /2026-01-02/)

    await assert.rejects(
      tool('lemon_memory_list').execute({ module: 'knowledge', status: 'active' }, exec),
      /status 只能是 items\/expired\/all/,
    )
    await assert.rejects(
      tool('lemon_memory_list').execute({ status: 'items' }, exec),
      /status 必须与 module 一起使用/,
    )
    await assert.rejects(
      tool('lemon_memory_list').execute({ from: '2026-01-01' }, exec),
      /from\/to 只适用于 records/,
    )
    await assert.rejects(
      tool('lemon_memory_list').execute({ module: 'open_loops' }, exec),
      /module 只能是 knowledge\/experience\/user\/records/,
    )
    await assert.rejects(
      tool('lemon_memory_list').execute({ module: 'records', status: 'expired' }, exec),
      /records 不支持 status/,
    )
    await assert.rejects(
      tool('lemon_memory_list').execute({ module: 'knowledge', from: '2026-01-01' }, exec),
      /from\/to 只适用于 records/,
    )
    await assert.rejects(
      tool('lemon_memory_list').execute(
        { module: 'records', from: '2026-01-03', to: '2026-01-02' },
        exec,
      ),
      /from 不能晚于 to/,
    )
    await assert.rejects(
      tool('lemon_memory_list').execute({ module: 'knowledge', limit: 101 }, exec),
      /limit 必须是 1-100 的整数/,
    )

    await writeFile(
      join(project, '.lemon', 'memory', 'knowledge', 'Items', 'K99-broken.md'),
      'broken\n',
    )
    const incomplete = String(
      await tool('lemon_memory_list').execute({ module: 'knowledge' }, exec),
    )
    assert.match(incomplete, /另有 1 条读取失败，本次结果不完整/)
    assert.doesNotMatch(incomplete, /K99|\.md/)
  } finally {
    await rm(project, { recursive: true, force: true })
  }
})

test('agent 工具能废弃和删除知识与经验', async () => {
  const project = await tempProject()
  const exec = context(project)
  try {
    await tool('lemon_memory_create').execute(
      {
        module: 'knowledge',
        title: '待废弃知识',
        tags: ['测试', '知识'],
        sources: ['records/202601/2026-01-02.md'],
        sections: [
          { name: '概览', text: '待废弃知识。' },
          { name: '机制和事实', text: '待废弃知识。' },
          { name: '适用条件', text: '测试。' },
          { name: '局限性', text: '测试。' },
          { name: '依据来源', text: '- 测试。' },
        ],
      },
      exec,
    )
    const k1 = String(await tool('lemon_memory_get').execute({ id: 'K1' }, exec))
    const k1Version = /version: (\S+)/.exec(k1)?.[1]
    assert.ok(k1Version)
    const expired = String(
      await tool('lemon_memory_expire').execute(
        { id: 'K1', version: k1Version, reason: '接口下线' },
        exec,
      ),
    )
    assert.match(expired, /已废弃 \[K1\]/)
    assert.doesNotMatch(expired, /path:|\.lemon|\.md\b/)
    const k1After = String(await tool('lemon_memory_get').execute({ id: 'K1' }, exec))
    assert.match(k1After, /status: expired/)
    assert.match(k1After, /移入 Expired，原因：接口下线/)

    await tool('lemon_memory_create').execute(
      {
        module: 'experience',
        title: '待删除经验',
        tags: ['测试', '经验'],
        sources: ['records/202601/2026-01-02.md'],
        sections: [
          { name: '概览', text: '待删除经验。' },
          { name: '经验', text: '待删除经验。' },
          { name: '适用范围', text: '测试。' },
          { name: '限制', text: '测试。' },
        ],
      },
      exec,
    )
    const e1 = String(await tool('lemon_memory_get').execute({ id: 'E1' }, exec))
    const e1Version = /version: (\S+)/.exec(e1)?.[1]
    assert.ok(e1Version)
    const removed = String(
      await tool('lemon_memory_remove').execute({ id: 'E1', version: e1Version }, exec),
    )
    assert.match(removed, /已删除 \[E1\]/)
    assert.doesNotMatch(removed, /path:|\.lemon|\.md\b/)
    await assert.rejects(tool('lemon_memory_get').execute({ id: 'E1' }, exec))

    await tool('lemon_memory_create').execute(
      {
        module: 'user',
        kind: 'fact',
        dimension: 'capabilities',
        title: '待删除用户认知',
        tags: ['测试', '用户'],
        sources: ['records/202601/2026-01-02.md'],
        sections: [
          { name: '说明', text: '待删除用户认知。' },
          { name: '来源', text: '- 测试。' },
        ],
      },
      exec,
    )
    const u1 = String(await tool('lemon_memory_get').execute({ id: 'U1' }, exec))
    const u1Version = /version: (\S+)/.exec(u1)?.[1]
    assert.ok(u1Version)
    const uExpired = String(
      await tool('lemon_memory_expire').execute(
        { id: 'U1', version: u1Version, reason: '用户情况已变化' },
        exec,
      ),
    )
    assert.match(uExpired, /已废弃 \[U1\]/)
    const uExpiredVersion = /新 version ([0-9a-f]+)/.exec(uExpired)?.[1]
    assert.ok(uExpiredVersion)
    const uRemoved = String(
      await tool('lemon_memory_remove').execute(
        { id: 'U1', version: uExpiredVersion },
        exec,
      ),
    )
    assert.match(uRemoved, /已删除 \[U1\]/)
    assert.doesNotMatch(uRemoved, /path:|\.lemon|\.md\b/)
    await assert.rejects(tool('lemon_memory_get').execute({ id: 'U1' }, exec))
  } finally {
    await rm(project, { recursive: true, force: true })
  }
})

test('agent 工具对非法 id 和缺失记忆库给出明确错误', async () => {
  const project = await tempProject()
  try {
    await assert.rejects(
      tool('lemon_memory_get').execute({ id: 'X1' }, context(project)),
      /INVALID_ARGUMENT/,
    )

    const empty = await mkdtemp(join(tmpdir(), 'dsh-superlemon-empty-'))
    try {
      await assert.rejects(
        tool('lemon_memory_search').execute({ module: 'knowledge' }, context(empty)),
        /MEMORY_NOT_FOUND/,
      )
    } finally {
      await rm(empty, { recursive: true, force: true })
    }
  } finally {
    await rm(project, { recursive: true, force: true })
  }
})

test('Worker memory off 时全局记忆提示词返回空', () => {
  const workerAgent = {}
  markLemonWorker(workerAgent, 'digest', 'off')
  assert.equal(memoryPolicyForAgent(workerAgent, 'full'), '')
  assert.equal(memoryPolicyForAgent({}, 'full'), MEMORY_POLICY)
})


test('全局 memory read 使用只读文案，不出现写操作与 Worker/Job', () => {
  const policy = memoryPolicyForMode('read')
  assert.equal(policy, MEMORY_READ_POLICY)
  assert.match(policy, /只读记忆库/)
  assert.match(policy, /不能新增、修改、删除或废弃任何条目/)
  assert.doesNotMatch(policy, /Worker、Job/)
  assert.doesNotMatch(policy, /主动记入事件流/)
  assert.doesNotMatch(policy, /lemon_work_worker_report/)
  assert.equal(memoryPolicyForMode('full'), MEMORY_POLICY)
})

test('三份记忆提示词按权限场景分别给出检索与写入指引', () => {
  assert.match(MEMORY_POLICY, /开始实质性任务、做决定、修改代码或创建自动化任务前，必须先检索记忆/)
  assert.match(MEMORY_POLICY, /记忆维护：/)
  assert.match(MEMORY_POLICY, /长期记忆以「主题」为条目单位/)
  assert.match(MEMORY_POLICY, /不要每发现一个知识点就新建一条/)
  assert.match(MEMORY_READ_POLICY, /开始实质性任务、回答问题或做决定前，先检索记忆/)
  assert.match(MEMORY_READ_POLICY, /只读权限下不改写/)
  assert.match(WORKER_MEMORY_READ_POLICY, /本次运行使用只读记忆权限/)
  assert.match(WORKER_MEMORY_READ_POLICY, /只在记忆确实有助于当前判断时查/)
  assert.match(WORKER_MEMORY_READ_POLICY, /和当前代码、最新事实或任务要求冲突时，以当前可核实的证据为准/)
  assert.doesNotMatch(WORKER_MEMORY_READ_POLICY, /开始执行前先检索背景/)
  assert.doesNotMatch(MEMORY_READ_POLICY, /记忆维护：/)
  assert.doesNotMatch(WORKER_MEMORY_READ_POLICY, /记忆维护：/)
})

test('工具描述只说明自身作用和参数，搜索机制用陈述句描述', () => {
  const search = tool('lemon_memory_search')
  assert.match(search.description, /搜索机制为 OR/)
  assert.match(search.description, /命中任一分词即可返回/)
  assert.match(search.description, /命中多个词的结果通常更靠前/)
  assert.doesNotMatch(search.description, /AND|筛选越严|所有输入的关键词都会参与匹配/)
  assert.doesNotMatch(search.description, /lemon_memory_get|全部命中|要求/)
  assert.doesNotMatch(tool('lemon_memory_get').description, /lemon_memory_search|必须先用/)
  assert.match(MEMORY_POLICY, /搜索按 OR 召回/)
  assert.match(MEMORY_READ_POLICY, /搜索按 OR 召回/)
  assert.doesNotMatch(MEMORY_POLICY, /搜索按 AND|关键词越多筛选越严/)
  assert.doesNotMatch(MEMORY_READ_POLICY, /搜索按 AND|关键词越多筛选越严/)

  assert.match(tool('lemon_memory_create').description, /概览（必填）/)
  assert.match(tool('lemon_memory_create').description, /机制和事实（必填）/)
  assert.match(tool('lemon_memory_create').description, /一个条目对应一个可复用主题/)
  assert.match(tool('lemon_memory_update').description, /可改的小节：/)
  assert.match(tool('lemon_memory_update').description, /同主题的新事实、补充条件、反例或修正优先归并进已有条目/)
  assert.match(tool('lemon_memory_record').description, /记什么：/)
  assert.match(tool('lemon_memory_record').description, /日记录是后续按主题归纳长期记忆的原始素材/)
  assert.match(tool('lemon_memory_expire').description, /supersededBy/)
  assert.match(
    OPEN_LOOP_TOOLS.find((item) => item.name === 'lemon_open_loops_create')?.description ?? '',
    /正文小节写“现在”的快照/,
  )
  assert.match(
    OPEN_LOOP_TOOLS.find((item) => item.name === 'lemon_open_loops_update')?.description ?? '',
    /不改变组/,
  )
  for (const item of [...MEMORY_TOOLS, ...OPEN_LOOP_TOOLS]) {
    assert.doesNotMatch(item.description, /lemon_[a-z_]+/, `${item.name} 描述不应提及其他工具`)
    const properties = (item.parameters as { properties?: Record<string, { description?: string }> }).properties ?? {}
    for (const property of Object.values(properties)) {
      assert.doesNotMatch(property.description ?? '', /lemon_[a-z_]+/, `${item.name} 参数描述不应提及其他工具`)
    }
  }
})
