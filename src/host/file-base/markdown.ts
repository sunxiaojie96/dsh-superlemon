/**
 * Markdown 二级小节的读取、追加、替换、删除。
 * 只认 `## 标题`，跳过 fenced code 里的假标题；小节操作只支持 LF。
 */

import { checkVersion, readText, write } from './core.ts'
import {
  AmbiguousError,
  InvalidEditError,
  NotFoundError,
} from './errors.ts'

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const H2_RE = /^ {0,3}## (.*)$/

type Heading = { start: number; end: number; name: string }

function requireLf(path: string, text: string): void {
  if (text.includes('\r')) {
    throw new InvalidEditError(`${path}: 小节操作只支持 LF 换行`)
  }
}

function headings(text: string): Heading[] {
  const found: Heading[] = []
  let offset = 0
  let fence: { char: string; length: number } | null = null

  for (const line of text.split(/(?<=\n)/)) {
    const raw = line.endsWith('\n') ? line.slice(0, -1) : line
    const match = FENCE_RE.exec(raw)
    if (fence === null) {
      if (match) {
        const marker = match[1] ?? ''
        const info = match[2] ?? ''
        if (!(marker[0] === '`' && info.includes('`'))) {
          fence = { char: marker[0] ?? '', length: marker.length }
          offset += line.length
          continue
        }
      }
      const heading = H2_RE.exec(raw)
      if (heading) {
        found.push({
          start: offset,
          end: offset + line.length,
          name: (heading[1] ?? '').trim(),
        })
      }
    } else if (match) {
      const marker = match[1] ?? ''
      const info = match[2] ?? ''
      if (marker[0] === fence.char && marker.length >= fence.length && info.trim() === '') {
        fence = null
      }
    }
    offset += line.length
  }
  return found
}

function bounds(path: string, text: string, heading: string): [number, number, number] {
  const all = headings(text)
  const matches = all.filter((item) => item.name === heading)
  if (matches.length === 0) throw new NotFoundError(path, `没有小节 ## ${heading}`)
  if (matches.length > 1) throw new AmbiguousError(path, `## ${heading}`, matches.length)

  const first = matches[0] as Heading
  let end = text.length
  for (const other of all) {
    if (other.start >= first.end) {
      end = other.start
      break
    }
  }
  return [first.start, first.end, end]
}

/** 按顺序列出所有二级标题。 */
export async function sections(path: string): Promise<string[]> {
  const { text } = await readText(path)
  requireLf(path, text)
  return headings(text).map((item) => item.name)
}

/** 读取一个二级小节的正文。 */
export async function readSection(path: string, heading: string): Promise<{ text: string; version: string }> {
  const { text, version } = await readText(path)
  requireLf(path, text)
  const [, start, end] = bounds(path, text, heading)
  return { text: text.slice(start, end).replace(/^\n+|\n+$/g, ''), version }
}

/** 在小节末尾追加内容。 */
export async function appendSection(
  path: string,
  heading: string,
  text: string,
  expected: string,
): Promise<string> {
  const { text: content, version } = await readText(path)
  requireLf(path, content)
  checkVersion(path, expected, version)
  const addition = text.replace(/^\n+|\n+$/g, '')
  if (!addition) return version

  const [, start, end] = bounds(path, content, heading)
  const body = content.slice(start, end).replace(/\n+$/, '')
  let newBody = body ? `${body}\n\n${addition}\n` : `\n${addition}\n`
  if (end < content.length) newBody += '\n'
  const next = content.slice(0, start) + newBody + content.slice(end)
  if (next === content) return version
  return write(path, next, expected)
}

/** 替换一个小节的正文，保留标题。 */
export async function replaceSection(
  path: string,
  heading: string,
  text: string,
  expected: string,
): Promise<string> {
  const { text: content, version } = await readText(path)
  requireLf(path, content)
  checkVersion(path, expected, version)
  const [, start, end] = bounds(path, content, heading)
  const addition = text.replace(/^\n+|\n+$/g, '')
  let newBody = addition ? `\n${addition}\n` : end < content.length ? '\n' : ''
  if (addition && end < content.length) newBody += '\n'
  const next = content.slice(0, start) + newBody + content.slice(end)
  if (next === content) return version
  return write(path, next, expected)
}

/** 删除整个二级小节（包括标题）。 */
export async function deleteSection(path: string, heading: string, expected: string): Promise<string> {
  const { text: content, version } = await readText(path)
  requireLf(path, content)
  checkVersion(path, expected, version)
  const [headingStart, , end] = bounds(path, content, heading)
  const prefix = content.slice(0, headingStart).replace(/\n+$/, '')
  const suffix = content.slice(end).replace(/^\n+/, '')
  let next = ''
  if (prefix && suffix) next = `${prefix}\n\n${suffix}`
  else if (prefix) next = `${prefix}\n`
  else next = suffix
  if (next && !next.endsWith('\n')) next += '\n'
  if (next === content) return version
  return write(path, next, expected)
}
