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
