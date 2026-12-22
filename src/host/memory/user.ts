/**
 * 用户认知：五个维度 + Hypotheses/Observed/Expired。
 *
 * 状态由目录表示；没有 BaseProfile，也没有 confidence 字段。
 * 一条认知就是一个 U 文件；状态流转时 U 号不变，文件换目录。
 */

import { readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'

import { checkVersion, remove as removeFile } from '../file-base/core.ts'
import { createDocument, readDocument, writeDocument } from '../file-base/document.ts'
import {
  AmbiguousError,
  ConflictError,
  InvalidDocumentError,
  NotFoundError,
} from '../file-base/errors.ts'
import {
  USER_BASE_SECTIONS,
  USER_DIMENSION_FOLDERS,
  USER_DIMENSIONS,
  USER_LOG_SECTION,
  USER_OBSERVED_AT,
  USER_OPTIONAL_SECTIONS,
  USER_QUEUE_FOLDERS,
  USER_SECTION_ORDER,
  USER_SOURCE_SECTION,
  USER_STATUSES,
  USER_VERIFY_SECTION,
  isUserDimension,
  isUserKind,
  isUserStatus,
} from '../../shared/user-cognition.ts'
import type { UserDimension, UserKind, UserStatus } from '../../shared/user-cognition.ts'
import { FieldError, ValidationError } from './errors.ts'
import {
  charLength,
  firstLine,
  isPlainObject,
  localDate,
  normalizeTags,
  parseH2Sections,
  readDate,
  renderH2Sections,
  requireText,
  slugOf,
} from './validation.ts'

const ID_RE = /^U(\d+)$/
const FILE_RE = /^(U\d+)-(.+)\.md$/
const RECORD_RE = /(?:^|\/)records\/(\d{6})\/(\d{4}-\d{2}-\d{2})\.md$/
const MAX_FILE_NAME = 80
const TAGS_MIN = 2
const TAGS_MAX = 8
const RETRIES = 3

export interface UserSummary {
  id: string
  title: string
  preview: string
  status: UserStatus
  kind: UserKind
  dimension: UserDimension
  tags: string[]
  sourceCount: number
  sourceDays: number
  createTime: string
  updateTime: string
  lastVerified: string
  confirmedAt?: string
  expiredAt?: string
  path: string
  version: string
}

export interface UserView extends UserSummary {
  meta: Record<string, unknown>
  sections: Record<string, string>
  body: string
}

export interface UserCreateInput {
  kind: UserKind
  dimension: UserDimension
  title: string
  tags: string[]
  sources: string[]
  sourceDate?: string | null
  sections: Record<string, string>
}

export interface UserUpdateInput {
  id: string
  version: string
  title?: string
  dimension?: UserDimension
  tags?: string[]
  sources?: string[]
  sourceDate?: string | null
  sections?: Record<string, string>
  changeNote?: string
}

export interface UserSourceInput {
  id: string
  version: string
  source: string
  sourceDate?: string | null
  note?: string
}

export interface UserConfirmInput {
  id: string
  version: string
  source: string
  sourceDate?: string | null
  note?: string
  dimension?: UserDimension
}

export interface UserExpireInput {
  id: string
  version: string
  reason: string
}

export type UserListItem = UserSummary & { body?: string }

export interface UserListResult {
  items: UserListItem[]
  diagnostics: Array<{ path: string; message: string }>
}

interface LoadedUser {
  id: string
  status: UserStatus
  path: string
  meta: Record<string, unknown>
  body: string
  version: string
  sections: Record<string, string>
  sourceDates: Record<string, string>
}

const locks = new Map<string, Promise<void>>()

async function withLock<T>(root: string, run: () => Promise<T>): Promise<T> {
  const previous = locks.get(root) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = previous.then(() => gate)
  locks.set(root, tail)
  await previous
  try {
    return await run()
  } finally {
    release()
    if (locks.get(root) === tail) locks.delete(root)
  }
}

function recordsDate(source: string): string | null {
  const match = RECORD_RE.exec(source)
  if (!match) return null
  const date = match[2] ?? ''
  return match[1] === date.replace(/-/g, '').slice(0, 6) ? date : null
}

function sameSourceDates(left: Record<string, string>, right: Record<string, string>): boolean {
  const leftKeys = Object.keys(left).sort()
  const rightKeys = Object.keys(right).sort()
  return leftKeys.length === rightKeys.length
    && leftKeys.every((key, index) => key === rightKeys[index] && left[key] === right[key])
}

export class UserStore {
  constructor(
    readonly root: string,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  private today(): string {
    return localDate(this.clock())
  }

  private base(): string {
    return join(this.root, 'user')
  }

  private folderOf(status: UserStatus, dimension: UserDimension): string {
    if (status === 'confirmed') return join(this.base(), USER_DIMENSION_FOLDERS[dimension])
    return join(this.base(), USER_QUEUE_FOLDERS[status])
  }

  private pathOf(status: UserStatus, id: string, title: string, dimension: UserDimension): string {
    const name = `${id}-${slugOf(title)}.md`
    if (charLength(name) > MAX_FILE_NAME) {
      throw new ValidationError([new FieldError('title', `U 号加标题最多 ${MAX_FILE_NAME} 字`)])
    }
    return join(this.folderOf(status, dimension), name)
  }

  private dimensionOfFolder(folder: string): UserDimension | null {
    for (const dimension of USER_DIMENSIONS) {
      if (folder === USER_DIMENSION_FOLDERS[dimension]) return dimension
    }
    return null
  }

  private validateTags(value: unknown): string[] {
    return normalizeTags(value, TAGS_MIN, TAGS_MAX)
  }

  private validateSources(value: unknown): string[] {
    if (!Array.isArray(value) || value.length === 0) {
      throw new ValidationError([new FieldError('sources', '至少一条')])
    }
    const sources: string[] = []
    for (const [index, source] of value.entries()) {
      const text = requireText(source, `sources[${index}]`)
      if (!sources.includes(text)) sources.push(text)
    }
    return sources
  }

  private mergeDates(
    sources: readonly string[],
    explicit?: Record<string, string> | null,
  ): Record<string, string> {
    const dates: Record<string, string> = {}
    for (const source of sources) {
      const value = explicit?.[source] ?? recordsDate(source)
      if (value) dates[source] = value
    }
    return dates
  }

  private sourceDateInput(value: unknown, field = 'sourceDate'): string | null {
    return readDate(value, field)
  }

  private datedSources(
    sources: readonly string[],
    sourceDate: string | null,
  ): Record<string, string> {
    const dates: Record<string, string> = {}
    for (const source of sources) {
      const parsed = recordsDate(source)
      if (parsed) dates[source] = parsed
      else if (sourceDate) dates[source] = sourceDate
      else {
        throw new ValidationError([
          new FieldError(
            'sourceDate',
            '会话 id、URL 这类来源看不出日期，需要显式传 sourceDate',
          ),
        ])
      }
    }
    const today = this.today()
    for (const date of Object.values(dates)) {
      if (date > today) {
        throw new ValidationError([new FieldError('sourceDate', `不能晚于今天 ${today}`)])
      }
    }
    return dates
  }

  private validateSections(
    kind: UserKind,
    value: unknown,
    mode: 'create' | 'patch',
  ): Record<string, string> {
    if (!isPlainObject(value)) {
      throw new ValidationError([new FieldError('sections', '必须是对象')])
    }
    const allowed = new Set([
      ...USER_BASE_SECTIONS[kind],
      ...USER_OPTIONAL_SECTIONS[kind],
    ])
    const result: Record<string, string> = {}
    for (const [name, text] of Object.entries(value)) {
      if (!allowed.has(name)) {
        throw new ValidationError([new FieldError('sections', `这一种 kind 不能写：${name}`)])
      }
      if (typeof text !== 'string') {
        throw new ValidationError([new FieldError(`sections.${name}`, '必须是文字')])
      }
      const clean = text.replace(/\r\n?/g, '\n').trim()
      if (!clean) {
        throw new ValidationError([new FieldError(`sections.${name}`, '不能为空')])
      }
      if (clean.split('\n').some((line) => /^ {0,3}##\s+/.test(line))) {
        throw new ValidationError([new FieldError(`sections.${name}`, '不能含二级标题 ##')])
      }
      result[name] = clean
    }
    if (mode === 'create') {
      const missing = USER_BASE_SECTIONS[kind].filter((name) => result[name] === undefined)
      if (missing.length > 0) {
        throw new ValidationError([new FieldError('sections', `缺：${missing.join('、')}`)])
      }
    }
    return result
  }

  private renderBody(kind: UserKind, sections: Record<string, string>): string {
    return renderH2Sections(USER_SECTION_ORDER[kind], sections)
  }

  private metaOf(options: {
    title: string
    kind: UserKind
    dimension: UserDimension
    tags: string[]
    sources: string[]
    sourceDates: Record<string, string>
    createTime: string
    updateTime: string
    lastVerified: string
    confirmedAt?: string
    expiredAt?: string
    expiredReason?: string
  }): Record<string, unknown> {
    const meta: Record<string, unknown> = {
      title: options.title,
      kind: options.kind,
      dimension: options.dimension,
      tags: options.tags,
      sources: options.sources,
    }
    if (Object.keys(options.sourceDates).length > 0) meta.source_dates = options.sourceDates
    meta.create_time = options.createTime
    meta.update_time = options.updateTime
    meta.last_verified = options.lastVerified
    if (options.confirmedAt !== undefined) meta.confirmed_at = options.confirmedAt
    if (options.expiredAt !== undefined) meta.expired_at = options.expiredAt
    if (options.expiredReason !== undefined) meta.expired_reason = options.expiredReason
    return meta
  }

  private async load(path: string, status: UserStatus): Promise<LoadedUser> {
    const [meta, rawBody, version] = await readDocument(path)
    const body = rawBody.replace(/\r\n?/g, '\n')
    try {
      const file = path.slice(path.lastIndexOf('/') + 1)
      const fileMatch = FILE_RE.exec(file)
      if (!fileMatch) throw new InvalidDocumentError(`${path}: 文件名必须是 U序号-结论.md`)
      const id = fileMatch[1] ?? ''
      if (!ID_RE.test(id)) throw new InvalidDocumentError(`${path}: U 号格式不对`)
      if (charLength(file) > MAX_FILE_NAME) {
        throw new InvalidDocumentError(`${path}: 文件名超过 ${MAX_FILE_NAME} 字`)
      }

      const allowed = new Set([
        'title',
        'kind',
        'dimension',
        'tags',
        'sources',
        'source_dates',
        'create_time',
        'update_time',
        'last_verified',
        'confirmed_at',
        'expired_at',
        'expired_reason',
      ])
      const unknown = Object.keys(meta).filter((key) => !allowed.has(key))
      if (unknown.length > 0) {
        throw new InvalidDocumentError(`${path}: 多出字段 ${unknown.join('、')}`)
      }
      const title = requireText(meta.title, 'title')
      if (fileMatch[2] !== slugOf(title)) {
        throw new InvalidDocumentError(`${path}: 文件名和 title 不一致`)
      }
      const kind = meta.kind
      if (!isUserKind(kind)) throw new InvalidDocumentError(`${path}: kind 不合法`)
      const dimension = meta.dimension
      if (!isUserDimension(dimension)) throw new InvalidDocumentError(`${path}: dimension 不合法`)
      const tags = this.validateTags(meta.tags)
      const sources = this.validateSources(meta.sources)
      const createTime = readDate(meta.create_time, 'create_time', true)
      const updateTime = readDate(meta.update_time, 'update_time', true)
      const lastVerified = readDate(meta.last_verified, 'last_verified', true)
      if (createTime === null || updateTime === null || lastVerified === null) {
        throw new InvalidDocumentError(`${path}: 日期字段不合法`)
      }
      if (updateTime < createTime) {
        throw new InvalidDocumentError(`${path}: update_time 早于 create_time`)
      }

      let sourceDates: Record<string, string> = {}
      if (meta.source_dates !== undefined) {
        if (!isPlainObject(meta.source_dates)) {
          throw new InvalidDocumentError(`${path}: source_dates 必须是「来源: 日期」映射`)
        }
        for (const [source, value] of Object.entries(meta.source_dates)) {
          if (!sources.includes(source)) {
            throw new InvalidDocumentError(`${path}: source_dates 里的来源不在 sources：${source}`)
          }
          const date = readDate(value, 'source_dates', true)
          if (date === null) throw new InvalidDocumentError(`${path}: source_dates 日期不合法`)
          sourceDates[source] = date
        }
      }
      sourceDates = this.mergeDates(sources, sourceDates)
      const sourceDays = new Set(Object.values(sourceDates)).size
      const confirmedAt = readDate(meta.confirmed_at, 'confirmed_at')
      const expiredAt = readDate(meta.expired_at, 'expired_at')
      const expiredReason = meta.expired_reason

      if (status === 'expired') {
        if (expiredAt === null) throw new InvalidDocumentError(`${path}: Expired 必须有 expired_at`)
        if (typeof expiredReason !== 'string' || !expiredReason.trim()) {
          throw new InvalidDocumentError(`${path}: Expired 必须有 expired_reason`)
        }
      } else if (expiredAt !== null || expiredReason !== undefined) {
        throw new InvalidDocumentError(`${path}: 非 Expired 不能有 expired_at/expired_reason`)
      }

      if (status === 'hypothesis' || status === 'observed') {
        if (kind !== 'pattern') throw new InvalidDocumentError(`${path}: ${status} 只能是 pattern`)
        if (confirmedAt !== null) throw new InvalidDocumentError(`${path}: ${status} 不能有 confirmed_at`)
        if (status === 'hypothesis' && sourceDays >= USER_OBSERVED_AT) {
          throw new InvalidDocumentError(`${path}: 来源已覆盖 ${USER_OBSERVED_AT} 天，应移到 Observed`)
        }
        if (status === 'observed' && sourceDays < USER_OBSERVED_AT) {
          throw new InvalidDocumentError(`${path}: Observed 的来源要覆盖 ${USER_OBSERVED_AT} 天`)
        }
      } else if (status === 'confirmed') {
        if (confirmedAt === null) throw new InvalidDocumentError(`${path}: confirmed 必须有 confirmed_at`)
        const folderName = basename(path.slice(0, path.lastIndexOf('/')))
        if (this.dimensionOfFolder(folderName) !== dimension) {
          throw new InvalidDocumentError(`${path}: dimension 和文件夹不一致`)
        }
      }

      const { sections, order } = parseH2Sections(path, body)
      const expected = USER_SECTION_ORDER[kind].filter((name) => order.includes(name))
      if (JSON.stringify(order) !== JSON.stringify(expected)) {
        throw new InvalidDocumentError(`${path}: 小节顺序必须是 ${USER_SECTION_ORDER[kind].join('、')}`)
      }
      for (const name of USER_BASE_SECTIONS[kind]) {
        if (!(sections[name] ?? '').trim()) {
          throw new InvalidDocumentError(`${path}: 缺必填小节 ${name}`)
        }
      }
      if (!(sections[USER_LOG_SECTION] ?? '').trim()) {
        throw new InvalidDocumentError(`${path}: 缺 ${USER_LOG_SECTION}`)
      }
      for (const name of USER_OPTIONAL_SECTIONS[kind]) {
        if (name in sections && !(sections[name] ?? '').trim()) {
          throw new InvalidDocumentError(`${path}: 小节 ${name} 不能为空`)
        }
      }

      return {
        id,
        status,
        path,
        meta: {
          ...meta,
          title,
          kind,
          dimension,
          tags,
          sources,
          create_time: createTime,
          update_time: updateTime,
          last_verified: lastVerified,
          ...(confirmedAt === null ? {} : { confirmed_at: confirmedAt }),
          ...(expiredAt === null ? {} : { expired_at: expiredAt }),
          ...(expiredReason === undefined ? {} : { expired_reason: expiredReason }),
        },
        body,
        version,
        sections,
        sourceDates,
      }
    } catch (error) {
      if (
        error instanceof InvalidDocumentError ||
        error instanceof ValidationError ||
        error instanceof AmbiguousError
      ) {
        throw new InvalidDocumentError(`${path}: ${String(error)}`)
      }
      throw error
    }
  }

  private summaryOf(item: LoadedUser): UserSummary {
    const sourceDates = item.sourceDates
    const kind = item.meta.kind as UserKind
    return {
      id: item.id,
      title: String(item.meta.title),
      preview: firstLine(item.sections[USER_SECTION_ORDER[kind][0] ?? '']),
      status: item.status,
      kind,
      dimension: item.meta.dimension as UserDimension,
      tags: item.meta.tags as string[],
      sourceCount: (item.meta.sources as string[]).length,
      sourceDays: new Set(Object.values(sourceDates)).size,
      createTime: String(item.meta.create_time),
      updateTime: String(item.meta.update_time),
      lastVerified: String(item.meta.last_verified),
      ...(item.meta.confirmed_at === undefined
        ? {}
        : { confirmedAt: String(item.meta.confirmed_at) }),
      ...(item.meta.expired_at === undefined
        ? {}
        : { expiredAt: String(item.meta.expired_at) }),
      path: item.path,
      version: item.version,
    }
  }

  private viewOf(item: LoadedUser): UserView {
    return {
      ...this.summaryOf(item),
      meta: { ...item.meta },
      sections: { ...item.sections },
      body: item.body,
    }
  }

  private async folders(): Promise<Array<{ status: UserStatus; path: string }>> {
    const result: Array<{ status: UserStatus; path: string }> = []
    for (const status of USER_STATUSES) {
      if (status === 'confirmed') {
        for (const dimension of USER_DIMENSIONS) {
          result.push({ status, path: join(this.base(), USER_DIMENSION_FOLDERS[dimension]) })
        }
      } else {
        result.push({ status, path: join(this.base(), USER_QUEUE_FOLDERS[status]) })
      }
    }
    return result
  }

  async list(options: { includeBody?: boolean } = {}): Promise<UserListResult> {
    const items: UserListItem[] = []
    const diagnostics: Array<{ path: string; message: string }> = []
    for (const folder of await this.folders()) {
      let names: string[]
      try {
        names = await readdir(folder.path)
      } catch {
        continue
      }
      for (const name of names.filter((entry) => entry.endsWith('.md'))) {
        const path = join(folder.path, name)
        try {
          const loaded = await this.load(path, folder.status)
          const summary = this.summaryOf(loaded)
          items.push(options.includeBody === true ? { ...summary, body: loaded.body } : summary)
        } catch (error) {
          diagnostics.push({ path, message: String(error) })
        }
      }
    }
    items.sort((left, right) => Number(left.id.slice(1)) - Number(right.id.slice(1)))
    return { items, diagnostics }
  }

  private async find(id: string): Promise<LoadedUser> {
    if (typeof id !== 'string' || !ID_RE.test(id)) {
      throw new ValidationError([new FieldError('id', '格式必须是 U1')])
    }
    const matches: LoadedUser[] = []
    for (const folder of await this.folders()) {
      let names: string[]
      try {
        names = await readdir(folder.path)
      } catch {
        continue
      }
      for (const name of names) {
        if (!name.startsWith(`${id}-`) || !name.endsWith('.md')) continue
        matches.push(await this.load(join(folder.path, name), folder.status))
      }
    }
    if (matches.length === 0) throw new NotFoundError(this.base(), `没有认知 ${id}`)
    if (matches.length > 1) throw new AmbiguousError(this.base(), id, matches.length)
    return matches[0]!
  }

  async get(id: string): Promise<UserView> {
    return this.viewOf(await this.find(id))
  }

  private async nextId(): Promise<string> {
    let highest = 0
    for (const folder of await this.folders()) {
      let names: string[]
      try {
        names = await readdir(folder.path)
      } catch {
        continue
      }
      for (const name of names) {
        const match = /^U(\d+)-/.exec(name)
        if (match) highest = Math.max(highest, Number(match[1]))
      }
    }
    if (highest >= 9999) {
      throw new ValidationError([new FieldError('id', 'U 号已用完')])
    }
    return `U${highest + 1}`
  }

  async create(input: UserCreateInput): Promise<UserView> {
    if (!isUserKind(input.kind)) {
      throw new ValidationError([new FieldError('kind', '只能是 fact/rule/pattern')])
    }
    if (!isUserDimension(input.dimension)) {
      throw new ValidationError([new FieldError('dimension', '维度不合法')])
    }
    const title = requireText(input.title, 'title')
    const tags = this.validateTags(input.tags)
    const sources = this.validateSources(input.sources)
    if (input.kind === 'pattern' && sources.length !== 1) {
      throw new ValidationError([new FieldError('sources', 'pattern 只能先带 1 条来源')])
    }
    const sourceDate = this.sourceDateInput(input.sourceDate)
    const dates = this.datedSources(sources, sourceDate)
    const sections = this.validateSections(input.kind, input.sections, 'create')
    const today = this.today()
    const status: UserStatus = input.kind === 'pattern' ? 'hypothesis' : 'confirmed'
    const bodySections: Record<string, string> = {
      ...sections,
      [USER_LOG_SECTION]:
        input.kind === 'pattern'
          ? `- ${today} 建为 Hypothesis，1 条来源。`
          : `- ${today} 建为 ${input.kind}（Confirmed）。`,
    }
    const body = this.renderBody(input.kind, bodySections)
    const meta = this.metaOf({
      title,
      kind: input.kind,
      dimension: input.dimension,
      tags,
      sources,
      sourceDates: dates,
      createTime: today,
      updateTime: today,
      lastVerified: today,
      ...(input.kind === 'pattern' ? {} : { confirmedAt: today }),
    })

    return withLock(this.root, async () => {
      let last: ConflictError | undefined
      for (let attempt = 0; attempt < RETRIES; attempt += 1) {
        const id = await this.nextId()
        const path = this.pathOf(status, id, title, input.dimension)
        try {
          const version = await createDocument(path, meta, body)
          return this.viewOf({
            id,
            status,
            path,
            meta: { ...meta },
            body,
            version,
            sections: bodySections,
            sourceDates: dates,
          })
        } catch (error) {
          if (error instanceof ConflictError) {
            last = error
            continue
          }
          throw error
        }
      }
      throw last ?? new ConflictError(this.base(), null, null)
    })
  }

  async update(input: UserUpdateInput): Promise<UserView> {
    const current = await this.find(input.id)
    if (current.status === 'expired') {
      throw new ValidationError([new FieldError('id', '已过期，不能改')])
    }
    checkVersion(current.path, input.version, current.version)
    const kind = current.meta.kind as UserKind
    const title = input.title === undefined ? String(current.meta.title) : requireText(input.title, 'title')
    const dimension = input.dimension === undefined
      ? (current.meta.dimension as UserDimension)
      : input.dimension
    if (!isUserDimension(dimension)) {
      throw new ValidationError([new FieldError('dimension', '维度不合法')])
    }
    const tags = input.tags === undefined ? (current.meta.tags as string[]) : this.validateTags(input.tags)
    const sections = { ...current.sections }
    if (input.sections !== undefined) {
      Object.assign(sections, this.validateSections(kind, input.sections, 'patch'))
    }
    const currentSources = current.meta.sources as string[]
    let sources = currentSources
    let sourceDates = current.sourceDates
    if (input.sources !== undefined) {
      sources = this.validateSources(input.sources)
      const explicitDate = input.sourceDate === undefined
        ? null
        : this.sourceDateInput(input.sourceDate)
      const nextDates: Record<string, string> = {}
      for (const source of sources) {
        const date = recordsDate(source) ?? current.sourceDates[source] ?? explicitDate
        if (date === null) {
          throw new ValidationError([
            new FieldError('sourceDate', '新来源看不出日期，需要显式传 sourceDate'),
          ])
        }
        nextDates[source] = date
      }
      const today = this.today()
      for (const date of Object.values(nextDates)) {
        if (date > today) {
          throw new ValidationError([new FieldError('sourceDate', `不能晚于今天 ${today}`)])
        }
      }
      sourceDates = nextDates
    } else if (input.sourceDate !== undefined) {
      throw new ValidationError([new FieldError('sourceDate', 'sourceDate 只能和 sources 一起用')])
    }
    const changed =
      title !== current.meta.title ||
      dimension !== current.meta.dimension ||
      JSON.stringify(tags) !== JSON.stringify(current.meta.tags) ||
      JSON.stringify(sources) !== JSON.stringify(currentSources) ||
      !sameSourceDates(sourceDates, current.sourceDates) ||
      JSON.stringify(sections) !== JSON.stringify(current.sections)
    if (!changed) {
      if (input.changeNote !== undefined) {
        throw new ValidationError([new FieldError('changeNote', '没有改动')])
      }
      return this.viewOf(current)
    }
    if (input.changeNote === undefined) {
      throw new ValidationError([new FieldError('changeNote', '改了内容必须写 changeNote')])
    }
    const note = requireText(input.changeNote, 'changeNote')
    const today = this.today()
    const log = (sections[USER_LOG_SECTION] ?? '').trim()
    sections[USER_LOG_SECTION] = log ? `${log}\n- ${today} ${note}` : `- ${today} ${note}`
    const meta = this.metaOf({
      title,
      kind,
      dimension,
      tags,
      sources,
      sourceDates,
      createTime: String(current.meta.create_time),
      updateTime: today,
      lastVerified: today,
      ...(current.meta.confirmed_at === undefined ? {} : { confirmedAt: String(current.meta.confirmed_at) }),
    })
    const body = this.renderBody(kind, sections)
    const { version, path } = await this.writeAtStatus(
      current,
      current.status,
      meta,
      body,
    )
    return this.viewOf({
      ...current,
      id: input.id,
      path,
      meta: { ...meta },
      body,
      version,
      sections,
      sourceDates,
    })
  }

  async addSource(input: UserSourceInput): Promise<UserView> {
    const current = await this.find(input.id)
    if (current.status === 'expired') {
      throw new ValidationError([new FieldError('id', '已过期，不能加来源')])
    }
    checkVersion(current.path, input.version, current.version)
    const kind = current.meta.kind as UserKind
    const source = requireText(input.source, 'source')
    const sources = current.meta.sources as string[]
    if (sources.includes(source)) {
      throw new ValidationError([new FieldError('source', '这条来源已经有了')])
    }
    const date = this.sourceDateInput(input.sourceDate) ?? recordsDate(source)
    if (date === null) {
      throw new ValidationError([
        new FieldError('sourceDate', '看不出这条来源的日期，需要显式传 sourceDate'),
      ])
    }
    if (date > this.today()) {
      throw new ValidationError([new FieldError('sourceDate', `不能晚于今天 ${this.today()}`)])
    }
    const nextSources = [...sources, source]
    const sourceDates = { ...current.sourceDates, [source]: date }
    const days = new Set(Object.values(sourceDates)).size
    const sections = { ...current.sections }
    const sourceLog = (sections[USER_SOURCE_SECTION] ?? '').trim()
    const marked = recordsDate(source) === date ? source : `${source}（${date}）`
    const line = `- ${marked}` + (input.note ? `：${requireText(input.note, 'note')}` : '')
    sections[USER_SOURCE_SECTION] = sourceLog ? `${sourceLog}\n${line}` : line
    let status = current.status
    if (status === 'hypothesis' && days >= USER_OBSERVED_AT) {
      status = 'observed'
      const verify = (sections[USER_VERIFY_SECTION] ?? '').trim()
      const verifyLine = `- ${this.today()} 来源覆盖 ${days} 天（共 ${nextSources.length} 条），升 Observed。`
      sections[USER_VERIFY_SECTION] = verify ? `${verify}\n${verifyLine}` : verifyLine
    }
    const meta = this.metaOf({
      title: String(current.meta.title),
      kind,
      dimension: current.meta.dimension as UserDimension,
      tags: current.meta.tags as string[],
      sources: nextSources,
      sourceDates,
      createTime: String(current.meta.create_time),
      updateTime: this.today(),
      lastVerified: this.today(),
      ...(current.meta.confirmed_at === undefined ? {} : { confirmedAt: String(current.meta.confirmed_at) }),
    })
    const body = this.renderBody(kind, sections)
    const { version, path } = await this.writeAtStatus(current, status, meta, body)
    return this.viewOf({
      ...current,
      status,
      path,
      meta: { ...meta },
      body,
      version,
      sections,
      sourceDates,
    })
  }

  async confirm(input: UserConfirmInput): Promise<UserView> {
    const current = await this.find(input.id)
    if (current.status !== 'observed') {
      throw new ValidationError([new FieldError('id', '只有 Observed 能 confirm')])
    }
    checkVersion(current.path, input.version, current.version)
    const kind = current.meta.kind as UserKind
    const source = requireText(input.source, 'source')
    const sources = current.meta.sources as string[]
    if (sources.includes(source)) {
      throw new ValidationError([new FieldError('source', '这条来源已经有了')])
    }
    const date = this.sourceDateInput(input.sourceDate) ?? recordsDate(source)
    if (date === null) {
      throw new ValidationError([
        new FieldError('sourceDate', '看不出这条来源的日期，需要显式传 sourceDate'),
      ])
    }
    if (date > this.today()) {
      throw new ValidationError([new FieldError('sourceDate', `不能晚于今天 ${this.today()}`)])
    }
    let note = input.note === undefined ? undefined : requireText(input.note, 'note')
    if (note) {
      for (const prefix of ['他确认：', '他确认:']) {
        if (note.startsWith(prefix)) {
          note = note.slice(prefix.length).trim() || undefined
          break
        }
      }
    }
    const dimension = input.dimension ?? (current.meta.dimension as UserDimension)
    if (!isUserDimension(dimension)) {
      throw new ValidationError([new FieldError('dimension', '维度不合法')])
    }
    const nextSources = [...sources, source]
    const sourceDates = { ...current.sourceDates, [source]: date }
    const sections = { ...current.sections }
    const sourceLog = (sections[USER_SOURCE_SECTION] ?? '').trim()
    const sourceLine = `- ${source}` + (note ? `：${note}` : '')
    sections[USER_SOURCE_SECTION] = sourceLog ? `${sourceLog}\n${sourceLine}` : sourceLine
    const verify = (sections[USER_VERIFY_SECTION] ?? '').trim()
    const verifyLine = `- ${this.today()} 他确认` + (note ? `：${note}` : '。')
    sections[USER_VERIFY_SECTION] = verify ? `${verify}\n${verifyLine}` : verifyLine
    const meta = this.metaOf({
      title: String(current.meta.title),
      kind,
      dimension,
      tags: current.meta.tags as string[],
      sources: nextSources,
      sourceDates,
      createTime: String(current.meta.create_time),
      updateTime: this.today(),
      lastVerified: this.today(),
      confirmedAt: this.today(),
    })
    const body = this.renderBody(kind, sections)
    const { version, path } = await this.writeAtStatus(current, 'confirmed', meta, body)
    return this.viewOf({
      ...current,
      status: 'confirmed',
      path,
      meta: { ...meta },
      body,
      version,
      sections,
      sourceDates,
    })
  }

  async expire(input: UserExpireInput): Promise<UserView> {
    const current = await this.find(input.id)
    if (current.status === 'expired') {
      throw new ValidationError([new FieldError('id', '已经过期')])
    }
    checkVersion(current.path, input.version, current.version)
    const reason = requireText(input.reason, 'reason')
    const sections = { ...current.sections }
    const log = (sections[USER_LOG_SECTION] ?? '').trim()
    const line = `- ${this.today()} 移入 Expired，原因：${reason}`
    sections[USER_LOG_SECTION] = log ? `${log}\n${line}` : line
    const meta = this.metaOf({
      title: String(current.meta.title),
      kind: current.meta.kind as UserKind,
      dimension: current.meta.dimension as UserDimension,
      tags: current.meta.tags as string[],
      sources: current.meta.sources as string[],
      sourceDates: current.sourceDates,
      createTime: String(current.meta.create_time),
      updateTime: this.today(),
      lastVerified: this.today(),
      ...(current.meta.confirmed_at === undefined ? {} : { confirmedAt: String(current.meta.confirmed_at) }),
      expiredAt: this.today(),
      expiredReason: reason,
    })
    const body = this.renderBody(current.meta.kind as UserKind, sections)
    const { version, path } = await this.writeAtStatus(current, 'expired', meta, body)
    return this.viewOf({
      ...current,
      status: 'expired',
      path,
      meta: { ...meta },
      body,
      version,
      sections,
    })
  }

  /** 删除一条用户认知；版本不一致时拒绝。 */
  async remove(
    id: string,
    expectedVersion: string,
  ): Promise<{ id: string; path: string; version: string; deleted: true }> {
    const current = await this.find(id)
    checkVersion(current.path, expectedVersion, current.version)
    await removeFile(current.path, expectedVersion)
    return { id, path: current.path, version: current.version, deleted: true }
  }

  private async writeAtStatus(
    current: LoadedUser,
    status: UserStatus,
    meta: Record<string, unknown>,
    body: string,
  ): Promise<{ version: string; path: string }> {
    const nextPath = this.pathOf(
      status,
      current.id,
      String(meta.title),
      meta.dimension as UserDimension,
    )
    if (nextPath === current.path) {
      return { version: await writeDocument(current.path, meta, body, current.version), path: current.path }
    }
    const version = await createDocument(nextPath, meta, body)
    try {
      await removeFile(current.path, current.version)
    } catch (error) {
      await removeFile(nextPath, version).catch(() => {})
      throw error
    }
    return { version, path: nextPath }
  }
}
