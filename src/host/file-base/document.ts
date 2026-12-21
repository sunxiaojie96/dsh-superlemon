/**
 * Markdown 文件头（YAML frontmatter）与正文的解析/渲染。
 * 只做拆分、解析和渲染，不做字段校验；字段规则在业务层。
 */

import YAML from 'yaml'
import { resolve } from 'node:path'
import { create, readText, remove, write } from './core.ts'
import { InvalidDocumentError } from './errors.ts'

const DELIM = '---'

/** 返回 [文件头 YAML 文本或 null, 正文]。 */
export function splitFrontMatter(text: string): [string | null, string] {
  let source = text
  if (source.startsWith('\ufeff')) source = source.slice(1)

  const lines = source.split(/(?<=\n)/)
  if (lines.length === 0 || lines[0]?.replace(/[\r\n]+$/, '') !== DELIM) {
    return [null, source]
  }

  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index]?.replace(/[\r\n]+$/, '') !== DELIM) continue
    const head = lines.slice(1, index).join('')
    let body = lines.slice(index + 1).join('')
    if (body.startsWith('\r\n')) body = body.slice(2)
    else if (body.startsWith('\n')) body = body.slice(1)
    return [head, body]
  }
  throw new InvalidDocumentError('文件头没有结束的 ---')
}

/** 返回 [meta, 正文]；没有文件头时 meta 为空对象。 */
export function parseDocument(text: string): [Record<string, unknown>, string] {
  const [head, body] = splitFrontMatter(text)
  if (head === null) return [{}, body]

  let parsed: unknown
  try {
    parsed = YAML.parse(head)
  } catch (error) {
    throw new InvalidDocumentError(`文件头 YAML 解析失败：${String(error)}`)
  }
  if (parsed === null || parsed === undefined) return [{}, body]
  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new InvalidDocumentError('文件头必须是 key: value')
  }
  return [parsed as Record<string, unknown>, body]
}

/** 把 meta 和正文渲染成完整 Markdown。 */
export function renderDocument(meta: Record<string, unknown>, body: string): string {
  const hasMeta = Object.keys(meta).length > 0
  const front = hasMeta
    ? `---\n${YAML.stringify(meta, { lineWidth: 0, sortMapEntries: false }).trim()}\n---\n\n`
    : '---\n---\n\n'
  let next = body.replace(/^[\r\n]+/, '')
  if (next && !next.endsWith('\n')) next += '\n'
  return front + next
}

export async function readDocument(path: string): Promise<[Record<string, unknown>, string, string]> {
  const { text, version } = await readText(path)
  const [meta, body] = parseDocument(text)
  return [meta, body, version]
}

export async function createDocument(
  path: string,
  meta: Record<string, unknown>,
  body: string,
): Promise<string> {
  return create(path, renderDocument(meta, body))
}

export async function writeDocument(
  path: string,
  meta: Record<string, unknown>,
  body: string,
  expected: string,
): Promise<string> {
  return write(path, renderDocument(meta, body), expected)
}

/** 写入文档；目标路径变化时先建新文件，再按版本删除旧文件。 */
export async function writeDocumentAt(
  source: string,
  target: string,
  meta: Record<string, unknown>,
  body: string,
  expected: string,
): Promise<string> {
  if (resolve(source) === resolve(target)) {
    return writeDocument(source, meta, body, expected)
  }
  const version = await createDocument(target, meta, body)
  try {
    await remove(source, expected)
  } catch (error) {
    await remove(target, version).catch(() => {})
    throw error
  }
  return version
}
