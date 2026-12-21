/**
 * 日记录：一天一个文件，按 `### HH:MM 标题` 追加条目。
 *
 * 读取不写文件；写入带版本校验，append 会按时间插入，edit 只改指定条目或头部。
 * tags 只做结构校验，不依赖词表。
 */

import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

import { checkVersion, remove as removeFile } from '../file-base/core.ts'
import { createDocument, readDocument, writeDocument } from '../file-base/document.ts'
import {
  AmbiguousError,
  ConflictError,
  InvalidDocumentError,
  NotFoundError,
} from '../file-base/errors.ts'
import { FieldError, ValidationError } from './errors.ts'
import { localDate, normalizeTags, requireText } from './validation.ts'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/
const FENCE_RE = /^\s*(?:`{3,}|~{3,})/
const H2_RE = /^ {0,3}##\s+(.*?)\s*$/
const H3_RE = /^ {0,3}###\s+(.*?)\s*$/
const TITLE_MAX = 150
const SUMMARY_MAX = 300
const TAGS_MAX = 500
const RETRIES = 3

export interface RecordEntry {
  time: string
  title: string
  body: string
}

export type RecordListItem = RecordSummary & { body?: string }

export interface RecordSummary {
  date: string
  title: string
  summary: string
  tags: string[]
  sessions: string[]
  entryCount: number
  lastEntryAt?: string
  lastTopic?: string
  path: string
  version: string
}

export interface RecordView extends RecordSummary {
  meta: Record<string, unknown>
  sections: Record<string, string>
  body: string
  entries: RecordEntry[]
}

export interface RecordCreateInput {
  date: string
  title: string
  summary: string
  tags: string[]
}

export interface RecordAppendInput {
  date: string
  topic: string
  body: string
  at?: string
}

export interface RecordEditInput {
  date: string
  version: string
  title?: string
  summary?: string
  tags?: string[]
  entryHeading?: string
  content?: string
  newHeading?: string
}

export interface RecordSessionInput {
  date: string
  session: string
  version?: string
}

export interface RecordRemoveInput {
  date: string
  version: string
}

export interface RecordEntryRemoveInput {
  date: string
  heading: string
  version: string
}

export interface RecordMutationResult {
  date: string
  path: string
  version: string
  changed: boolean
  created?: boolean
  entryAt?: string
}

export interface RecordRemoveResult {
  date: string
  path: string
  version: string
  deleted: true
}

interface ParsedEntry extends RecordEntry {
  heading: string
  start: number
  end: number
}

interface LoadedRecord extends RecordSummary {
  meta: Record<string, unknown>
  sections: Record<string, string>
  body: string
  entries: ParsedEntry[]
}

interface LineRow {
  start: number
  end: number
  raw: string
  inFence: boolean
}

function addDays(date: string, delta: number): string {
  const parsed = new Date(`${date}T00:00:00Z`)
  parsed.setUTCDate(parsed.getUTCDate() + delta)
  return parsed.toISOString().slice(0, 10)
}

function timeNow(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function splitHeading(heading: string): { time: string; title: string } {
  const space = heading.indexOf(' ')
  if (space === -1) return { time: '', title: heading }
  const time = heading.slice(0, space)
  if (!TIME_RE.test(time)) return { time: '', title: heading }
  return { time, title: heading.slice(space + 1).trim() }
}

function entryText(at: string, topic: string, body: string): string {
  return `### ${at} ${topic}\n\n${body}\n`
}

export class RecordsStore {
  constructor(
    readonly root: string,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  private today(): string {
    return localDate(this.clock())
  }

  private nowTime(): string {
    return timeNow(this.clock())
  }

  private pathOf(date: string): string {
    return join(this.root, 'records', date.slice(0, 7).replace('-', ''), `${date}.md`)
  }

  private checkDate(value: unknown, allowFuture = false): string {
    if (typeof value !== 'string' || !DATE_RE.test(value)) {
      throw new ValidationError([new FieldError('date', '格式必须是 YYYY-MM-DD')])
    }
    const parsed = new Date(`${value}T00:00:00Z`)
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
      throw new ValidationError([new FieldError('date', '不是合法日期')])
    }
    if (!allowFuture && value > this.today()) {
      throw new ValidationError([new FieldError('date', '不能是未来日期')])
    }
    return value
  }

  private checkTime(value: unknown): string {
    if (typeof value !== 'string' || !TIME_RE.test(value)) {
      throw new ValidationError([new FieldError('at', '格式必须是 HH:MM')])
    }
    return value
  }

  private checkBody(value: unknown, field = 'body'): string {
    if (typeof value !== 'string') {
      throw new ValidationError([new FieldError(field, '必须是字符串')])
    }
    const text = value.replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '')
    if (!text.trim()) {
      throw new ValidationError([new FieldError(field, '不能为空')])
    }
    this.checkNoHeadings(text, field)
    return text
  }

  private checkNoHeadings(text: string, field: string): void {
    let inFence = false
    for (const line of text.split('\n')) {
      const raw = line.replace(/\r$/, '')
      if (FENCE_RE.test(raw)) {
        inFence = !inFence
        continue
      }
      if (!inFence && /^ {0,3}(##|###)\s/.test(raw)) {
        throw new ValidationError([new FieldError(field, '不能含二级或三级标题')])
      }
    }
  }

  private normalizeSessions(value: unknown): string[] {
    if (!Array.isArray(value)) {
      throw new ValidationError([new FieldError('sessions', '必须是列表')])
    }
    const clean: string[] = []
    value.forEach((item, index) => {
      const session = requireText(item, `sessions[${index}]`, 200)
      if (/\s/.test(session)) {
        throw new ValidationError([new FieldError(`sessions[${index}]`, '不能包含空白')])
      }
      if (!clean.includes(session)) clean.push(session)
    })
    return clean
  }

  private scan(text: string): LineRow[] {
    const rows: LineRow[] = []
    let offset = 0
    let inFence = false
    const parts = text.split('\n')
    parts.forEach((line, index) => {
      const raw = line.replace(/\r$/, '')
      const end = offset + line.length + (index < parts.length - 1 ? 1 : 0)
      if (FENCE_RE.test(raw)) {
        inFence = !inFence
        rows.push({ start: offset, end, raw, inFence: true })
      } else {
        rows.push({ start: offset, end, raw, inFence })
      }
      offset = end
    })
    return rows
  }

  private h2Names(text: string): string[] {
    const names: string[] = []
    for (const row of this.scan(text)) {
      if (row.inFence) continue
      const match = H2_RE.exec(row.raw)
      if (match?.[1]) names.push(match[1].trim())
    }
    return names
  }

  private sectionBounds(text: string, heading: string, path: string): [number, number] {
    const target = `## ${heading}`
    const rows = this.scan(text)
    const matches = rows.filter((row) => !row.inFence && row.raw.trimEnd() === target)
    if (matches.length === 0) {
      throw new InvalidDocumentError(`${path}: 缺少小节 ## ${heading}`)
    }
    if (matches.length > 1) {
      throw new AmbiguousError(path, target, matches.length)
    }
    const contentStart = matches[0]!.end
    let contentEnd = text.length
    for (const row of rows) {
      if (row.start >= contentStart && !row.inFence && H2_RE.test(row.raw)) {
        contentEnd = row.start
        break
      }
    }
    return [contentStart, contentEnd]
  }

  private sectionContent(text: string, heading: string, path: string): string {
    const [start, end] = this.sectionBounds(text, heading, path)
    return text.slice(start, end).replace(/^\n+|\n+$/g, '')
  }

  private parseEntries(text: string, path: string): ParsedEntry[] {
    const [sectionStart, sectionEnd] = this.sectionBounds(text, '记录', path)
    const rows = this.scan(text).filter(
      (row) => sectionStart <= row.start && row.start < sectionEnd && !row.inFence && H3_RE.test(row.raw),
    )
    return rows.map((row, index) => {
      const heading = (H3_RE.exec(row.raw)?.[1] ?? '').trim()
      const blockEnd = index + 1 < rows.length ? rows[index + 1]!.start : sectionEnd
      const split = splitHeading(heading)
      return {
        heading,
        time: split.time,
        title: split.title,
        body: text.slice(row.end, blockEnd).replace(/^\n+|\n+$/g, ''),
        start: row.start,
        end: blockEnd,
      }
    })
  }

  private async load(date: string): Promise<LoadedRecord> {
    const path = this.pathOf(date)
    const [meta, rawBody, version] = await readDocument(path)
    const body = rawBody.replace(/\r\n?/g, '\n')
    try {
      const title = requireText(meta.title, 'title', TITLE_MAX)
      const summary = requireText(meta.summary, 'summary', SUMMARY_MAX)
      if (meta.date !== date) {
        throw new InvalidDocumentError(`${path}: date 和记录日期不一致`)
      }
      const tags = normalizeTags(meta.tags, 1, TAGS_MAX)
      const sessions = this.normalizeSessions(meta.sessions)
      const firstLine = body.split('\n', 1)[0] ?? ''
      if (firstLine !== `# ${title}`) {
        throw new InvalidDocumentError(`${path}: H1 和 title 不一致`)
      }
      if (!body.includes('## 记录')) {
        throw new InvalidDocumentError(`${path}: 缺少小节 ## 记录`)
      }
      const summaryContent = this.sectionContent(body, '今日摘要', path)
      if (summaryContent.trim() !== summary) {
        throw new InvalidDocumentError(`${path}: summary 和 ## 今日摘要 不一致`)
      }
      const entries = this.parseEntries(body, path)
      const sections: Record<string, string> = {}
      for (const name of this.h2Names(body)) {
        sections[name] = this.sectionContent(body, name, path)
      }
      const last = entries.at(-1)
      return {
        date,
        title,
        summary,
        tags,
        sessions,
        entryCount: entries.length,
        ...(last?.time ? { lastEntryAt: last.time } : {}),
        ...(last?.title ? { lastTopic: last.title } : {}),
        path,
        version,
        meta: { ...meta, title, summary, tags, sessions },
        sections,
        body,
        entries,
      }
    } catch (error) {
      if (error instanceof InvalidDocumentError || error instanceof AmbiguousError) throw error
      throw new InvalidDocumentError(`${path}: ${String(error)}`)
    }
  }

  private summaryOf(record: LoadedRecord): RecordSummary {
    return {
      date: record.date,
      title: record.title,
      summary: record.summary,
      tags: record.tags,
      sessions: record.sessions,
      entryCount: record.entryCount,
      ...(record.lastEntryAt ? { lastEntryAt: record.lastEntryAt } : {}),
      ...(record.lastTopic ? { lastTopic: record.lastTopic } : {}),
      path: record.path,
      version: record.version,
    }
  }

  private viewOf(record: LoadedRecord): RecordView {
    return {
      ...this.summaryOf(record),
      meta: { ...record.meta },
      sections: { ...record.sections },
      body: record.body,
      entries: record.entries.map((entry) => ({
        time: entry.time,
        title: entry.title,
        body: entry.body,
      })),
    }
  }

  /** 扫描全部日记录，按日期倒序。 */
  async list(options: { includeBody?: boolean } = {}): Promise<RecordListItem[]> {
    const recordsRoot = join(this.root, 'records')
    let months: string[]
    try {
      months = await readdir(recordsRoot)
    } catch {
      return []
    }
    const result: RecordListItem[] = []
    for (const month of months.filter((name) => /^\d{6}$/.test(name))) {
      let files: string[]
      try {
        files = await readdir(join(recordsRoot, month))
      } catch {
        continue
      }
      for (const file of files.filter((name) => /^\d{4}-\d{2}-\d{2}\.md$/.test(name))) {
        const date = file.slice(0, -3)
        const loaded = await this.load(date)
        const summary = this.summaryOf(loaded)
        result.push(options.includeBody === true ? { ...summary, body: loaded.body } : summary)
      }
    }
    result.sort((left, right) => right.date.localeCompare(left.date))
    return result
  }

  /** 最近几天（今天和前 days-1 天）的记录，新到旧。 */
  async latest(days = 7): Promise<RecordSummary[]> {
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      throw new ValidationError([new FieldError('days', '必须是 1-365 的整数')])
    }
    const from = addDays(this.today(), -(days - 1))
    return (await this.list()).filter((item) => item.date >= from)
  }

  async get(date: string): Promise<RecordView> {
    const checked = this.checkDate(date, true)
    return this.viewOf(await this.load(checked))
  }

  async now(): Promise<RecordView | null> {
    try {
      return await this.get(this.today())
    } catch (error) {
      if (error instanceof NotFoundError) return null
      throw error
    }
  }

  async create(input: RecordCreateInput): Promise<RecordMutationResult> {
    const date = this.checkDate(input.date)
    const title = requireText(input.title, 'title', TITLE_MAX)
    const summary = requireText(input.summary, 'summary', SUMMARY_MAX)
    const tags = normalizeTags(input.tags, 1, TAGS_MAX)
    const path = this.pathOf(date)
    const meta = {
      title,
      summary,
      date,
      sessions: [],
      tags,
    }
    const body = `# ${title}\n\n## 今日摘要\n\n${summary}\n\n## 记录\n`
    const version = await createDocument(path, meta, body)
    return { date, path, version, changed: true, created: true }
  }

  async append(input: RecordAppendInput): Promise<RecordMutationResult> {
    const date = this.checkDate(input.date)
    const at = input.at === undefined ? this.nowTime() : this.checkTime(input.at)
    if (date === this.today() && at > this.nowTime()) {
      throw new ValidationError([new FieldError('at', '不能晚于当前时间')])
    }
    const topic = requireText(input.topic, 'topic')
    const content = this.checkBody(input.body)
    const path = this.pathOf(date)
    const heading = `${at} ${topic}`
    let lastConflict: ConflictError | undefined

    for (let attempt = 0; attempt < RETRIES; attempt += 1) {
      const record = await this.load(date)
      if (record.entries.some((entry) => entry.heading === heading && entry.body === content)) {
        return { date, path, version: record.version, changed: false, entryAt: at }
      }
      const newBody = this.insertEntry(record.body, entryText(at, topic, content), at, path)
      try {
        const version = await writeDocument(path, record.meta, newBody, record.version)
        return {
          date,
          path,
          version,
          changed: version !== record.version,
          entryAt: at,
        }
      } catch (error) {
        if (error instanceof ConflictError) {
          lastConflict = error
          continue
        }
        throw error
      }
    }
    throw lastConflict ?? new ConflictError(path, null, null)
  }

  async edit(input: RecordEditInput): Promise<RecordMutationResult> {
    const date = this.checkDate(input.date)
    const version = requireText(input.version, 'version')
    const path = this.pathOf(date)

    const hasEntry = input.entryHeading !== undefined
    const hasContent = input.content !== undefined
    const hasNewHeading = input.newHeading !== undefined
    if (!hasEntry && (hasContent || hasNewHeading)) {
      throw new ValidationError([new FieldError('entryHeading', '改条目必须给 entryHeading')])
    }
    if (hasEntry && !(hasContent || hasNewHeading)) {
      throw new ValidationError([
        new FieldError('entryHeading', '要和 content 或 newHeading 一起填'),
      ])
    }

    const title = input.title === undefined ? undefined : requireText(input.title, 'title', TITLE_MAX)
    const summary =
      input.summary === undefined ? undefined : requireText(input.summary, 'summary', SUMMARY_MAX)
    const tags = input.tags === undefined ? undefined : normalizeTags(input.tags, 1, TAGS_MAX)
    const content = input.content === undefined ? undefined : this.checkBody(input.content, 'content')
    const entryHeading =
      input.entryHeading === undefined ? undefined : requireText(input.entryHeading, 'entryHeading')
    let newHeading: string | undefined
    if (input.newHeading !== undefined) {
      newHeading = requireText(input.newHeading, 'newHeading')
      const old = splitHeading(entryHeading ?? '')
      const next = splitHeading(newHeading)
      if (!old.time) {
        throw new ValidationError([
          new FieldError('entryHeading', '这一条没有 HH:MM 时间前缀，不能改标题'),
        ])
      }
      if (next.time !== old.time) {
        throw new ValidationError([
          new FieldError('newHeading', `时间前缀必须是 ${old.time}，不能改时间`),
        ])
      }
      if (!next.title) {
        throw new ValidationError([new FieldError('newHeading', '标题不能只有时间')])
      }
    }

    const record = await this.load(date)
    checkVersion(path, version, record.version)

    if (
      title === undefined &&
      summary === undefined &&
      tags === undefined &&
      !hasEntry
    ) {
      return { date, path, version: record.version, changed: false }
    }

    const meta = { ...record.meta }
    let body = record.body
    if (title !== undefined) {
      meta.title = title
      body = this.replaceH1(body, title)
    }
    if (summary !== undefined) {
      meta.summary = summary
      body = this.replaceSummary(body, summary, path)
    }
    if (tags !== undefined) {
      meta.tags = tags
    }
    if (hasEntry) {
      body = this.replaceEntry(body, entryHeading!, content, path, newHeading)
    }
    const newVersion = await writeDocument(path, meta, body, record.version)
    return { date, path, version: newVersion, changed: newVersion !== record.version }
  }

  async link(input: RecordSessionInput): Promise<RecordMutationResult> {
    return this.changeSession(input, true)
  }

  async unlink(input: RecordSessionInput): Promise<RecordMutationResult> {
    return this.changeSession(input, false)
  }

  /** 删除一整天的记录文件。 */
  async remove(input: RecordRemoveInput): Promise<RecordRemoveResult> {
    const date = this.checkDate(input.date)
    const version = requireText(input.version, 'version')
    const path = this.pathOf(date)
    const record = await this.load(date)
    checkVersion(path, version, record.version)
    await removeFile(path, version)
    return { date, path, version: record.version, deleted: true }
  }

  /** 删除当天的一条 `###` 记录；其余条目和头部保持不变。 */
  async removeEntry(input: RecordEntryRemoveInput): Promise<RecordMutationResult> {
    const date = this.checkDate(input.date)
    const version = requireText(input.version, 'version')
    const heading = requireText(input.heading, 'heading')
    const path = this.pathOf(date)
    const record = await this.load(date)
    checkVersion(path, version, record.version)

    const matches = record.entries.filter((entry) => entry.heading === heading)
    if (matches.length === 0) {
      throw new NotFoundError(path, `没有条目 ### ${heading}`)
    }
    if (matches.length > 1) {
      throw new AmbiguousError(path, `### ${heading}`, matches.length)
    }
    const entry = matches[0]!
    const before = record.body.slice(0, entry.start).replace(/\n+$/, '')
    const after = record.body.slice(entry.end).replace(/^\n+/, '')
    const body = after ? `${before}\n\n${after}` : `${before}\n`
    const newVersion = await writeDocument(path, record.meta, body, record.version)
    return { date, path, version: newVersion, changed: true }
  }

  private async changeSession(
    input: RecordSessionInput,
    add: boolean,
  ): Promise<RecordMutationResult> {
    const date = this.checkDate(input.date)
    const session = requireText(input.session, 'session', 200)
    if (/\s/.test(session)) {
      throw new ValidationError([new FieldError('session', '不能包含空白')])
    }
    if (input.version !== undefined) requireText(input.version, 'version')
    const path = this.pathOf(date)
    let lastConflict: ConflictError | undefined

    for (let attempt = 0; attempt < RETRIES; attempt += 1) {
      const record = await this.load(date)
      if (input.version !== undefined) {
        checkVersion(path, input.version, record.version)
      }
      const present = record.sessions.includes(session)
      if (present === add) {
        return { date, path, version: record.version, changed: false }
      }
      const sessions = add
        ? [...record.sessions, session]
        : record.sessions.filter((item) => item !== session)
      const meta = { ...record.meta, sessions }
      try {
        const version = await writeDocument(path, meta, record.body, record.version)
        return { date, path, version, changed: true }
      } catch (error) {
        if (error instanceof ConflictError && input.version === undefined) {
          lastConflict = error
          continue
        }
        throw error
      }
    }
    throw lastConflict ?? new ConflictError(path, null, null)
  }

  private insertEntry(body: string, text: string, at: string, path: string): string {
    for (const entry of this.parseEntries(body, path)) {
      if (entry.time && entry.time > at) {
        const block = `${text.trimEnd()}\n\n`
        return body.slice(0, entry.start) + block + body.slice(entry.start)
      }
    }
    return this.appendEntry(body, text, path)
  }

  private appendEntry(body: string, text: string, path: string): string {
    const [start, end] = this.sectionBounds(body, '记录', path)
    const section = body.slice(start, end).replace(/\n+$/, '')
    const newSection = section.trim() ? `${section}\n\n${text}` : `\n${text}`
    return body.slice(0, start) + newSection + (end < body.length ? '\n' : '') + body.slice(end)
  }

  private replaceH1(body: string, title: string): string {
    const newline = body.indexOf('\n')
    const rest = newline >= 0 ? body.slice(newline + 1) : ''
    return `# ${title}\n${rest}`
  }

  private replaceSummary(body: string, summary: string, path: string): string {
    const [start, end] = this.sectionBounds(body, '今日摘要', path)
    const section = `\n${summary}\n${end < body.length ? '\n' : ''}`
    return body.slice(0, start) + section + body.slice(end)
  }

  private replaceEntry(
    body: string,
    heading: string,
    content: string | undefined,
    path: string,
    newHeading?: string,
  ): string {
    const entries = this.parseEntries(body, path)
    const matches = entries.filter((entry) => entry.heading === heading)
    if (matches.length === 0) {
      throw new NotFoundError(path, `没有条目 ### ${heading}`)
    }
    if (matches.length > 1) {
      throw new AmbiguousError(path, `### ${heading}`, matches.length)
    }
    const entry = matches[0]!
    const target = newHeading ?? heading
    if (target !== heading && entries.some((item) => item.heading === target)) {
      throw new ValidationError([new FieldError('newHeading', `条目已存在：${target}`)])
    }
    if (content === undefined) {
      const block = body.slice(entry.start, entry.end)
      const newline = block.indexOf('\n')
      const lineEnd = newline < 0 ? block.length : newline
      return body.slice(0, entry.start) + `### ${target}` + block.slice(lineEnd) + body.slice(entry.end)
    }
    const block = `### ${target}\n\n${content}\n${entry.end < body.length ? '\n' : ''}`
    return body.slice(0, entry.start) + block + body.slice(entry.end)
  }
}
