/** Agent 工具共用的参数解析、输出和 workspace 辅助。 */

import { relative, sep } from 'node:path'

import type { DshContentBlock, DshToolRunContext } from './contracts.ts'
import { memoryRootForAgent } from './workspace.ts'

export function text(value: string): DshContentBlock[] {
  return [{ type: 'text', text: value }]
}

export function recordOf(args: unknown): Record<string, unknown> {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) {
    throw new Error('INVALID_ARGUMENT: 参数必须是对象')
  }
  return args as Record<string, unknown>
}

export function stringArg(
  args: Record<string, unknown>,
  name: string,
  required: true,
): string
export function stringArg(
  args: Record<string, unknown>,
  name: string,
): string | undefined
export function stringArg(
  args: Record<string, unknown>,
  name: string,
  required = false,
): string | undefined {
  const value = args[name]
  if (value === undefined || value === null) {
    if (required) throw new Error(`INVALID_ARGUMENT: 缺字段 ${name}`)
    return undefined
  }
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`INVALID_ARGUMENT: ${name} 必须是非空字符串`)
  }
  return value.trim()
}

/** 可选字符串；传 null 或空字符串表示清空。 */
export function nullableStringArg(
  args: Record<string, unknown>,
  name: string,
): string | null | undefined {
  if (!Object.prototype.hasOwnProperty.call(args, name)) return undefined
  const value = args[name]
  if (value === null) return null
  if (typeof value !== 'string') {
    throw new Error(`INVALID_ARGUMENT: ${name} 必须是字符串或 null`)
  }
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

export function stringListArg(
  args: Record<string, unknown>,
  name: string,
): string[] | undefined {
  const value = args[name]
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error(`INVALID_ARGUMENT: ${name} 必须是字符串数组`)
  }
  return value as string[]
}

export function integerArg(
  args: Record<string, unknown>,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const value = args[name]
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`INVALID_ARGUMENT: ${name} 必须是 ${min}-${max} 的整数`)
  }
  return value
}

export function booleanArg(
  args: Record<string, unknown>,
  name: string,
  fallback: boolean,
): boolean {
  const value = args[name]
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'boolean') {
    throw new Error(`INVALID_ARGUMENT: ${name} 必须是布尔值`)
  }
  return value
}

/** 把 [{ name, text }] 转成 store 需要的 Record。 */
export function sectionsArg(
  args: Record<string, unknown>,
): Record<string, string> | undefined {
  const value = args.sections
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value)) {
    throw new Error('INVALID_ARGUMENT: sections 必须是 { name, text } 数组')
  }
  const sections: Record<string, string> = {}
  for (const item of value) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new Error('INVALID_ARGUMENT: sections 里的每一项都必须是 { name, text }')
    }
    const name = (item as Record<string, unknown>).name
    const body = (item as Record<string, unknown>).text
    if (typeof name !== 'string' || name.trim() === '' || typeof body !== 'string') {
      throw new Error('INVALID_ARGUMENT: sections 里的 name/text 必须是字符串')
    }
    if (sections[name.trim()] !== undefined) {
      throw new Error(`INVALID_ARGUMENT: sections 里的 ${name.trim()} 重复`)
    }
    sections[name.trim()] = body
  }
  return sections
}

export function relativePath(root: string, path: string): string {
  return relative(root, path).split(sep).join('/')
}

export async function memoryRoot(exec: DshToolRunContext): Promise<string> {
  const root = await memoryRootForAgent(exec.agent, exec.memoryDir, exec.workspaceRegistry)
  if (root === null) {
    throw new Error('MEMORY_NOT_FOUND: 当前 workspace 没有可用的记忆库')
  }
  return root
}

/** 工具参数里通用的正文小节 schema。 */
export const SECTIONS_SCHEMA = {
  type: 'array',
  description: '正文小节，按模块要求的 name/text 传。',
  items: {
    type: 'object',
    properties: {
      name: { type: 'string' },
      text: { type: 'string' },
    },
    required: ['name', 'text'],
    additionalProperties: false,
  },
} satisfies Record<string, unknown>
