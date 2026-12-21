/**
 * Worker 专用卡点上报：只写 open-loops 的 W 组，不暴露 group/reporter。
 *
 * 这是运行通道，不是通用记忆写工具；因此它在 Worker 工具限制之后注册，
 * 不受 memory: read 的 MEMORY_WRITE 限制。
 */

import type { OpenLoopPriority } from '../../shared/open-loops.ts'
import type { DshToolDefinition, DshToolRunContext } from '../agent/contracts.ts'
import { recordOf, text } from '../agent/tool-utils.ts'
import { OpenLoopsStore } from '../memory/open-loops.ts'
import { TOOL_PROMPTS } from '../tool-prompts.ts'

const TOOL_NAME = 'lemon_work_worker_raise_blocker'
const MAX_PER_RUN = 5
const TITLE_MAX = 80
const SUMMARY_MAX = 80

export interface WorkerBlockerToolOptions {
  workerName: string
  /** 记忆库根目录（OpenLoopsStore 的 root）。 */
  root: string
}

function requiredText(args: Record<string, unknown>, name: string): string {
  const value = args[name]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${name} 不能为空`)
  }
  return value.trim()
}

function singleLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function clip(value: string, max: number): string {
  const chars = Array.from(value)
  return chars.length <= max ? value : chars.slice(0, max).join('')
}

function priorityArg(args: Record<string, unknown>): OpenLoopPriority {
  const value = args.priority
  if (value === undefined) return '中'
  if (value !== '高' && value !== '中' && value !== '低') {
    throw new Error('priority 只能是 高 / 中 / 低')
  }
  return value
}

/**
 * 上报一个 W 组卡点。工具实例按 Worker/root 创建，闭包里统计本次运行最多 5 条。
 */
export function workerBlockerTool(options: WorkerBlockerToolOptions): DshToolDefinition {
  let created = 0

  return {
    name: TOOL_NAME,
    description: TOOL_PROMPTS.lemon_work_worker_raise_blocker,
    parameters: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: `一句话标题，最多 ${TITLE_MAX} 字；同一卡点用相同标题，避免重复上报。`,
        },
        stuck: { type: 'string', description: '卡住的事：正在做什么、卡在哪一步。' },
        evidence: { type: 'string', description: '证据：错误信息、命令输出、文件路径或复现步骤。' },
        need: { type: 'string', description: '需求：需要人/上层做什么决定、提供什么权限或信息。' },
        impact: { type: 'string', description: '影响：哪些工作被迫停下、影响范围。' },
        priority: {
          type: 'string',
          enum: ['高', '中', '低'],
          description: '优先级，默认中；需要用户尽快处理或授权时用高。',
        },
      },
      required: ['title', 'stuck', 'evidence', 'need', 'impact'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args: unknown, value: unknown) => text(String(value)),
    },
    execute: async (raw: unknown, _exec: DshToolRunContext) => {
      const args = recordOf(raw)
      const title = singleLine(requiredText(args, 'title'))
      if (Array.from(title).length > TITLE_MAX) {
        throw new Error(`title 太长了：最多 ${TITLE_MAX} 字`)
      }
      const stuck = requiredText(args, 'stuck')
      const evidence = requiredText(args, 'evidence')
      const need = requiredText(args, 'need')
      const impact = requiredText(args, 'impact')
      const priority = priorityArg(args)

      const store = new OpenLoopsStore(options.root)
      const existing = (await store.list()).items.find(
        (item) => item.group === 'W' && item.reporter === options.workerName && item.title === title,
      )
      if (existing !== undefined) {
        return (
          `已有 [${existing.id}]（W）：${existing.title}\n` +
          '同一个卡点不重复创建；请在最终结果里说明仍卡住并引用这个编号；如果 Worker.md 约定了结构化报告，也在其中写明。'
        )
      }

      if (created >= MAX_PER_RUN) {
        throw new Error(`本次运行最多上报 ${MAX_PER_RUN} 个卡点，请先合并重复项`)
      }

      const view = await store.create({
        group: 'W',
        title,
        summary: clip(singleLine(need), SUMMARY_MAX),
        priority,
        reporter: options.workerName,
        tags: ['worker-blocker', 'W'],
        sections: {
          卡住的事: stuck,
          证据: evidence,
          需求: need,
          影响: impact,
        },
      })
      created += 1

      return (
        `已上报 [${view.id}]（W）：${view.title}\n` +
        `路径：${view.path}\n` +
        '请在最终结果里说明仍卡住并引用这个编号；如果本次无法继续且 Worker.md 约定了结构化报告，用 status=question 或 failure 写明。'
      )
    },
    isConcurrencySafe: () => false,
  }
}
