/** 共享字段校验与 Markdown 二级小节解析。 */

import { InvalidDocumentError } from '../file-base/errors.ts'
import { FieldError, ValidationError } from './errors.ts'

const FENCE_RE = /^ {0,3}(?:`{3,}|~{3,})/
const H2_RE = /^ {0,3}##\s+(.*?)\s*$/

export interface ParsedSections {
  sections: Record<string, string>
  order: string[]
}

/** 解析 `##` 小节；跳过 fenced code 里的假标题。 */
export function parseH2Sections(path: string, body: string): ParsedSections {
  const sections: Record<string, string> = {}
  const order: string[] = []
  let current: string | null = null
  let buffer: string[] = []
  let inFence = false

  const flush = (): void => {
    if (current !== null) {
      sections[current] = buffer.join('\n').trim()
    }
  }

  for (const line of body.split(/\r?\n/)) {
    if (FENCE_RE.test(line)) inFence = !inFence
    const heading = inFence ? null : H2_RE.exec(line)
    if (heading) {
      flush()
      current = (heading[1] ?? '').trim()
      order.push(current)
      buffer = []
    } else if (current !== null) {
      buffer.push(line.replace(/\s+$/, ''))
    } else if (line.trim()) {
      throw new InvalidDocumentError(`${path}: 正文必须以二级标题开始`)
    }
  }
  flush()
  return { sections, order }
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 非空单行文字。 */
export function requireText(value: unknown, field: string, maxLength?: number): string {
  if (typeof value !== 'string') throw new ValidationError([new FieldError(field, '必须是文字')])
  const text = value.trim()
  if (!text) throw new ValidationError([new FieldError(field, '不能为空')])
  if (text.includes('\n') || text.includes('\r')) {
    throw new ValidationError([new FieldError(field, '必须是单行')])
  }
  if (maxLength !== undefined && [...text].length > maxLength) {
    throw new ValidationError([new FieldError(field, `最多 ${maxLength} 字`)])
  }
  return text
}

/** 日期统一成 YYYY-MM-DD；允许 Date 对象。 */
export function readDate(value: unknown, field: string, required = false): string | null {
  if (value === null || value === undefined || value === '') {
    if (required) throw new ValidationError([new FieldError(field, '必填')])
    return null
  }
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new ValidationError([new FieldError(field, '格式必须是 YYYY-MM-DD')])
  }
  const parsed = new Date(`${value}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new ValidationError([new FieldError(field, '不是有效日期')])
  }
  return value
}

/** 非负整数。 */
export function requireInt(value: unknown, field: string, minimum = 0): number {
  if (!Number.isInteger(value) || (value as number) < minimum) {
    throw new ValidationError([new FieldError(field, `必须是 ${minimum} 或正整数`)])
  }
  return value as number
}

/** 去重后的非空来源列表。 */
export function requireSources(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ValidationError([new FieldError('sources', '至少一条')])
  }
  const clean: string[] = []
  value.forEach((item, index) => {
    const text = requireText(item, `sources[${index}]`)
    if (!clean.includes(text)) clean.push(text)
  })
  return clean
}

/** 本地日期 YYYY-MM-DD。 */
export function localDate(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** 标签结构校验：不依赖词表，任何非空单行文字都可以。 */
export function normalizeTags(value: unknown, min = 2, max = 8): string[] {
  if (!Array.isArray(value)) {
    throw new ValidationError([new FieldError('tags', '必须是列表')])
  }
  const clean: string[] = []
  value.forEach((tag, index) => {
    if (typeof tag !== 'string') {
      throw new ValidationError([new FieldError(`tags[${index}]`, '必须是文字')])
    }
    const text = tag.trim()
    if (!text) {
      throw new ValidationError([new FieldError(`tags[${index}]`, '不能为空')])
    }
    if (/[\r\n]/.test(text)) {
      throw new ValidationError([new FieldError(`tags[${index}]`, '必须是单行')])
    }
    if (!clean.includes(text)) clean.push(text)
  })
  if (clean.length < min || clean.length > max) {
    throw new ValidationError([new FieldError('tags', `需要 ${min}-${max} 个`)])
  }
  return clean
}

/** 单节正文：非空、不含二级标题，统一成 LF。 */
export function requireSectionText(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new ValidationError([new FieldError(field, '必须是文字')])
  }
  const text = value.replace(/\r\n?/g, '\n').trim()
  if (!text) throw new ValidationError([new FieldError(field, '不能为空')])
  for (const line of text.split('\n')) {
    if (/^ {0,3}##\s+/.test(line)) {
      throw new ValidationError([new FieldError(field, '不能含二级标题 ##')])
    }
  }
  return text
}

/** 按固定顺序渲染二级小节。 */
export function renderH2Sections(
  order: readonly string[],
  sections: Readonly<Record<string, string>>,
): string {
  const parts: string[] = []
  for (const name of order) {
    const content = sections[name]?.trim()
    if (content === undefined) continue
    parts.push(`## ${name}`)
    if (content) parts.push(content)
  }
  return `${parts.join('\n\n')}\n`
}

/** 把标题转成文件名 slug：保留中英文、数字、连字符、下划线。 */
export function slugOf(title: string): string {
  const slug = title
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (!slug) throw new ValidationError([new FieldError('title', '转换后文件名为空')])
  return slug
}

/** 按 Unicode 码点计算长度。 */
export function charLength(text: string): number {
  return [...text].length
}

/** 取第一段非空文字的第一行，用于列表预览。 */
export function firstLine(text: string | undefined): string {
  if (!text) return ''
  const line = text
    .split(/\r?\n/)
    .map((item) => item.trim())
    .find((item) => item.length > 0)
  return line ?? ''
}
