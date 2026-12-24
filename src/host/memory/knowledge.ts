/**
 * 知识只读接口（从 runtime/memory/knowledge/core.py 移植）。
 *
 * 列表、详情和搜索只读取 Markdown 与根目录 status/ 账本；阅读计数只由智能体的
 * 详情读取工具增加，服务层、面板和存储层读取本身不会写入。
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
  requireInt,
  requireSectionText,
  requireSources,
  requireText,
  slugOf,
} from './validation.ts'
import type { EntrySummaryBase, EntryViewBase } from './types.ts'

export const KNOWLEDGE_STATUSES = ['items', 'expired'] as const
export type KnowledgeStatus = (typeof KNOWLEDGE_STATUSES)[number]
export const KNOWLEDGE_SORTS = ['id', 'update_time', 'views'] as const
export type KnowledgeSort = (typeof KNOWLEDGE_SORTS)[number]

const PATH_RE = /^K(\d+)-(.+)\.md$/
const ID_RE = /^K(\d+)$/
const MAX_FILE_NAME = 80
const TAGS_MIN = 2
const TAGS_MAX = 8
const REQUIRED_SECTIONS = ['概览', '机制和事实', '适用条件', '局限性', '依据来源'] as const
const OPTIONAL_SECTIONS = ['概念和原理', '关键特征', '争议与未解决问题', '关联知识'] as const
const CONTENT_SECTIONS = new Set<string>([...REQUIRED_SECTIONS, ...OPTIONAL_SECTIONS])
const USAGE_SECTION = '使用记录'
const CHANGE_SECTION = '修改记录'
const UPDATE_KEYS = new Set([
  'title',
  'tags',
  'sources',
  'sections',
  'changeNote',
  'pinned',
  'pinnedReason',
])
const SECTION_ORDER = [
  '概览',
  '机制和事实',
  '概念和原理',
  '关键特征',
  '适用条件',
  '局限性',
  '争议与未解决问题',
  '关联知识',
  '依据来源',
  USAGE_SECTION,
  CHANGE_SECTION,
] as const

const ALLOWED_META = new Set([
  'title',
  'tags',
  'sources',
  // 旧文件可能仍带这两个字段；读取时容忍，之后写回时移除。
  'positive_uses',
  'negative_uses',
  'create_time',
  'update_time',
  'expired_at',
  'expired_reason',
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

export interface KnowledgeSummary extends EntrySummaryBase {
  status: KnowledgeStatus
  views: number
  expiredAt?: string
}

export interface KnowledgeView extends KnowledgeSummary {
  meta: Record<string, unknown>
  sections: Record<string, string>
  body: string
}

export interface KnowledgeUpdate {
  title?: string
  tags?: string[]
  sources?: string[]
  sections?: Record<string, string>
  changeNote?: string
  pinned?: boolean
  pinnedReason?: string
}

export interface KnowledgeCreate {
  title: string
  tags: string[]
  sources: string[]
  sections: Record<string, string>
}

export interface KnowledgeRemoveResult {
  id: string
  path: string
  version: string
  deleted: true
}

export interface KnowledgeListOptions {
  status?: KnowledgeStatus | 'all'
  tag?: string
  query?: string
  createdFrom?: string
  createdTo?: string
  updatedFrom?: string
  updatedTo?: string
  minViews?: number
  sort?: KnowledgeSort
  reverse?: boolean
  limit?: number
  /** 附带全文正文（供检索建索引用，面板列表不要开） */
  includeBody?: boolean
}

export interface KnowledgeSearchOptions {
  includeExpired?: boolean
  tag?: string
  limit?: number
}

export type KnowledgeListItem = KnowledgeSummary & { body?: string }

export interface KnowledgeListResult {
  items: KnowledgeListItem[]
  diagnostics: Array<{ path: string; message: string }>
}

interface LoadedEntry {
  status: KnowledgeStatus
  path: string
  meta: Record<string, unknown>
  body: string
  version: string
  sections: Record<string, string>
}

export class KnowledgeStore {
  constructor(
    readonly root: string,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  private get base(): string {
    return join(this.root, 'knowledge')
  }

  private get items(): string {
    return join(this.base, 'Items')
  }

  private get expired(): string {
    return join(this.base, 'Expired')
  }

  private folder(status: KnowledgeStatus): string {
    return status === 'items' ? this.items : this.expired
  }

  private async files(statuses: readonly KnowledgeStatus[]): Promise<Array<{ status: KnowledgeStatus; path: string }>> {
    const result: Array<{ status: KnowledgeStatus; path: string }> = []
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
    if (!match) throw new InvalidDocumentError(`${path}: 文件名必须是 K序号-结论.md`)
    return `K${match[1]}`
  }

  private statusOf(path: string): KnowledgeStatus {
    return basename(join(path, '..')) === 'Expired' ? 'expired' : 'items'
  }

  private today(): string {
    return localDate(this.clock())
  }

  private writeSections(value: unknown): { sections: Record<string, string>; remove: string[] } {
    if (!isPlainObject(value)) {
      throw new ValidationError([new FieldError('sections', '必须是对象')])
    }
    const sections: Record<string, string> = {}
    const remove: string[] = []
    for (const [name, text] of Object.entries(value)) {
      if (!CONTENT_SECTIONS.has(name)) {
        throw new ValidationError([
          new FieldError('sections', `不能写这些节：${name}；只能修改知识内容小节，修改记录由宿主追加`),
        ])
      }
      // 选填节传空字符串表示删除这一节；必填节仍然不能为空。
      if (typeof text === 'string' && text.trim() === '') {
        if (!(OPTIONAL_SECTIONS as readonly string[]).includes(name)) {
          throw new ValidationError([new FieldError(`sections.${name}`, '不能为空')])
        }
        remove.push(name)
        continue
      }
      sections[name] = requireSectionText(text, `sections.${name}`)
    }
    return { sections, remove }
  }

  private validateLoaded(path: string, rawMeta: Record<string, unknown>, body: string): LoadedEntry['meta'] {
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
      expectedName = `K${id.slice(1)}-${slugOf(title)}.md`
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
      if (meta.positive_uses !== undefined) requireInt(meta.positive_uses, 'positive_uses')
      if (meta.negative_uses !== undefined) requireInt(meta.negative_uses, 'negative_uses')
      const createTime = readDate(meta.create_time, 'create_time', true)
      const updateTime = readDate(meta.update_time, 'update_time', true)
      if (createTime && updateTime && updateTime < createTime) {
        throw new ValidationError([new FieldError('update_time', '不能早于 create_time')])
      }
      meta.create_time = createTime
      meta.update_time = updateTime
    } catch (error) {
      if (error instanceof InvalidDocumentError) throw error
      throw new InvalidDocumentError(`${path}: ${String(error)}`)
    }
    // 旧元数据仅用于读取兼容，不把已经废弃的引用计数继续写进 Markdown。
    delete meta.positive_uses
    delete meta.negative_uses

    const status = this.statusOf(path)
    const expiredAt = readDate(meta.expired_at, 'expired_at')
    const expiredReason = meta.expired_reason
    if (status === 'expired') {
      if (!expiredAt) throw new InvalidDocumentError(`${path}: Expired 里必须有 expired_at`)
      if (typeof expiredReason !== 'string' || !expiredReason.trim()) {
        throw new InvalidDocumentError(`${path}: Expired 里必须有 expired_reason`)
      }
      meta.expired_at = expiredAt
    } else if (expiredAt !== null || expiredReason !== undefined) {
      throw new InvalidDocumentError(`${path}: Items 里不能有 expired_at/expired_reason`)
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
    for (const name of REQUIRED_SECTIONS) {
      if (!sections[name]) throw new InvalidDocumentError(`${path}: 缺必填小节 ${name}`)
    }
    for (const name of [USAGE_SECTION, CHANGE_SECTION]) {
      if (name in sections && !sections[name]) {
        throw new InvalidDocumentError(`${path}: 小节 ${name} 不能为空`)
      }
    }
    return meta
  }

  private async load(status: KnowledgeStatus, path: string): Promise<LoadedEntry> {
    const [rawMeta, body, version] = await readDocument(path)
    const meta = this.validateLoaded(path, rawMeta, body)
    const { sections } = parseH2Sections(path, body)
    return { status, path, meta, body, version, sections }
  }

  private summary(entry: LoadedEntry, views = 0): KnowledgeSummary {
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
      ...(meta.expired_at === null || meta.expired_at === undefined ? {} : { expiredAt: String(meta.expired_at) }),
    }
  }

  /** 历史「使用记录」只为写回时保留原文；所有对外读取都不再暴露正负向日志。 */
  private visibleSections(entry: LoadedEntry): Record<string, string> {
    const sections = { ...entry.sections }
    delete sections[USAGE_SECTION]
    return sections
  }

  private visibleBody(entry: LoadedEntry): string {
    return USAGE_SECTION in entry.sections
      ? renderH2Sections(SECTION_ORDER, this.visibleSections(entry))
      : entry.body
  }

  private view(entry: LoadedEntry, views = 0): KnowledgeView {
    return {
      ...this.summary(entry, views),
      meta: { ...entry.meta },
      sections: this.visibleSections(entry),
      body: this.visibleBody(entry),
    }
  }

  private validateListOptions(options: KnowledgeListOptions): Required<Pick<KnowledgeListOptions, 'status' | 'sort' | 'reverse'>> & KnowledgeListOptions {
    const status = options.status ?? 'items'
    if (status !== 'items' && status !== 'expired' && status !== 'all') {
      throw new ValidationError([new FieldError('status', '只能是 items/expired/all')])
    }
    const sort = options.sort ?? 'id'
    if (!KNOWLEDGE_SORTS.includes(sort)) {
      throw new ValidationError([new FieldError('sort', `只能是 ${KNOWLEDGE_SORTS.join('、')}`)])
    }
    if (options.limit !== undefined && (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 500)) {
      throw new ValidationError([new FieldError('limit', '必须是 1-500 的整数')])
    }
    if (options.minViews !== undefined && (!Number.isInteger(options.minViews) || options.minViews < 0)) {
      throw new ValidationError([new FieldError('minViews', '必须是非负整数')])
    }
    if (options.tag !== undefined) requireText(options.tag, 'tag')
    if (options.query !== undefined) requireText(options.query, 'query')
    for (const field of ['createdFrom', 'createdTo', 'updatedFrom', 'updatedTo'] as const) {
      if (options[field] !== undefined) readDate(options[field], field)
    }
    return { status, sort, reverse: options.reverse ?? false, ...options }
  }

  /** 扫描列表；格式错误的文件跳过并记入 diagnostics，不影响其它条目。 */
  async listResult(options: KnowledgeListOptions = {}): Promise<KnowledgeListResult> {
    const opts = this.validateListOptions(options)
    const statuses: KnowledgeStatus[] = opts.status === 'all' ? [...KNOWLEDGE_STATUSES] : [opts.status]
    const needle = opts.query?.toLowerCase()
    const items: KnowledgeListItem[] = []
    const diagnostics: KnowledgeListResult['diagnostics'] = []
    const views = await readViews(this.root)

    for (const file of await this.files(statuses)) {
      let entry: LoadedEntry
      try {
        entry = await this.load(file.status, file.path)
      } catch (error) {
        diagnostics.push({ path: file.path, message: String(error) })
        continue
      }
      const id = this.idFromPath(entry.path)
      const summary = this.summary(entry, views[`knowledge:${id}`] ?? 0)
      if (opts.tag !== undefined && !summary.tags.includes(opts.tag)) continue
      if (needle !== undefined) {
        const text = [summary.title, basename(file.path, '.md'), summary.tags.join(' '), entry.body]
          .join('\n')
          .toLowerCase()
        if (!text.includes(needle)) continue
      }
      if (opts.createdFrom !== undefined && summary.createTime < opts.createdFrom) continue
      if (opts.createdTo !== undefined && summary.createTime > opts.createdTo) continue
      if (opts.updatedFrom !== undefined && summary.updateTime < opts.updatedFrom) continue
      if (opts.updatedTo !== undefined && summary.updateTime > opts.updatedTo) continue
      if (opts.minViews !== undefined && summary.views < opts.minViews) continue
      items.push(opts.includeBody === true ? { ...summary, body: this.visibleBody(entry) } : summary)
    }

    const direction = opts.reverse ? -1 : 1
    items.sort((left, right) => {
      if (opts.sort === 'id') {
        return (Number(left.id.slice(1)) - Number(right.id.slice(1))) * direction
      }
      if (opts.sort === 'update_time') {
        return left.updateTime.localeCompare(right.updateTime) * direction
      }
      return (left.views - right.views) * direction
    })
    return {
      items: opts.limit === undefined ? items : items.slice(0, opts.limit),
      diagnostics,
    }
  }

  async list(options: KnowledgeListOptions = {}): Promise<KnowledgeListItem[]> {
    return (await this.listResult(options)).items
  }

  private async find(id: string): Promise<LoadedEntry> {
    if (!ID_RE.test(id)) throw new ValidationError([new FieldError('id', '格式必须是 K1')])
    const number = Number(id.slice(1))
    const matches: LoadedEntry[] = []
    for (const file of await this.files(KNOWLEDGE_STATUSES)) {
      const match = PATH_RE.exec(basename(file.path))
      if (match && Number(match[1]) === number) {
        matches.push(await this.load(file.status, file.path))
      }
    }
    if (matches.length === 0) throw new NotFoundError(this.base, `没有知识 ${id}`)
    if (matches.length > 1) throw new AmbiguousError(this.base, id, matches.length)
    return matches[0] as LoadedEntry
  }

  async get(id: string): Promise<KnowledgeView> {
    const entry = await this.find(id)
    return this.view(entry, (await readViews(this.root))[`knowledge:${id}`] ?? 0)
  }

  private async nextId(): Promise<string> {
    let highest = 0
    for (const file of await this.files(KNOWLEDGE_STATUSES)) {
      const match = PATH_RE.exec(basename(file.path))
      if (match) highest = Math.max(highest, Number(match[1]))
    }
    if (highest >= 9999) {
      throw new ValidationError([new FieldError('id', 'K 号已用完')])
    }
    return `K${highest + 1}`
  }

  /** 新建一条知识，进入 Items；编号在 workspace 级串行分配。 */
  async create(input: KnowledgeCreate): Promise<KnowledgeView> {
    const title = requireText(input.title, 'title')
    const tags = normalizeTags(input.tags, TAGS_MIN, TAGS_MAX)
    const sources = requireSources(input.sources)
    const written = this.writeSections(input.sections)
    const sections = { ...written.sections }
    for (const name of REQUIRED_SECTIONS) {
      if (!(sections[name] ?? '').trim()) {
        throw new ValidationError([new FieldError(`sections.${name}`, '不能为空')])
      }
    }
    const today = this.today()

    return withLock(`${this.root}:knowledge`, async () => {
      let last: ConflictError | undefined
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const id = await this.nextId()
        const fileName = `${id}-${slugOf(title)}.md`
        if (charLength(fileName) > MAX_FILE_NAME) {
          throw new ValidationError([new FieldError('title', `K 号加标题最多 ${MAX_FILE_NAME} 字`)])
        }
        const path = join(this.items, fileName)
        const bodySections = {
          ...sections,
          [CHANGE_SECTION]: `- ${today} 建为 ${id}。`,
        }
        const meta = {
          title,
          tags,
          sources,
          create_time: today,
          update_time: today,
        }
        const body = renderH2Sections(SECTION_ORDER, bodySections)
        try {
          const version = await createDocument(path, meta, body)
          // 编号可能复用刚删除的最高号；清掉那次清理失败遗留的旧计数。
          await clearViewBestEffort(this.root, 'knowledge', id)
          const views = (await readViews(this.root))[`knowledge:${id}`] ?? 0
          return this.view({
            status: 'items',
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
      throw last ?? new ConflictError(this.items, null, null)
    })
  }

  /** 修改标题、标签、来源或正文小节；文件名随标题变化。 */
  async update(id: string, expectedVersion: string, patch: KnowledgeUpdate): Promise<KnowledgeView> {
    if (!isPlainObject(patch)) {
      throw new ValidationError([new FieldError('patch', '必须是对象')])
    }
    const unknown = Object.keys(patch).filter((key) => !UPDATE_KEYS.has(key))
    if (unknown.length > 0) {
      throw new ValidationError([new FieldError('patch', `不认识字段：${unknown.join('、')}`)])
    }

    const entry = await this.find(id)
    const views = (await readViews(this.root))[`knowledge:${id}`] ?? 0
    if (entry.status === 'expired') {
      throw new ValidationError([new FieldError('id', '已废弃，不能改；重新可用请新建 K 号')])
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
    if (patch.sections !== undefined) {
      const written = this.writeSections(patch.sections)
      Object.assign(sections, written.sections)
      for (const name of written.remove) delete sections[name]
    }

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

    const fileName = `K${id.slice(1)}-${slugOf(title)}.md`
    if (charLength(fileName) > MAX_FILE_NAME) {
      throw new ValidationError([new FieldError('title', `K 号加标题最多 ${MAX_FILE_NAME} 字`)])
    }
    const newMeta: Record<string, unknown> = {
      ...entry.meta,
      title,
      tags,
      sources,
    }
    if (contentChanged) newMeta.update_time = today
    if (pin.pinned) {
      newMeta.pinned = true
      newMeta.pinned_reason = pin.pinnedReason
    } else {
      delete newMeta.pinned
      delete newMeta.pinned_reason
    }
    const newBody = renderH2Sections(SECTION_ORDER, sections)
    const newPath = join(this.items, fileName)
    const newVersion = await writeDocumentAt(
      entry.path,
      newPath,
      newMeta,
      newBody,
      expectedVersion,
    )
    return this.view({
      status: 'items',
      path: newPath,
      meta: newMeta,
      body: newBody,
      version: newVersion,
      sections,
    }, views)
  }

  /** 把一条知识移入 Expired，保留正文和历史。 */
  async expire(id: string, expectedVersion: string, reason: string): Promise<KnowledgeView> {
    const entry = await this.find(id)
    const views = (await readViews(this.root))[`knowledge:${id}`] ?? 0
    if (entry.status === 'expired') {
      throw new ValidationError([new FieldError('id', '已废弃，不能重复废弃')])
    }
    checkVersion(entry.path, expectedVersion, entry.version)
    const expiredReason = requireText(reason, 'reason')
    const today = this.today()
    const sections = { ...entry.sections }
    const log = (sections[CHANGE_SECTION] ?? '').trim()
    const line = `- ${today} 移入 Expired，原因：${expiredReason}`
    sections[CHANGE_SECTION] = log ? `${log}\n${line}` : line
    const newMeta = {
      ...entry.meta,
      update_time: today,
      expired_at: today,
      expired_reason: expiredReason,
    }
    const newBody = renderH2Sections(SECTION_ORDER, sections)
    const newPath = join(this.expired, basename(entry.path))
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

  /** 删除一条知识；版本不一致时拒绝。 */
  async remove(id: string, expectedVersion: string): Promise<KnowledgeRemoveResult> {
    const entry = await this.find(id)
    checkVersion(entry.path, expectedVersion, entry.version)
    await removeFile(entry.path, expectedVersion)
    await clearViewBestEffort(this.root, 'knowledge', id)
    return { id, path: entry.path, version: entry.version, deleted: true }
  }

  async search(query: string, options: KnowledgeSearchOptions = {}): Promise<KnowledgeSummary[]> {
    const needle = requireText(query, 'query').toLowerCase()
    if (options.tag !== undefined) requireText(options.tag, 'tag')
    if (options.limit !== undefined && (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 500)) {
      throw new ValidationError([new FieldError('limit', '必须是 1-500 的整数')])
    }
    const statuses: KnowledgeStatus[] = options.includeExpired ? [...KNOWLEDGE_STATUSES] : ['items']
    const hits: KnowledgeSummary[] = []
    const views = await readViews(this.root)
    for (const file of await this.files(statuses)) {
      let entry: LoadedEntry
      try {
        entry = await this.load(file.status, file.path)
      } catch {
        continue
      }
      const id = this.idFromPath(entry.path)
      const summary = this.summary(entry, views[`knowledge:${id}`] ?? 0)
      if (options.tag !== undefined && !summary.tags.includes(options.tag)) continue
      const text = [
        summary.title,
        basename(file.path, '.md'),
        summary.tags.join(' '),
        summary.sources.join(' '),
        this.visibleBody(entry),
      ].join('\n').toLowerCase()
      if (text.includes(needle)) hits.push(summary)
    }
    hits.sort((left, right) => Number(left.id.slice(1)) - Number(right.id.slice(1)))
    return options.limit === undefined ? hits : hits.slice(0, options.limit)
  }
}
