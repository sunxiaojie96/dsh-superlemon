import test from 'node:test'
import assert from 'node:assert/strict'

import { TOOL_PROMPTS } from '../src/host/tool-prompts.ts'
import { MEMORY_TOOLS } from '../src/host/agent/tools.ts'
import { OPEN_LOOP_TOOLS } from '../src/host/agent/open-loops-tools.ts'
import { watchdogTools } from '../src/host/watchdog/tools.ts'
import { workerTools, workerWakeTool } from '../src/host/worker/tools.ts'
import { workerBlockerTool } from '../src/host/worker/blocker-tool.ts'

const allTools = [
  ...MEMORY_TOOLS,
  ...OPEN_LOOP_TOOLS,
  ...watchdogTools({} as never),
  ...workerTools({} as never),
  workerWakeTool({} as never),
  workerBlockerTool({ workerName: 'tool-prompt-test', root: '/tmp/dsh-superlemon-tool-prompt-test' }),
]

function collectParameterDescriptions(value: unknown, descriptions: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) collectParameterDescriptions(item, descriptions)
    return descriptions
  }
  if (value === null || typeof value !== 'object') return descriptions
  const record = value as Record<string, unknown>
  if (typeof record.description === 'string') descriptions.push(record.description)
  for (const [key, child] of Object.entries(record)) {
    if (key !== 'description') collectParameterDescriptions(child, descriptions)
  }
  return descriptions
}

test('所有 lemon_* 工具描述集中定义且与工具一一对应', () => {
  const names = allTools.map((tool) => tool.name)
  assert.equal(new Set(names).size, names.length, '工具名不能重复')
  assert.deepEqual([...names].sort(), Object.keys(TOOL_PROMPTS).sort())

  for (const tool of allTools) {
    const prompt = TOOL_PROMPTS[tool.name as keyof typeof TOOL_PROMPTS]
    assert.ok(prompt.trim().length > 0, `${tool.name} 缺少描述`)
    assert.equal(tool.description, prompt, `${tool.name} 描述应来自 TOOL_PROMPTS`)
    assert.doesNotMatch(tool.description, /lemon_[a-z_]+/, `${tool.name} 描述不应提及其他工具`)
    for (const description of collectParameterDescriptions(tool.parameters)) {
      assert.doesNotMatch(description, /lemon_[a-z_]+/, `${tool.name} 参数描述不应提及其他工具`)
    }
  }
})

test('任务和 Worker 的诊断已合并进列表工具', () => {
  const names = allTools.map((tool) => tool.name)
  for (const removed of ['lemon_work_job_check', 'lemon_work_job_status', 'lemon_work_worker_check']) {
    assert.equal(names.includes(removed), false, `${removed} 不应再注册为 Agent 工具`)
  }
  assert.ok(names.includes('lemon_work_job_list'))
  assert.ok(names.includes('lemon_work_worker_list'))
})

test('事件流条件必填与记忆列表全模块模式在描述里说清楚', () => {
  for (const name of ['lemon_open_loops_create', 'lemon_open_loops_move']) {
    const prompt = TOOL_PROMPTS[name as 'lemon_open_loops_create' | 'lemon_open_loops_move']
    assert.match(prompt, /条件必填（不在顶层 required 列表中，必须按/)
    assert.match(prompt, /缺任何一个都会校验失败/)
    assert.doesNotMatch(prompt, /返回新的组、path/)
  }
  const create = OPEN_LOOP_TOOLS.find((tool) => tool.name === 'lemon_open_loops_create')
  assert.ok(create !== undefined)
  const schema = create.parameters as {
    description?: string
    required?: readonly string[]
    properties?: Record<string, { description?: string }>
  }
  assert.match(schema.description ?? '', /priority 除 N 组外必传/)
  assert.match(schema.properties?.priority?.description ?? '', /条件必填/)
  assert.match(schema.properties?.nextReview?.description ?? '', /条件必填/)
  assert.match(schema.properties?.reporter?.description ?? '', /条件必填/)
  assert.equal(schema.required?.includes('priority'), false)

  const memoryList = MEMORY_TOOLS.find((tool) => tool.name === 'lemon_memory_list')
  assert.ok(memoryList !== undefined)
  assert.match(memoryList.description, /module 可省略/)
  assert.match(memoryList.description, /status 必须与 module 一起使用/)
  const memorySchema = memoryList.parameters as { required?: readonly string[] }
  assert.equal(memorySchema.required?.includes('module') ?? false, false)
})
