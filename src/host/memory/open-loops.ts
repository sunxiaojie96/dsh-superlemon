/**
 * open-loops：七个组共用一套读取、校验和写入逻辑。
 *
 * 组的差异来自 shared/open-loops.ts 的 GroupSpec；这里不按组写分支。
 * 转组按「用目标组内容新建，再删源文件」处理，不做字段或正文转换。
 */

import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { checkVersion, remove as removeFile } from '../file-base/core.ts'
import { createDocument, readDocument, writeDocument } from '../file-base/document.ts'
import {
  AmbiguousError,
  ConflictError,
  InvalidDocumentError,
  NotFoundError,
} from '../file-base/errors.ts'
import {
  OPEN_LOOP_GROUPS,
  OPEN_LOOP_SPECS,
  isOpenLoopGroup,
} from '../../shared/open-loops.ts'
import type { OpenLoopGroup, OpenLoopGroupSpec } from '../../shared/open-loops.ts'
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

const ID_RE = /^OL-\d{4}$/
const FILE_ID_RE = /^(OL-\d{4})-(.+)\.md$/
const TITLE_MAX = 80
const SUMMARY_MAX = 80
const SLUG_MAX = 60
const TAGS_MIN = 2
const TAGS_MAX = 5
const PRIORITIES = ['高', '中', '低'] as const
const SEQUENCE = '.sequence'
const RETRIES = 3

export type OpenLoopPriority = (typeof PRIORITIES)[number]

export interface OpenLoopSummary {
  id: string
  group: OpenLoopGroup
  title: string
  summary: string
  priority?: OpenLoopPriority
  due?: string
  dueReason?: string
  nextReview?: string
  reporter?: string
  tags: string[]
  createTime: string
  updateTime: string
  preview: string
  path: string
  version: string
}

export interface OpenLoopView extends OpenLoopSummary {
  meta: Record<string, unknown>
  sections: Record<string, string>
  body: string
}

export interface OpenLoopFields {
  title: string
  summary: string
  priority?: OpenLoopPriority | undefined
  due?: string | undefined
  dueReason?: string | undefined
  nextReview?: string | undefined
  reporter?: string | undefined
  tags: string[]
}

export interface OpenLoopCreatePayload {
  title: string
  summary: string
  priority?: OpenLoopPriority
  due?: string | null
  dueReason?: string | null
  nextReview?: string | null
  reporter?: string
  tags: string[]
  sections: Record<string, string>
}

export interface OpenLoopCreateInput extends OpenLoopCreatePayload {
  group: OpenLoopGroup
}

export interface OpenLoopUpdateInput {
  id: string
  version: string
  title?: string
  summary?: string
  priority?: OpenLoopPriority
  due?: string | null
  dueReason?: string | null
  nextReview?: string | null
  reporter?: string
  tags?: string[]
  sections?: Record<string, string>
  changeNote?: string
}

export interface OpenLoopReviewInput {
  id: string
  version: string
  note: string
  nextReview?: string | null
}

export interface OpenLoopRemoveInput {
  id: string
  version: string
}

export interface OpenLoopMoveInput {
  id: string
  version: string
  targetGroup: OpenLoopGroup
  create: OpenLoopCreatePayload
}

export interface OpenLoopRemoveResult {
  id: string
  group: OpenLoopGroup
  path: string
  version: string
  deleted: true
}

export interface OpenLoopListResult {
  items: OpenLoopSummary[]
  diagnostics: Array<{ path: string; message: string }>
}

interface LoadedOpenLoop {
  group: OpenLoopGroup
  spec: OpenLoopGroupSpec
  path: string
  meta: Record<string, unknown>
  body: string
  version: string
  fields: OpenLoopFields
  sections: Record<string, string>
}

const locks = new Map<string, Promise<void>>()

/** 同一记忆库内的 open-loops 写操作串行执行，避免 ID 和转组互相撞车。 */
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

function dateCompare(left: string, right: string): number {
  return left.localeCompare(right)
}

export class OpenLoopsStore {
  constructor(
    readonly root: string,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  private today(): string {
    return localDate(this.clock())
  }

  private base(): string {
    return join(this.root, 'open-loops')
  }

  private folder(spec: OpenLoopGroupSpec): string {
    return join(this.base(), spec.folder)
  }

  private pathOf(spec: OpenLoopGroupSpec, id: string, title: string): string {
    const slug = slugOf(title)
    if (charLength(slug) > SLUG_MAX) {
      throw new ValidationError([new FieldError('title', `文件名部分最多 ${SLUG_MAX} 字`)])
    }
    return join(this.folder(spec), `${id}-${slug}.md`)
  }

  private specOf(group: unknown): OpenLoopGroupSpec {
    if (!isOpenLoopGroup(group)) {
      throw new ValidationError([new FieldError('group', '只能是 N/A/B/C/D/W/S')])
    }
    return OPEN_LOOP_SPECS[group]
  }

  private validateFields(spec: OpenLoopGroupSpec, input: {
    title: unknown
    summary: unknown
    priority?: unknown
    due?: unknown
    dueReason?: unknown
    nextReview?: unknown
    reporter?: unknown
    tags: unknown
  }): OpenLoopFields {
    const title = requireText(input.title, 'title', TITLE_MAX)
    const summary = requireText(input.summary, 'summary', SUMMARY_MAX)

    let priority: OpenLoopPriority | undefined
    if (input.priority !== undefined && input.priority !== null) {
      if (!spec.priorityRequired) {
        throw new ValidationError([new FieldError('priority', '这一组不写 priority')])
      }
      if (!PRIORITIES.includes(input.priority as OpenLoopPriority)) {
        throw new ValidationError([new FieldError('priority', '只能是高/中/低')])
      }
      priority = input.priority as OpenLoopPriority
    } else if (spec.priorityRequired) {
      throw new ValidationError([new FieldError('priority', '必填')])
    }

    let due: string | undefined
    if (input.due !== undefined && input.due !== null && input.due !== '') {
      if (!spec.dueAllowed) {
        throw new ValidationError([new FieldError('due', '这一组不写 due')])
      }
      due = readDate(input.due, 'due') ?? undefined
    }

    let dueReason: string | undefined
    if (input.dueReason !== undefined && input.dueReason !== null && input.dueReason !== '') {
      dueReason = requireText(input.dueReason, 'dueReason', SUMMARY_MAX)
    }
    if (due === undefined && dueReason !== undefined) {
      throw new ValidationError([new FieldError('dueReason', '没有 due 时不能写')])
    }
    if (due !== undefined && dueReason === undefined) {
      throw new ValidationError([new FieldError('dueReason', '有 due 时必须写')])
    }

    let nextReview: string | undefined
    if (input.nextReview !== undefined && input.nextReview !== null && input.nextReview !== '') {
      if (!spec.nextReviewAllowed) {
        throw new ValidationError([new FieldError('nextReview', '这一组不写 next_review')])
      }
      nextReview = readDate(input.nextReview, 'nextReview') ?? undefined
    }
    if (spec.nextReviewRequired && nextReview === undefined) {
      throw new ValidationError([new FieldError('nextReview', '必填')])
    }
    if (
      due !== undefined &&
      nextReview !== undefined &&
      dateCompare(nextReview, due) > 0 &&
      !spec.nextReviewAfterDue
    ) {
      throw new ValidationError([new FieldError('nextReview', `不能晚于 due ${due}`)])
    }

    let reporter: string | undefined
    if (input.reporter !== undefined && input.reporter !== null && input.reporter !== '') {
      if (!spec.reporterAllowed) {
        throw new ValidationError([new FieldError('reporter', '这一组不写 reporter')])
      }
      reporter = requireText(input.reporter, 'reporter', 80)
    }
    if (spec.reporterRequired && reporter === undefined) {
      throw new ValidationError([new FieldError('reporter', '必填')])
    }

    return {
      title,
      summary,
      ...(priority === undefined ? {} : { priority }),
      ...(due === undefined ? {} : { due }),
      ...(dueReason === undefined ? {} : { dueReason }),
      ...(nextReview === undefined ? {} : { nextReview }),
      ...(reporter === undefined ? {} : { reporter }),
      tags: normalizeTags(input.tags, TAGS_MIN, TAGS_MAX),
    }
  }

  private validateSections(
    spec: OpenLoopGroupSpec,
    value: unknown,
    mode: 'create' | 'patch',
  ): Record<string, string> {
    if (!isPlainObject(value)) {
      throw new ValidationError([new FieldError('sections', '必须是对象')])
    }
    const contentSections = spec.sections.filter((name) => name !== spec.logSection)
    const allowed = mode === 'create' ? new Set(spec.sections) : new Set(contentSections)
    const result: Record<string, string> = {}
    for (const [name, text] of Object.entries(value)) {
      if (!allowed.has(name)) {
        throw new ValidationError([new FieldError('sections', `不能写这些节：${name}`)])
      }
      if (typeof text !== 'string') {
        throw new ValidationError([new FieldError(`sections.${name}`, '必须是文字')])
      }
      const clean = text.replace(/\r\n?/g, '\n').trim()
      if (name === spec.logSection) {
        if (mode === 'create' || clean) result[name] = clean
        continue
      }
      if (!clean) {
        throw new ValidationError([new FieldError(`sections.${name}`, '不能为空')])
      }
      if (clean.split('\n').some((line) => /^ {0,3}##\s+/.test(line))) {
        throw new ValidationError([new FieldError(`sections.${name}`, '不能含二级标题 ##')])
      }
      result[name] = clean
    }
    if (mode === 'create') {
      const missing = contentSections.filter((name) => result[name] === undefined)
      if (missing.length > 0) {
        throw new ValidationError([new FieldError('sections', `缺：${missing.join('、')}`)])
      }
    }
    return result
  }

  private renderBody(spec: OpenLoopGroupSpec, title: string, sections: Record<string, string>): string {
    return `# ${title}\n\n${renderH2Sections(spec.sections, sections)}`
  }

  private fieldsFromMeta(spec: OpenLoopGroupSpec, meta: Record<string, unknown>): OpenLoopFields {
    return this.validateFields(spec, {
      title: meta.title,
      summary: meta.summary,
      priority: meta.priority,
      due: meta.due,
      dueReason: meta.due_reason,
      nextReview: meta.next_review,
      reporter: meta.reporter,
      tags: meta.tags,
    })
  }

  private metaOf(id: string, group: OpenLoopGroup, fields: OpenLoopFields, createTime: string, updateTime: string): Record<string, unknown> {
    const meta: Record<string, unknown> = {
      id,
      title: fields.title,
      group,
      summary: fields.summary,
    }
    if (fields.priority !== undefined) meta.priority = fields.priority
    if (fields.due !== undefined) meta.due = fields.due
    if (fields.dueReason !== undefined) meta.due_reason = fields.dueReason
    if (fields.nextReview !== undefined) meta.next_review = fields.nextReview
    if (fields.tags.length > 0) meta.tags = fields.tags
    if (fields.reporter !== undefined) meta.reporter = fields.reporter
    meta.create_time = createTime
    meta.update_time = updateTime
    return meta
  }

  private async load(path: string, group: OpenLoopGroup, spec: OpenLoopGroupSpec): Promise<LoadedOpenLoop> {
    const [meta, rawBody, version] = await readDocument(path)
    const body = rawBody.replace(/\r\n?/g, '\n')
    try {
      if (meta.group !== group) {
        throw new InvalidDocumentError(`${path}: group 与目录不一致`)
      }
      const id = meta.id
      if (typeof id !== 'string' || !ID_RE.test(id)) {
        throw new InvalidDocumentError(`${path}: id 格式必须是 OL-0001`)
      }
      const file = path.slice(path.lastIndexOf('/') + 1)
      const fileMatch = FILE_ID_RE.exec(file)
      if (!fileMatch || fileMatch[1] !== id) {
        throw new InvalidDocumentError(`${path}: 文件名和 id 不一致`)
      }
      const fileSlug = fileMatch[2] ?? ''
      if (charLength(fileSlug) > SLUG_MAX) {
        throw new InvalidDocumentError(`${path}: 文件名部分超过 ${SLUG_MAX} 字`)
      }
      const fields = this.fieldsFromMeta(spec, meta)
      if (fileSlug !== slugOf(fields.title)) {
        throw new InvalidDocumentError(`${path}: 文件名和 title 不一致`)
      }
      const createTime = readDate(meta.create_time, 'create_time', true)
      const updateTime = readDate(meta.update_time, 'update_time', true)
      if (createTime === null || updateTime === null) {
        throw new InvalidDocumentError(`${path}: 日期字段不合法`)
      }
      if (updateTime < createTime) {
        throw new InvalidDocumentError(`${path}: update_time 不能早于 create_time`)
      }
      if (updateTime > this.today()) {
        throw new InvalidDocumentError(`${path}: update_time 不能是未来`)
      }
      const first = body.split('\n', 1)[0] ?? ''
      if (first !== `# ${fields.title}`) {
        throw new InvalidDocumentError(`${path}: 正文一级标题和 title 不一致`)
      }
      const { sections, order } = parseH2Sections(path, body.replace(/^# .*\n+/, ''))
      if (JSON.stringify(order) !== JSON.stringify(spec.sections)) {
        throw new InvalidDocumentError(`${path}: 小节必须是 ${spec.sections.join('、')}`)
      }
      for (const name of spec.sections) {
        if (name !== spec.logSection && !(sections[name] ?? '').trim()) {
          throw new InvalidDocumentError(`${path}: 小节 ${name} 不能为空`)
        }
      }
      return {
        group,
        spec,
        path,
        meta: {
          ...meta,
          id,
          group,
          title: fields.title,
          summary: fields.summary,
          tags: fields.tags,
          create_time: createTime,
          update_time: updateTime,
        },
        body,
        version,
        fields,
        sections,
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

  private previewOf(item: LoadedOpenLoop): string {
    if (item.spec.previewSection === null) return item.fields.summary
    return firstLine(item.sections[item.spec.previewSection]) || item.fields.summary
  }

  private summaryOf(item: LoadedOpenLoop): OpenLoopSummary {
    return {
      id: String(item.meta.id),
      group: item.group,
      title: item.fields.title,
      summary: item.fields.summary,
      ...(item.fields.priority === undefined ? {} : { priority: item.fields.priority }),
      ...(item.fields.due === undefined ? {} : { due: item.fields.due }),
      ...(item.fields.dueReason === undefined ? {} : { dueReason: item.fields.dueReason }),
      ...(item.fields.nextReview === undefined ? {} : { nextReview: item.fields.nextReview }),
      ...(item.fields.reporter === undefined ? {} : { reporter: item.fields.reporter }),
      tags: item.fields.tags,
      createTime: String(item.meta.create_time),
      updateTime: String(item.meta.update_time),
      preview: this.previewOf(item),
      path: item.path,
      version: item.version,
    }
  }

  private viewOf(item: LoadedOpenLoop): OpenLoopView {
    return {
      ...this.summaryOf(item),
      meta: { ...item.meta },
      sections: { ...item.sections },
      body: item.body,
    }
  }

  async list(): Promise<OpenLoopListResult> {
    const items: OpenLoopSummary[] = []
    const diagnostics: Array<{ path: string; message: string }> = []
    for (const group of OPEN_LOOP_GROUPS) {
      const spec = OPEN_LOOP_SPECS[group]
      let names: string[]
      try {
        names = await readdir(this.folder(spec))
      } catch {
        continue
      }
      for (const name of names.filter((entry) => entry.endsWith('.md'))) {
        const path = join(this.folder(spec), name)
        try {
          items.push(this.summaryOf(await this.load(path, group, spec)))
        } catch (error) {
          diagnostics.push({ path, message: String(error) })
        }
      }
    }
    return { items, diagnostics }
  }

  async get(id: string): Promise<OpenLoopView> {
    if (typeof id !== 'string' || !ID_RE.test(id)) {
      throw new ValidationError([new FieldError('id', '格式必须是 OL-0001')])
    }
    const matches: LoadedOpenLoop[] = []
    for (const group of OPEN_LOOP_GROUPS) {
      const spec = OPEN_LOOP_SPECS[group]
      let names: string[]
      try {
        names = await readdir(this.folder(spec))
      } catch {
        continue
      }
      for (const name of names) {
        if (!name.startsWith(`${id}-`) || !name.endsWith('.md')) continue
        matches.push(await this.load(join(this.folder(spec), name), group, spec))
      }
    }
    if (matches.length === 0) throw new NotFoundError(this.base(), `没有条目 ${id}`)
    if (matches.length > 1) throw new AmbiguousError(this.base(), id, matches.length)
    return this.viewOf(matches[0]!)
  }

  private async find(id: string): Promise<LoadedOpenLoop> {
    const view = await this.get(id)
    return this.load(view.path, view.group, OPEN_LOOP_SPECS[view.group])
  }

  private async sequence(): Promise<number> {
    try {
      const text = await readFile(join(this.base(), SEQUENCE), 'utf8')
      const value = Number(text.trim())
      return Number.isInteger(value) && value > 0 ? value : 0
    } catch {
      return 0
    }
  }

  private async bumpSequence(number: number): Promise<void> {
    if (number <= (await this.sequence())) return
    await mkdir(this.base(), { recursive: true })
    await writeFile(join(this.base(), SEQUENCE), String(number), 'utf8')
  }

  private async nextId(): Promise<string> {
    let highest = await this.sequence()
    for (const group of OPEN_LOOP_GROUPS) {
      try {
        const names = await readdir(this.folder(OPEN_LOOP_SPECS[group]))
        for (const name of names) {
          const match = /^OL-(\d{4})-/.exec(name)
          if (match) highest = Math.max(highest, Number(match[1]))
        }
      } catch {
        continue
      }
    }
    if (highest >= 9999) {
      throw new ValidationError([new FieldError('id', 'ID 已用完')])
    }
    const number = highest + 1
    await this.bumpSequence(number)
    return `OL-${String(number).padStart(4, '0')}`
  }

  async create(input: OpenLoopCreateInput): Promise<OpenLoopView> {
    const spec = this.specOf(input.group)
    const fields = this.validateFields(spec, input)
    const sections = this.validateSections(spec, input.sections, 'create')
    const today = this.today()
    return withLock(this.root, async () => {
      let last: ConflictError | undefined
      for (let attempt = 0; attempt < RETRIES; attempt += 1) {
        const id = await this.nextId()
        const path = this.pathOf(spec, id, fields.title)
        const meta = this.metaOf(id, spec.code, fields, today, today)
        const bodySections = { ...sections }
        const log = (bodySections[spec.logSection] ?? '').trim()
        const line = `- ${today} 建为 ${id}（${spec.code}）。`
        bodySections[spec.logSection] = log ? `${log}\n${line}` : line
        const body = this.renderBody(spec, fields.title, bodySections)
        try {
          const version = await createDocument(path, meta, body)
          return this.viewOf({
            group: spec.code,
            spec,
            path,
            meta: { ...meta },
            body,
            version,
            fields,
            sections: bodySections,
          })
        } catch (error) {
          if (error instanceof ConflictError) {
            last = error
            continue
          }
          throw error
        }
      }
      throw last ?? new ConflictError(this.folder(spec), null, null)
    })
  }

  async update(input: OpenLoopUpdateInput): Promise<OpenLoopView> {
    const current = await this.find(input.id)
    checkVersion(current.path, input.version, current.version)
    const spec = current.spec
    const fields: OpenLoopFields = { ...current.fields, tags: [...current.fields.tags] }
    const has = (key: keyof OpenLoopUpdateInput): boolean =>
      Object.prototype.hasOwnProperty.call(input, key)

    if (input.title !== undefined) fields.title = input.title
    if (input.summary !== undefined) fields.summary = input.summary
    if (input.priority !== undefined) fields.priority = input.priority
    if (input.reporter !== undefined) fields.reporter = input.reporter
    if (input.tags !== undefined) fields.tags = input.tags

    if (has('due')) {
      if (input.due === null || input.due === '') {
        const clearReason = !has('dueReason')
        fields.due = undefined
        if (clearReason) fields.dueReason = undefined
      } else {
        fields.due = input.due
      }
    }
    if (has('dueReason')) {
      fields.dueReason = input.dueReason === null || input.dueReason === '' ? undefined : input.dueReason
    }
    if (has('nextReview')) {
      fields.nextReview = input.nextReview === null || input.nextReview === '' ? undefined : input.nextReview
    }

    const normalized = this.validateFields(spec, fields)
    const sections = { ...current.sections }
    if (input.sections !== undefined) {
      Object.assign(sections, this.validateSections(spec, input.sections, 'patch'))
    }
    const changed =
      JSON.stringify(normalized) !== JSON.stringify(current.fields) ||
      JSON.stringify(sections) !== JSON.stringify(current.sections)
    if (!changed) {
      if (input.changeNote !== undefined) {
        throw new ValidationError([
          new FieldError('changeNote', '没有改动；只记复核请用 reviewOpenLoop'),
        ])
      }
      return this.viewOf(current)
    }
    if (input.changeNote === undefined) {
      throw new ValidationError([new FieldError('changeNote', '改了内容必须写 changeNote')])
    }
    const note = requireText(input.changeNote, 'changeNote')
    const today = this.today()
    const log = (sections[spec.logSection] ?? '').trim()
    sections[spec.logSection] = log ? `${log}\n- ${today} ${note}` : `- ${today} ${note}`
    const meta = this.metaOf(input.id, spec.code, normalized, String(current.meta.create_time), today)
    const body = this.renderBody(spec, normalized.title, sections)
    const newPath = this.pathOf(spec, input.id, normalized.title)
    let version: string
    if (newPath === current.path) {
      version = await writeDocument(current.path, meta, body, current.version)
    } else {
      version = await createDocument(newPath, meta, body)
      await removeFile(current.path, current.version)
    }
    return this.viewOf({
      group: spec.code,
      spec,
      path: newPath,
      meta,
      body,
      version,
      fields: normalized,
      sections,
    })
  }

  async recordReview(input: OpenLoopReviewInput): Promise<OpenLoopView> {
    const current = await this.find(input.id)
    checkVersion(current.path, input.version, current.version)
    const note = requireText(input.note, 'note')
    if (note.split('\n').some((line) => /^ {0,3}##\s+/.test(line))) {
      throw new ValidationError([new FieldError('note', '不能含二级标题 ##')])
    }
    const fields: OpenLoopFields = { ...current.fields, tags: [...current.fields.tags] }
    if (Object.prototype.hasOwnProperty.call(input, 'nextReview')) {
      if (input.nextReview === null || input.nextReview === '') fields.nextReview = undefined
      else fields.nextReview = input.nextReview
    }
    const normalized = this.validateFields(current.spec, fields)
    const sections = { ...current.sections }
    const before = (sections[current.spec.logSection] ?? '').trim()
    sections[current.spec.logSection] = before
      ? `${before}\n- ${this.today()} ${note}`
      : `- ${this.today()} ${note}`
    const meta = this.metaOf(input.id, current.group, normalized, String(current.meta.create_time), this.today())
    const body = this.renderBody(current.spec, normalized.title, sections)
    const version = await writeDocument(current.path, meta, body, current.version)
    return this.viewOf({
      group: current.group,
      spec: current.spec,
      path: current.path,
      meta,
      body,
      version,
      fields: normalized,
      sections,
    })
  }

  async remove(input: OpenLoopRemoveInput): Promise<OpenLoopRemoveResult> {
    const current = await this.find(input.id)
    checkVersion(current.path, input.version, current.version)
    await withLock(this.root, async () => {
      await this.bumpSequence(Number(input.id.slice(3)))
      await removeFile(current.path, input.version)
    })
    return {
      id: input.id,
      group: current.group,
      path: current.path,
      version: current.version,
      deleted: true,
    }
  }

  async move(input: OpenLoopMoveInput): Promise<OpenLoopView> {
    const source = await this.find(input.id)
    checkVersion(source.path, input.version, source.version)
    if (source.group === input.targetGroup) {
      throw new ValidationError([new FieldError('targetGroup', '不能移到同组')])
    }
    const targetSpec = this.specOf(input.targetGroup)
    const fields = this.validateFields(targetSpec, input.create)
    const sections = this.validateSections(targetSpec, input.create.sections, 'create')
    const targetPath = this.pathOf(targetSpec, input.id, fields.title)
    const today = this.today()
    const meta = this.metaOf(input.id, input.targetGroup, fields, String(source.meta.create_time), today)
    const bodySections = { ...sections }
    const log = (bodySections[targetSpec.logSection] ?? '').trim()
    const line = `- ${today} 从 ${source.group} 转到 ${input.targetGroup}。`
    bodySections[targetSpec.logSection] = log ? `${log}\n${line}` : line
    const body = this.renderBody(targetSpec, fields.title, bodySections)
    return withLock(this.root, async () => {
      const version = await createDocument(targetPath, meta, body)
      try {
        await removeFile(source.path, input.version)
      } catch (error) {
        await removeFile(targetPath, version).catch(() => {})
        throw error
      }
      return this.viewOf({
        group: targetSpec.code,
        spec: targetSpec,
        path: targetPath,
        meta,
        body,
        version,
        fields,
        sections: bodySections,
      })
    })
  }
}
