/**
 * 经验存储：只有 Active / Expired 两个状态。
 *
 * 状态完全由文件夹决定，不记录引用正负向，也没有自动升降格；阅读数单独存于状态目录。
 * 新建进 Active；过时或失效时移入 Expired，保留正文、来源和阅读数。
 */

import { readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { checkVersion, remove as removeFile } from '../file-base/core.ts'
import { createDocument, readDocument, writeDocumentAt } from '../file-base/document.ts'
import { AmbiguousError, ConflictError, InvalidDocumentError, NotFoundError } from '../file-base/errors.ts'
import { FieldError, ValidationError } from './errors.ts'
import { resolvePin } from './pin.ts'
import { withLock } from './lock.ts'
import { clearViewBestEffort, readViews } from './status.ts'
import {
  charLength,
  firstLine,
  isPlainObject,
  localDate,
  normalizeTags,
  parseH2Sections,
  readDate,
  renderH2Sections,
  requireSectionText,
  requireSources,
  requireText,
  slugOf,
} from './validation.ts'
import type { EntrySummaryBase } from './types.ts'

export const EXPERIENCE_STATUSES = ['active', 'expired'] as const
export type ExperienceStatus = (typeof EXPERIENCE_STATUSES)[number]
export const EXPERIENCE_SORTS = ['update_time', 'title', 'id', 'views'] as const
export type ExperienceSort = (typeof EXPERIENCE_SORTS)[number]

const PATH_RE = /^E(\d+)-(.+)\.md$/
const ID_RE = /^E(\d+)$/
const MAX_FILE_NAME = 80
const TAGS_MIN = 2
const TAGS_MAX = 8
const CONTENT_SECTIONS = ['概览', '经验', '适用范围', '限制'] as const
const CHANGE_SECTION = '变更记录'
const SECTION_ORDER = [...CONTENT_SECTIONS, CHANGE_SECTION] as const
const UPDATE_KEYS = new Set([
  'title',
  'tags',
  'sources',
  'sections',
  'changeNote',
  'pinned',
  'pinnedReason',
])
const FOLDERS: Record<ExperienceStatus, string> = {
  active: 'Active',
  expired: 'Expired',
}

const ALLOWED_META = new Set([
  'title',
  'tags',
  'sources',
  'create_time',
  'update_time',
  'last_verified',
  'expired_at',
  'expired_reason',
  'superseded_by',
  'pinned',
  'pinned_reason',
])

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function sameSections(left: Record<string, string>, right: Record<string, string>): boolean {
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key) => right[key] === left[key])
  )
}

export interface ExperienceSummary extends EntrySummaryBase {
  status: ExperienceStatus
  views: number
  lastVerified: string
  expiredAt?: string
}

export interface ExperienceView extends ExperienceSummary {
  meta: Record<string, unknown>
  sections: Record<string, string>
  body: string
}

export interface ExperienceUpdate {
  title?: string
  tags?: string[]
  sources?: string[]
  sections?: Record<string, string>
  changeNote?: string
  pinned?: boolean
  pinnedReason?: string
}

export interface ExperienceCreate {
  title: string
  tags: string[]
  sources: string[]
  sections: Record<string, string>
}

export interface ExperienceRemoveResult {
  id: string
  path: string
  version: string
  deleted: true
}

export interface ExperienceListOptions {
  status?: ExperienceStatus | 'all'
  tag?: string
  query?: string
  sort?: ExperienceSort
  reverse?: boolean
  limit?: number
  minViews?: number
  /** 附带全文正文（供检索建索引用，面板列表不要开） */
  includeBody?: boolean
}

export interface ExperienceSearchOptions {
  includeExpired?: boolean
  tag?: string
  limit?: number
}

export type ExperienceListItem = ExperienceSummary & { body?: string }

export interface ExperienceListResult {
  items: ExperienceListItem[]
  diagnostics: Array<{ path: string; message: string }>
}

interface LoadedEntry {
  status: ExperienceStatus
  path: string
  meta: Record<string, unknown>
  body: string
  version: string
  sections: Record<string, string>
}

export class ExperienceStore {
  constructor(
    readonly root: string,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  private get base(): string {
    return join(this.root, 'experience')
  }

  private folder(status: ExperienceStatus): string {
    return join(this.base, FOLDERS[status])
  }

  private async files(statuses: readonly ExperienceStatus[]): Promise<Array<{ status: ExperienceStatus; path: string }>> {
    const result: Array<{ status: ExperienceStatus; path: string }> = []
    for (const status of statuses) {
      let names: string[]
      try {
        names = await readdir(this.folder(status))
      } catch {
        continue
      }
      for (const name of names) {
        if (PATH_RE.test(name)) result.push({ status, path: join(this.folder(status), name) })
      }
    }
    return result
  }

  private idFromPath(path: string): string {
    const match = PATH_RE.exec(basename(path))
    if (!match) throw new InvalidDocumentError(`${path}: 文件名必须是 E序号-结论.md`)
    return `E${match[1]}`
  }

  private statusOf(path: string): ExperienceStatus {
    const folder = basename(join(path, '..'))
    return folder === 'Active' ? 'active' : 'expired'
  }

  private today(): string {
    return localDate(this.clock())
  }

  private writeSections(value: unknown): Record<string, string> {
    if (!isPlainObject(value)) {
      throw new ValidationError([new FieldError('sections', '必须是对象')])
    }
    const result: Record<string, string> = {}
    for (const [name, text] of Object.entries(value)) {
      if (!(CONTENT_SECTIONS as readonly string[]).includes(name)) {
        throw new ValidationError([
          new FieldError('sections', `不能写这些节：${name}；变更记录由程序维护`),
        ])
      }
      result[name] = requireSectionText(text, `sections.${name}`)
    }
    return result
  }

  private validateLoaded(path: string, rawMeta: Record<string, unknown>, body: string): Record<string, unknown> {
    const meta = { ...rawMeta }
    const unknown = Object.keys(meta).filter((key) => !ALLOWED_META.has(key))
    if (unknown.length > 0) {
      throw new InvalidDocumentError(`${path}: 多出字段 ${unknown.sort().join('、')}`)
    }

    const id = this.idFromPath(path)
    const title = requireText(meta.title, 'title')
    meta.title = title

    let expectedName: string
    try {
      expectedName = `E${id.slice(1)}-${slugOf(title)}.md`
    } catch (error) {
      throw new InvalidDocumentError(`${path}: title 不能生成文件名：${String(error)}`)
    }
    if (basename(path) !== expectedName) {
      throw new InvalidDocumentError(`${path}: 文件名和 title 不一致，应为 ${expectedName}`)
    }
    if (charLength(basename(path)) > MAX_FILE_NAME) {
      throw new InvalidDocumentError(`${path}: 文件名超过 ${MAX_FILE_NAME} 字`)
    }

    try {
      meta.tags = normalizeTags(meta.tags, TAGS_MIN, TAGS_MAX)
      meta.sources = requireSources(meta.sources)
      const createTime = readDate(meta.create_time, 'create_time', true)
      const updateTime = readDate(meta.update_time, 'update_time', true)
      const lastVerified = readDate(meta.last_verified, 'last_verified', true)
      if (createTime && updateTime && updateTime < createTime) {
        throw new ValidationError([new FieldError('update_time', '不能早于 create_time')])
      }
      meta.create_time = createTime
      meta.update_time = updateTime
      meta.last_verified = lastVerified
    } catch (error) {
      if (error instanceof InvalidDocumentError) throw error
      throw new InvalidDocumentError(`${path}: ${String(error)}`)
    }

    const status = this.statusOf(path)
    const expiredAt = readDate(meta.expired_at, 'expired_at')
    const expiredReason = meta.expired_reason
    const supersededBy = meta.superseded_by
    if (supersededBy !== undefined && (typeof supersededBy !== 'string' || !ID_RE.test(supersededBy))) {
      throw new InvalidDocumentError(`${path}: superseded_by 必须是 E 号`)
    }
    if (status === 'expired') {
      if (!expiredAt) throw new InvalidDocumentError(`${path}: Expired 里必须有 expired_at`)
      if (typeof expiredReason !== 'string' || !expiredReason.trim()) {
        throw new InvalidDocumentError(`${path}: Expired 里必须有 expired_reason`)
      }
      meta.expired_at = expiredAt
    } else if (expiredAt !== null || expiredReason !== undefined || supersededBy !== undefined) {
      throw new InvalidDocumentError(`${path}: 非 Expired 不能有 expired_at/expired_reason/superseded_by`)
    }

    const pinned = meta.pinned
    if (pinned !== undefined && typeof pinned !== 'boolean') {
      throw new InvalidDocumentError(`${path}: pinned 必须是 true 或 false`)
    }
    const pinnedReason = meta.pinned_reason
    if (pinned === true) {
      if (typeof pinnedReason !== 'string' || !pinnedReason.trim()) {
        throw new InvalidDocumentError(`${path}: pinned: true 时必须有 pinned_reason`)
      }
      if (/[\r\n]/.test(pinnedReason)) {
        throw new InvalidDocumentError(`${path}: pinned_reason 必须是单行`)
      }
      meta.pinned_reason = pinnedReason.trim()
    } else if (pinnedReason !== undefined) {
      throw new InvalidDocumentError(`${path}: 没有置顶时不能有 pinned_reason`)
    }

    const { sections, order } = parseH2Sections(path, body)
    const expected = SECTION_ORDER.filter((name) => order.includes(name))
    if (order.length !== expected.length || order.some((name, index) => name !== expected[index])) {
      throw new InvalidDocumentError(`${path}: 小节顺序必须是 ${SECTION_ORDER.join('、')}`)
    }
    for (const name of CONTENT_SECTIONS) {
      if (!sections[name]) throw new InvalidDocumentError(`${path}: 缺必填小节 ${name}`)
    }
    if (CHANGE_SECTION in sections && !sections[CHANGE_SECTION]) {
      throw new InvalidDocumentError(`${path}: 小节 ${CHANGE_SECTION} 不能为空`)
    }
    return meta
  }

  private async load(status: ExperienceStatus, path: string): Promise<LoadedEntry> {
    const [rawMeta, body, version] = await readDocument(path)
    const meta = this.validateLoaded(path, rawMeta, body)
    const { sections } = parseH2Sections(path, body)
    return { status, path, meta, body, version, sections }
  }

  private view(entry: LoadedEntry, views = 0): ExperienceView {
    return {
      ...this.summary(entry, views),
      meta: { ...entry.meta },
      sections: { ...entry.sections },
      body: entry.body,
    }
  }

  private summary(entry: LoadedEntry, views = 0): ExperienceSummary {
    const meta = entry.meta
    return {
      id: this.idFromPath(entry.path),
      title: String(meta.title),
      status: entry.status,
      tags: [...(meta.tags as string[])],
      sources: [...(meta.sources as string[])],
      path: entry.path,
      version: entry.version,
      createTime: String(meta.create_time),
      updateTime: String(meta.update_time),
      pinned: meta.pinned === true,
      ...(meta.pinned_reason === undefined ? {} : { pinnedReason: String(meta.pinned_reason) }),
      preview: firstLine(entry.sections['概览']),
      views,
      lastVerified: String(meta.last_verified),
      ...(meta.expired_at === null || meta.expired_at === undefined ? {} : { expiredAt: String(meta.expired_at) }),
    }
  }

  private statuses(status: ExperienceStatus | 'all'): ExperienceStatus[] {
    return status === 'all' ? [...EXPERIENCE_STATUSES] : [status]
  }

  private validateListOptions(options: ExperienceListOptions): Required<Pick<ExperienceListOptions, 'status' | 'sort' | 'reverse'>> & ExperienceListOptions {
    const status = options.status ?? 'active'
    if (!['all', ...EXPERIENCE_STATUSES].includes(status)) {
      throw new ValidationError([new FieldError('status', '只能是 active/expired/all')])
    }
    const sort = options.sort ?? 'update_time'
    if (!EXPERIENCE_SORTS.includes(sort)) {
      throw new ValidationError([new FieldError('sort', `只能是 ${EXPERIENCE_SORTS.join('、')}`)])
    }
    if (options.limit !== undefined && (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 500)) {
      throw new ValidationError([new FieldError('limit', '必须是 1-500 的整数')])
    }
    if (options.minViews !== undefined && (!Number.isInteger(options.minViews) || options.minViews < 0)) {
      throw new ValidationError([new FieldError('minViews', '必须是非负整数')])
    }
    if (options.tag !== undefined) requireText(options.tag, 'tag')
    if (options.query !== undefined) requireText(options.query, 'query')
    return { status, sort, reverse: options.reverse ?? false, ...options }
  }

  /** 扫描列表；格式错误的文件跳过并记入 diagnostics，不影响其它条目。 */
  async listResult(options: ExperienceListOptions = {}): Promise<ExperienceListResult> {
    const opts = this.validateListOptions(options)
    const needle = opts.query?.toLowerCase()
    const items: ExperienceListItem[] = []
    const diagnostics: ExperienceListResult['diagnostics'] = []
    const views = await readViews(this.root)
    for (const file of await this.files(this.statuses(opts.status))) {
      let entry: LoadedEntry
      try {
        entry = await this.load(file.status, file.path)
      } catch (error) {
        diagnostics.push({ path: file.path, message: String(error) })
        continue
      }
      const id = this.idFromPath(entry.path)
      const summary = this.summary(entry, views[`experience:${id}`] ?? 0)
      if (opts.minViews !== undefined && summary.views < opts.minViews) continue
      if (opts.tag !== undefined && !summary.tags.includes(opts.tag)) continue
      if (needle !== undefined) {
        const text = [summary.title, basename(file.path, '.md'), summary.tags.join(' '), entry.body]
          .join('\n')
          .toLowerCase()
        if (!text.includes(needle)) continue
      }
      items.push(opts.includeBody === true ? { ...summary, body: entry.body } : summary)
    }

    const direction = opts.reverse ? -1 : 1
    items.sort((left, right) => {
      if (opts.sort === 'title') return left.title.localeCompare(right.title) * direction
      if (opts.sort === 'id') {
        return (Number(left.id.slice(1)) - Number(right.id.slice(1))) * direction
      }
      if (opts.sort === 'views') return (left.views - right.views) * direction
      return (
        left.updateTime.localeCompare(right.updateTime) * direction ||
        Number(left.id.slice(1)) - Number(right.id.slice(1))
      )
    })
    return {
      items: opts.limit === undefined ? items : items.slice(0, opts.limit),
      diagnostics,
    }
  }

  async list(options: ExperienceListOptions = {}): Promise<ExperienceListItem[]> {
    return (await this.listResult(options)).items
  }

  private async find(id: string): Promise<LoadedEntry> {
    if (!ID_RE.test(id)) throw new ValidationError([new FieldError('id', '格式必须是 E1')])
    const number = Number(id.slice(1))
    const matches: LoadedEntry[] = []
    for (const file of await this.files(EXPERIENCE_STATUSES)) {
      const match = PATH_RE.exec(basename(file.path))
      if (match && Number(match[1]) === number) {
        matches.push(await this.load(file.status, file.path))
      }
    }
    if (matches.length === 0) throw new NotFoundError(this.base, `没有经验 ${id}`)
    if (matches.length > 1) throw new AmbiguousError(this.base, id, matches.length)
    return matches[0] as LoadedEntry
  }

  async get(id: string): Promise<ExperienceView> {
    const entry = await this.find(id)
    return this.view(entry, (await readViews(this.root))[`experience:${id}`] ?? 0)
  }

  private async nextId(): Promise<string> {
    let highest = 0
    for (const file of await this.files(EXPERIENCE_STATUSES)) {
      const match = PATH_RE.exec(basename(file.path))
      if (match) highest = Math.max(highest, Number(match[1]))
    }
    if (highest >= 9999) {
      throw new ValidationError([new FieldError('id', 'E 号已用完')])
    }
    return `E${highest + 1}`
  }

  /** 新建一条经验，直接进入 Active。 */
  async create(input: ExperienceCreate): Promise<ExperienceView> {
    const title = requireText(input.title, 'title')
    const tags = normalizeTags(input.tags, TAGS_MIN, TAGS_MAX)
    const sources = requireSources(input.sources)
    const written = this.writeSections(input.sections)
    for (const name of CONTENT_SECTIONS) {
      if (!(written[name] ?? '').trim()) {
        throw new ValidationError([new FieldError(`sections.${name}`, '不能为空')])
      }
    }
    const today = this.today()

    return withLock(`${this.root}:experience`, async () => {
      let last: ConflictError | undefined
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const id = await this.nextId()
        const fileName = `${id}-${slugOf(title)}.md`
        if (charLength(fileName) > MAX_FILE_NAME) {
          throw new ValidationError([new FieldError('title', `E 号加标题最多 ${MAX_FILE_NAME} 字`)])
        }
        const path = join(this.folder('active'), fileName)
        const bodySections = {
          ...written,
          [CHANGE_SECTION]: `- ${today} 建为 ${id}（Active）。`,
        }
        const meta = {
          title,
          tags,
          sources,
          create_time: today,
          update_time: today,
          last_verified: today,
        }
        const body = renderH2Sections(SECTION_ORDER, bodySections)
        try {
          const version = await createDocument(path, meta, body)
          // 编号可能复用刚删除的最高号；清掉那次清理失败遗留的旧计数。
          await clearViewBestEffort(this.root, 'experience', id)
          const views = (await readViews(this.root))[`experience:${id}`] ?? 0
          return this.view({
            status: 'active',
            path,
            meta,
            body,
            version,
            sections: bodySections,
          }, views)
        } catch (error) {
          if (error instanceof ConflictError) {
            last = error
            continue
          }
          throw error
        }
      }
      throw last ?? new ConflictError(this.base, null, null)
    })
  }

  /** 修改标题、标签、来源或正文小节；条目保持 Active，保留阅读数。 */
  async update(id: string, expectedVersion: string, patch: ExperienceUpdate): Promise<ExperienceView> {
    if (!isPlainObject(patch)) {
      throw new ValidationError([new FieldError('patch', '必须是对象')])
    }
    const unknown = Object.keys(patch).filter((key) => !UPDATE_KEYS.has(key))
    if (unknown.length > 0) {
      throw new ValidationError([new FieldError('patch', `不认识字段：${unknown.join('、')}`)])
    }

    const entry = await this.find(id)
    const views = (await readViews(this.root))[`experience:${id}`] ?? 0
    if (entry.status === 'expired') {
      throw new ValidationError([new FieldError('id', '已废弃，不能改；重新可用请新建 E 号')])
    }
    checkVersion(entry.path, expectedVersion, entry.version)

    const title =
      patch.title === undefined ? String(entry.meta.title) : requireText(patch.title, 'title')
    const tags =
      patch.tags === undefined
        ? [...(entry.meta.tags as string[])]
        : normalizeTags(patch.tags, TAGS_MIN, TAGS_MAX)
    const sources =
      patch.sources === undefined
        ? [...(entry.meta.sources as string[])]
        : requireSources(patch.sources)
    const sections = { ...entry.sections }
    if (patch.sections !== undefined) Object.assign(sections, this.writeSections(patch.sections))

    const currentPin = {
      pinned: entry.meta.pinned === true,
      ...(typeof entry.meta.pinned_reason === 'string'
        ? { pinnedReason: entry.meta.pinned_reason }
        : {}),
    }
    const pin = resolvePin(currentPin, patch)
    const pinChanged =
      pin.pinned !== currentPin.pinned || pin.pinnedReason !== currentPin.pinnedReason

    const contentChanged =
      title !== entry.meta.title ||
      !sameStrings(tags, entry.meta.tags as string[]) ||
      !sameStrings(sources, entry.meta.sources as string[]) ||
      !sameSections(sections, entry.sections)
    if (!contentChanged && !pinChanged) return this.view(entry, views)

    let today = ''
    if (contentChanged) {
      if (patch.changeNote === undefined) {
        throw new ValidationError([new FieldError('changeNote', '改了内容必须写 changeNote')])
      }
      const note = requireText(patch.changeNote, 'changeNote')
      today = this.today()
      const log = (sections[CHANGE_SECTION] ?? '').trim()
      const line = `- ${today} ${note}`
      sections[CHANGE_SECTION] = log ? `${log}\n${line}` : line
    }

    const fileName = `E${id.slice(1)}-${slugOf(title)}.md`
    if (charLength(fileName) > MAX_FILE_NAME) {
      throw new ValidationError([new FieldError('title', `E 号加标题最多 ${MAX_FILE_NAME} 字`)])
    }
    const newMeta: Record<string, unknown> = {
      ...entry.meta,
      title,
      tags,
      sources,
    }
    if (contentChanged) {
      newMeta.update_time = today
      newMeta.last_verified = today
    }
    if (pin.pinned) {
      newMeta.pinned = true
      newMeta.pinned_reason = pin.pinnedReason
    } else {
      delete newMeta.pinned
      delete newMeta.pinned_reason
    }

    const newBody = renderH2Sections(SECTION_ORDER, sections)
    const newPath = join(this.folder('active'), fileName)
    const newVersion = await writeDocumentAt(
      entry.path,
      newPath,
      newMeta,
      newBody,
      expectedVersion,
    )
    return this.view({
      status: 'active',
      path: newPath,
      meta: newMeta,
      body: newBody,
      version: newVersion,
      sections,
    }, views)
  }

  /** 把一条经验移入 Expired，保留正文和历史；可记录替代它的 E 号。 */
  async expire(
    id: string,
    expectedVersion: string,
    reason: string,
    supersededBy?: string,
  ): Promise<ExperienceView> {
    const entry = await this.find(id)
    const views = (await readViews(this.root))[`experience:${id}`] ?? 0
    if (entry.status === 'expired') {
      throw new ValidationError([new FieldError('id', '已废弃，不能重复废弃')])
    }
    checkVersion(entry.path, expectedVersion, entry.version)
    const expiredReason = requireText(reason, 'reason')
    if (supersededBy !== undefined && !ID_RE.test(supersededBy)) {
      throw new ValidationError([new FieldError('supersededBy', '格式必须是 E1')])
    }
    const today = this.today()
    const sections = { ...entry.sections }
    const log = (sections[CHANGE_SECTION] ?? '').trim()
    const line = `- ${today} 移入 Expired，原因：${expiredReason}`
    sections[CHANGE_SECTION] = log ? `${log}\n${line}` : line
    const newMeta: Record<string, unknown> = {
      ...entry.meta,
      update_time: today,
      expired_at: today,
      expired_reason: expiredReason,
    }
    if (supersededBy !== undefined) newMeta.superseded_by = supersededBy
    const newBody = renderH2Sections(SECTION_ORDER, sections)
    const newPath = join(this.folder('expired'), basename(entry.path))
    const newVersion = await writeDocumentAt(
      entry.path,
      newPath,
      newMeta,
      newBody,
      expectedVersion,
    )
    return this.view({
      status: 'expired',
      path: newPath,
      meta: newMeta,
      body: newBody,
      version: newVersion,
      sections,
    }, views)
  }

  /** 删除一条经验；版本不一致时拒绝。 */
  async remove(id: string, expectedVersion: string): Promise<ExperienceRemoveResult> {
    const entry = await this.find(id)
    checkVersion(entry.path, expectedVersion, entry.version)
    await removeFile(entry.path, expectedVersion)
    await clearViewBestEffort(this.root, 'experience', id)
    return { id, path: entry.path, version: entry.version, deleted: true }
  }

  async search(query: string, options: ExperienceSearchOptions = {}): Promise<ExperienceSummary[]> {
    const needle = requireText(query, 'query').toLowerCase()
    if (options.tag !== undefined) requireText(options.tag, 'tag')
    if (options.limit !== undefined && (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 500)) {
      throw new ValidationError([new FieldError('limit', '必须是 1-500 的整数')])
    }
    const statuses: ExperienceStatus[] = options.includeExpired ? [...EXPERIENCE_STATUSES] : ['active']
    const hits: ExperienceSummary[] = []
    const views = await readViews(this.root)
    for (const file of await this.files(statuses)) {
      let entry: LoadedEntry
      try {
        entry = await this.load(file.status, file.path)
      } catch {
        continue
      }
      const id = this.idFromPath(entry.path)
      const summary = this.summary(entry, views[`experience:${id}`] ?? 0)
      if (options.tag !== undefined && !summary.tags.includes(options.tag)) continue
      const text = [
        summary.title,
        basename(file.path, '.md'),
        summary.tags.join(' '),
        summary.sources.join(' '),
        entry.body,
      ].join('\n').toLowerCase()
      if (text.includes(needle)) hits.push(summary)
    }
    hits.sort((left, right) => Number(left.id.slice(1)) - Number(right.id.slice(1)))
    return options.limit === undefined ? hits : hits.slice(0, options.limit)
  }
}
