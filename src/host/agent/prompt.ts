/**
 * 系统提示词：只说明记忆库是什么、怎么用，不注入具体记忆内容。
 *
 * 具体条目由工具按需读取；上下文注入是后续阶段。
 */

import type { Context } from '@deepseek-ai/cordis'

import type { DshAgentServices } from './contracts.ts'
import { DEFAULT_MEMORY_DIR } from '../memory/layout.ts'
import type { MemoryToolMode } from '../../shared/settings.ts'
import { isMemoryActiveForAgent } from './workspace.ts'
import { workspaceRegistryFromContext } from '../workspace-directory.ts'
import { isLemonWorker, lemonWorkerMemoryMode } from '../worker/marker.ts'
import { MEMORY_POLICY, MEMORY_READ_POLICY } from '../prompts.ts'

export { MEMORY_POLICY, MEMORY_READ_POLICY } from '../prompts.ts'

export const MEMORY_PROMPT_SECTION = 'dsh-superlemon:memory-policy'
/** 放在 MCP（3100）之后、Tools SDK（5000）之前。 */
export const MEMORY_PROMPT_ORDER = 3200


export function memoryPolicyForMode(mode: MemoryToolMode): string {
  if (mode === 'read') return MEMORY_READ_POLICY
  return MEMORY_POLICY
}

/**
 * 全局记忆提示词也要尊重 Worker 自己的 memory: off：
 * 这类 Worker 没有任何记忆能力，连“不要用记忆”的说明都不该出现。
 */
export function memoryPolicyForAgent(agent: object | undefined, mode: MemoryToolMode): string {
  if (isLemonWorker(agent) && lemonWorkerMemoryMode(agent) === 'off') return ''
  return memoryPolicyForMode(mode)
}

export function registerMemoryPrompt(
  ctx: Context,
  memoryDir: string = DEFAULT_MEMORY_DIR,
  mode: MemoryToolMode = 'full',
): void {
  if (mode === 'off') return
  ctx.inject(['systemPrompt'], (child) => {
    const prompt = (child as unknown as DshAgentServices).systemPrompt
    if (prompt === undefined) return
    child.effect(() =>
      prompt.section({
        name: MEMORY_PROMPT_SECTION,
        order: MEMORY_PROMPT_ORDER,
        text: (context) => {
          // 未启用（或已停用）的工作区不向模型说明插件能力；无 agent 的诊断拼装保留原文。
          if (context.agent !== undefined
            && !isMemoryActiveForAgent(context.agent, memoryDir, workspaceRegistryFromContext(ctx))) return ''
          return memoryPolicyForAgent(context.agent, mode)
        },
      }),
    )
  })
}
