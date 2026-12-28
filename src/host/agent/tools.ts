/**
 * Agent 工具：按需检索、读取、记录和写入项目记忆库。
 *
 * 工具只接受 id，不接受任意文件路径；workspace 从 agent 所属会话的工作区解析，
 * 只在旧宿主或会话没有归属时回退到 cwd。
 */

import type { Context } from '@deepseek-ai/cordis'

import { DEFAULT_MEMORY_DIR } from '../memory/layout.ts'
import type { MemoryToolMode } from '../../shared/settings.ts'
import { toolNamesForMode } from './tool-mode.ts'
import { ValidationError } from '../memory/errors.ts'
import { ExperienceStore } from '../memory/experience.ts'
import { KnowledgeStore } from '../memory/knowledge.ts'
import { OpenLoopsStore } from '../memory/open-loops.ts'
import { RecordsStore } from '../memory/records.ts'
import { recordViewBestEffort } from '../memory/status.ts'
import { UserStore } from '../memory/user.ts'
import { readDate } from '../memory/validation.ts'
import { searchMemory } from '../retrieval/service.ts'
import type { SearchHit, SearchInput, SearchResult } from '../retrieval/types.ts'
import type { UserDimension, UserKind } from '../../shared/user-cognition.ts'
import { OPEN_LOOP_TOOLS } from './open-loops-tools.ts'
import { workspaceRegistryFromContext } from '../workspace-directory.ts'
import { appendDailyRecord } from './records.ts'
import { TOOL_PROMPTS } from '../tool-prompts.ts'
import type {
  DshAgentServices,
  DshToolDefinition,
  DshToolRunContext,
} from './contracts.ts'
import {
  SECTIONS_SCHEMA,
  integerArg,
  memoryRoot,
  recordOf,
  sectionsArg,
  stringArg,
  stringListArg,
  text,
} from './tool-utils.ts'

const MODULES = ['knowledge', 'experience', 'user', 'open_loops', 'records'] as const
type MemoryModuleId = (typeof MODULES)[number]

const SEARCH_LIMIT_DEFAULT = 10
const SEARCH_LIMIT_MAX = 20
const LIST_LIMIT_DEFAULT = 50
const LIST_LIMIT_MAX = 100
const SECTION_MAX = 4000
const LIST_MODULES = ['knowledge', 'experience', 'user', 'records'] as const
type ListModule = (typeof LIST_MODULES)[number]
const LIST_STATUSES: Record<Exclude<ListModule, 'records'>, readonly string[]> = {
  knowledge: ['items', 'expired', 'all'],
  experience: ['active', 'expired', 'all'],
  user: ['confirmed', 'observed', 'hypothesis', 'expired', 'all'],
}

interface DetailSection {
  name: string
  text: string
}

interface DetailResult {
  id: string
  module: MemoryModuleId
  title: string
  status: string
  tags: string[]
  sources: string[]
  version: string
  updated: string
  views?: number
  kind?: string
  dimension?: string
  group?: string
  priority?: string
  due?: string
  dueReason?: string
  nextReview?: string
  reporter?: string
  sections: DetailSection[]
}

interface ListRow {
  module: ListModule
  id: string
  title: string
  status?: string
  tags?: string[]
  updated: string
  views?: number
  version: string
  preview?: string
  kind?: string
  dimension?: string
  sourceCount?: number
  sourceDays?: number
  date?: string
  entryCount?: number
}

function moduleArg(args: Record<string, unknown>): MemoryModuleId {
  const value = stringArg(args, 'module', true)
  if (!(MODULES as readonly string[]).includes(value)) {
    throw new Error(`INVALID_ARGUMENT: module 只能是 ${MODULES.join('/')}`)
  }
  return value as MemoryModuleId
}

function optionalModuleArg(args: Record<string, unknown>): MemoryModuleId | undefined {
  const value = stringArg(args, 'module')
  if (value === undefined) return undefined
  if (!(MODULES as readonly string[]).includes(value)) {
    throw new Error(`INVALID_ARGUMENT: module 只能是 ${MODULES.join('/')}`)
  }
  return value as MemoryModuleId
}

function listModuleArg(args: Record<string, unknown>): ListModule | undefined {
  const value = stringArg(args, 'module')
  if (value === undefined) return undefined
  if (!(LIST_MODULES as readonly string[]).includes(value)) {
    throw new Error(`INVALID_ARGUMENT: module 只能是 ${LIST_MODULES.join('/')}`)
  }
  return value as ListModule
}

function listStatusArg(module: ListModule, value: string | undefined): string | undefined {
  if (module === 'records') {
    // 模型常把其它模块的 all 顺手带给日记录；它没有状态维度，忽略即可。
    if (value === undefined || value === 'all') return undefined
    throw new Error('INVALID_ARGUMENT: records 不支持 status（仅兼容 all，等同不传）')
  }
  if (value === undefined) return undefined
  const allowed = LIST_STATUSES[module]
  if (!allowed.includes(value)) {
    throw new Error(`INVALID_ARGUMENT: ${module} 的 status 只能是 ${allowed.join('/')}`)
  }
  return value
}

function listDateArg(value: string, field: string): string {
  try {
    return readDate(value, field, true) ?? value
  } catch (error) {
    if (error instanceof ValidationError) {
      throw new Error(`INVALID_ARGUMENT: ${error.message}`)
    }
    throw error
  }
}

function oneLine(value: string | undefined, limit = 180): string {
  if (value === undefined) return ''
  const line = value.replace(/\s+/g, ' ').trim()
  return line.length > limit ? `${line.slice(0, limit)}…` : line
}

function listRowLine(row: ListRow, withModule = false): string {
  const parts: string[] = []
  if (row.module === 'records') {
    if (row.date !== undefined) parts.push(`date: ${row.date}`)
    if (row.entryCount !== undefined) parts.push(`entryCount: ${row.entryCount}`)
    parts.push(`version: ${row.version}`)
  } else {
    if (row.status !== undefined) parts.push(`status: ${row.status}`)
    parts.push(`updated: ${row.updated}`, `version: ${row.version}`)
    if (row.views !== undefined) parts.push(`views: ${row.views}`)
    if (row.kind !== undefined) parts.push(`kind: ${row.kind}`)
    if (row.dimension !== undefined) parts.push(`dimension: ${row.dimension}`)
    if (row.sourceCount !== undefined) parts.push(`sources: ${row.sourceCount} 条/${row.sourceDays ?? 0} 天`)
  }
  if (row.tags !== undefined && row.tags.length > 0) {
    parts.push(`tags: ${row.tags.join('、')}`)
  }
  const preview = oneLine(row.preview)
  const tail = preview === '' ? '' : `；预览：${preview}`
  const id = withModule ? `[${row.module}][${row.id}]` : `[${row.id}]`
  return `- ${id} ${row.title}（${parts.join('；')}${tail}）`
}

// 小节超过 SECTION_MAX 时不整节截掉，而是分页：返回 undefined 表示这次没有要显示的内容。
// offset 为 0 时完整显示短小节、截断长小节并提示下一次的 offset；
// offset 大于 0 时只显示长小节的后续部分，短小节第一次已完整显示过，不再重复。
function paginateSection(body: string, offset: number): string | undefined {
  if (offset === 0) {
    if (body.length <= SECTION_MAX) return body
    const end = Math.min(body.length, SECTION_MAX)
    return `${body.slice(0, end)}\n…（本节共 ${body.length} 字，已显示第 1–${end} 字，传 offset=${end} 继续读）`
  }
  if (body.length <= SECTION_MAX) return undefined
  if (offset >= body.length) return `…（本节共 ${body.length} 字，没有更多内容）`
  const end = Math.min(body.length, offset + SECTION_MAX)
  const tail =
    end < body.length
      ? `\n…（本节共 ${body.length} 字，已显示第 ${offset + 1}–${end} 字，传 offset=${end} 继续读）`
      : ''
  return `…（本节共 ${body.length} 字，前 ${offset} 字已略，从第 ${offset + 1} 字开始）\n${body.slice(offset, end)}${tail}`
}

function sectionsOf(map: Record<string, string>): DetailSection[] {
  return Object.entries(map).map(([name, body]) => ({ name, text: body }))
}

function searchHitText(hits: readonly SearchHit[], scope: MemoryModuleId | undefined): string {
  if (hits.length === 0) {
    return scope === undefined ? '没有找到匹配的记忆。' : `没有找到匹配的 ${scope} 记忆。`
  }
  return hits
    .map((hit) => {
      const status = hit.status === undefined ? '' : `/${hit.status}`
      const version = hit.version === undefined ? '' : `；version ${hit.version}`
      const preview = hit.snippet.length > 0 ? ` — ${hit.snippet}` : ''
      return `- [${hit.id}] ${hit.title}${preview}（${hit.module}${status}；${hit.updated}${version}）`
    })
    .join('\n')
}

async function search(args: Record<string, unknown>, exec: DshToolRunContext): Promise<string> {
  const root = await memoryRoot(exec)
  const module = optionalModuleArg(args)
  const query = stringArg(args, 'query') ?? ''
  const status = stringArg(args, 'status')
  const tags = stringListArg(args, 'tags')
  const limit = integerArg(args, 'limit', SEARCH_LIMIT_DEFAULT, 1, SEARCH_LIMIT_MAX)

  const input: SearchInput = { query, limit }
  if (module !== undefined) input.modules = [module]
  if (status !== undefined || tags !== undefined) {
    const filters: { status?: string; tags?: string[] } = {}
    if (status !== undefined) filters.status = status
    if (tags !== undefined) filters.tags = tags
    input.filters = filters
  }

  let result: SearchResult
  try {
    result = await searchMemory(root, input)
  } catch (error) {
    if (error instanceof ValidationError) {
      throw new Error(`INVALID_ARGUMENT: ${error.message}`)
    }
    throw error
  }

  const limited = result.hits
  const legend =
    '说明：K=知识，E=经验，U=用户认知，OL=事件流，日期（YYYY-MM-DD）=日记录；需要完整正文时用 lemon_memory_get 传对应的 id。'
  return `${legend}\n找到 ${result.total} 条${result.total > limited.length ? `，显示前 ${limited.length} 条` : ''}：\n${searchHitText(limited, module)}`
}

async function getDetail(args: Record<string, unknown>, exec: DshToolRunContext): Promise<string> {
  const root = await memoryRoot(exec)
  const id = stringArg(args, 'id', true)
  const offset = integerArg(args, 'offset', 0, 0, Number.MAX_SAFE_INTEGER)

  let detail: DetailResult
  if (/^K\d+$/.test(id)) {
    const view = await new KnowledgeStore(root).get(id)
    const views = (await recordViewBestEffort(root, 'knowledge', id)) ?? view.views
    detail = {
      id: view.id,
      module: 'knowledge',
      title: view.title,
      status: view.status,
      tags: view.tags,
      sources: view.sources,
      version: view.version,
      updated: view.updateTime,
      views,
      sections: sectionsOf(view.sections),
    }
  } else if (/^E\d+$/.test(id)) {
    const view = await new ExperienceStore(root).get(id)
    const views = (await recordViewBestEffort(root, 'experience', id)) ?? view.views
    detail = {
      id: view.id,
      module: 'experience',
      title: view.title,
      status: view.status,
      tags: view.tags,
      sources: view.sources,
      version: view.version,
      updated: view.updateTime,
      views,
      sections: sectionsOf(view.sections),
    }
  } else if (/^U\d+$/.test(id)) {
    const view = await new UserStore(root).get(id)
    detail = {
      id: view.id,
      module: 'user',
      title: view.title,
      status: view.status,
      tags: view.tags,
      sources: Array.isArray(view.meta.sources)
        ? view.meta.sources.filter((item): item is string => typeof item === 'string')
        : [],
      version: view.version,
      updated: view.updateTime,
      kind: view.kind,
      dimension: view.dimension,
      sections: sectionsOf(view.sections),
    }
  } else if (/^OL-\d{4}$/.test(id)) {
    const view = await new OpenLoopsStore(root).get(id)
    detail = {
      id: view.id,
      module: 'open_loops',
      title: view.title,
      status: view.group,
      tags: view.tags,
      sources: [],
      version: view.version,
      updated: view.updateTime,
      group: view.group,
      ...(view.priority === undefined ? {} : { priority: view.priority }),
      ...(view.due === undefined ? {} : { due: view.due }),
      ...(view.dueReason === undefined ? {} : { dueReason: view.dueReason }),
      ...(view.nextReview === undefined ? {} : { nextReview: view.nextReview }),
      ...(view.reporter === undefined ? {} : { reporter: view.reporter }),
      sections: sectionsOf(view.sections),
    }
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(id)) {
    const view = await new RecordsStore(root).get(id)
    detail = {
      id: view.date,
      module: 'records',
      title: view.title,
      status: view.date,
      tags: view.tags,
      sources: [],
      version: view.version,
      updated: view.date,
      sections: sectionsOf(view.sections),
    }
  } else {
    throw new Error('INVALID_ARGUMENT: id 必须是 K1/E1/U1/OL-0001/YYYY-MM-DD')
  }

  const meta = [
    `module: ${detail.module}`,
    `status: ${detail.status}`,
    ...(detail.kind === undefined ? [] : [`kind: ${detail.kind}`]),
    ...(detail.dimension === undefined ? [] : [`dimension: ${detail.dimension}`]),
    ...(detail.priority === undefined ? [] : [`priority: ${detail.priority}`]),
    ...(detail.due === undefined ? [] : [`due: ${detail.due}`]),
    ...(detail.dueReason === undefined ? [] : [`dueReason: ${detail.dueReason}`]),
    ...(detail.nextReview === undefined ? [] : [`nextReview: ${detail.nextReview}`]),
    ...(detail.reporter === undefined ? [] : [`reporter: ${detail.reporter}`]),
    `updated: ${detail.updated}`,
    `version: ${detail.version}`,
    ...(detail.views === undefined ? [] : [`views: ${detail.views}`]),
    ...(detail.tags.length === 0 ? [] : [`tags: ${detail.tags.join('、')}`]),
    ...(detail.sources.length === 0 ? [] : [`sources: ${detail.sources.join('、')}`]),
  ].join('\n')

  const pages = detail.sections
    .map((section) => ({ name: section.name, text: paginateSection(section.text, offset) }))
    .filter((section): section is DetailSection => section.text !== undefined)
  const body =
    pages.length === 0
      ? offset > 0
        ? `…（offset=${offset} 之后没有更多内容）`
        : ''
      : pages.map((section) => `## ${section.name}\n\n${section.text}`).join('\n\n')

  return `[${detail.id}] ${detail.title}\n${meta}\n\n${body}`
}

async function listMemory(args: Record<string, unknown>, exec: DshToolRunContext): Promise<string> {
  const root = await memoryRoot(exec)
  const module = listModuleArg(args)
  const rawStatus = stringArg(args, 'status')
  const offset = integerArg(args, 'offset', 0, 0, Number.MAX_SAFE_INTEGER)
  const limit = integerArg(args, 'limit', LIST_LIMIT_DEFAULT, 1, LIST_LIMIT_MAX)
  const fromRaw = stringArg(args, 'from')
  const toRaw = stringArg(args, 'to')

  if (module === undefined) {
    if (rawStatus !== undefined) {
      throw new Error('INVALID_ARGUMENT: status 必须与 module 一起使用；不传 module 时列出全部模块的默认视图')
    }
    if (fromRaw !== undefined || toRaw !== undefined) {
      throw new Error('INVALID_ARGUMENT: from/to 只适用于 records（必须与 module: records 一起使用）')
    }
  } else if (module !== 'records' && (fromRaw !== undefined || toRaw !== undefined)) {
    throw new Error('INVALID_ARGUMENT: from/to 只适用于 records（必须与 module: records 一起使用）')
  }
  const status = module === undefined ? undefined : listStatusArg(module, rawStatus)
  const from = fromRaw === undefined ? undefined : listDateArg(fromRaw, 'from')
  const to = toRaw === undefined ? undefined : listDateArg(toRaw, 'to')
  if (from !== undefined && to !== undefined && from > to) {
    throw new Error('INVALID_ARGUMENT: from 不能晚于 to')
  }

  let rows: ListRow[] = []
  let unreadable = 0
  const modules: readonly ListModule[] = module === undefined ? LIST_MODULES : [module]
  for (const current of modules) {
    if (current === 'knowledge') {
      const result = await new KnowledgeStore(root).listResult({
        status: (status ?? 'items') as 'items' | 'expired' | 'all',
        sort: 'id',
        reverse: false,
      })
      rows.push(...result.items.map((item) => ({
        module: current,
        id: item.id,
        title: item.title,
        status: item.status,
        tags: item.tags,
        updated: item.updateTime,
        views: item.views,
        version: item.version,
        preview: item.preview,
      })))
      unreadable += result.diagnostics.length
    } else if (current === 'experience') {
      const result = await new ExperienceStore(root).listResult({
        status: (status ?? 'active') as 'active' | 'expired' | 'all',
        sort: 'id',
        reverse: false,
      })
      rows.push(...result.items.map((item) => ({
        module: current,
        id: item.id,
        title: item.title,
        status: item.status,
        tags: item.tags,
        updated: item.updateTime,
        views: item.views,
        version: item.version,
        preview: item.preview,
      })))
      unreadable += result.diagnostics.length
    } else if (current === 'user') {
      const result = await new UserStore(root).list()
      rows.push(...result.items
        .filter((item) =>
          status === undefined
            ? item.status !== 'expired'
            : status === 'all'
              ? true
              : item.status === status,
        )
        .map((item) => ({
          module: current,
          id: item.id,
          title: item.title,
          status: item.status,
          tags: item.tags,
          updated: item.updateTime,
          version: item.version,
          preview: item.preview,
          kind: item.kind,
          dimension: item.dimension,
          sourceCount: item.sourceCount,
          sourceDays: item.sourceDays,
        })))
      unreadable += result.diagnostics.length
    } else {
      const records = await new RecordsStore(root).list()
      rows.push(...records
        .filter(
          (item) =>
            (from === undefined || item.date >= from) &&
            (to === undefined || item.date <= to),
        )
        .map((item) => ({
          module: current,
          id: item.date,
          title: item.title,
          tags: item.tags,
          updated: item.date,
          version: item.version,
          preview: item.summary,
          date: item.date,
          entryCount: item.entryCount,
        })))
    }
  }

  const total = rows.length
  const page = rows.slice(offset, offset + limit)
  const hasMore = offset + page.length < total
  const nextOffset = hasMore ? offset + page.length : undefined
  const label = module === undefined
    ? 'knowledge/experience/user/records 的未过期视图'
    : module === 'records'
      ? from !== undefined || to !== undefined
        ? `日期 ${from ?? '最早'} 至 ${to ?? '最新'}`
        : '全部日期'
      : status ?? (module === 'knowledge' ? 'items' : module === 'experience' ? 'active' : '未过期')
  const shown = page.length === 0
    ? '本页无条目'
    : `显示第 ${offset + 1}–${offset + page.length} 条`
  const tail = hasMore
    ? `还有 ${total - offset - page.length} 条，下一页 offset=${nextOffset}`
    : '已到末尾'
  const warning = unreadable > 0
    ? `\n注意：另有 ${unreadable} 条读取失败，本次结果不完整。`
    : ''
  const withModule = module === undefined
  const body = page.length === 0 ? '没有条目。' : page.map((row) => listRowLine(row, withModule)).join('\n')
  const heading = module ?? '全部记忆'
  return `${heading}（${label}，共 ${total} 条，${shown}，${tail}）：\n${body}${warning}\n说明：只列摘要，正文请按编号读取。`
}

async function createEntry(args: Record<string, unknown>, exec: DshToolRunContext): Promise<string> {
  const root = await memoryRoot(exec)
  const module = moduleArg(args)
  const title = stringArg(args, 'title', true)
  const tags = stringListArg(args, 'tags') ?? []
  const sources = stringListArg(args, 'sources') ?? []
  const sections = sectionsArg(args) ?? {}
  const sourceDate = stringArg(args, 'sourceDate')

  if (module === 'knowledge') {
    const view = await new KnowledgeStore(root).create({ title, tags, sources, sections })
    return `已创建 [${view.id}] ${view.title}（items，version ${view.version}）。`
  }
  if (module === 'experience') {
    const view = await new ExperienceStore(root).create({ title, tags, sources, sections })
    return `已创建 [${view.id}] ${view.title}（version ${view.version}）。`
  }
  if (module === 'user') {
    const kind = stringArg(args, 'kind', true) as UserKind
    const dimension = stringArg(args, 'dimension', true) as UserDimension
    const view = await new UserStore(root).create({
      kind,
      dimension,
      title,
      tags,
      sources,
      sourceDate: sourceDate ?? null,
      sections,
    })
    return `已创建 [${view.id}] ${view.title}（${view.status}，version ${view.version}）。`
  }
  throw new Error('INVALID_ARGUMENT: 第一版 create 只支持 knowledge/experience/user')
}

async function updateEntry(args: Record<string, unknown>, exec: DshToolRunContext): Promise<string> {
  const root = await memoryRoot(exec)
  const id = stringArg(args, 'id', true)
  const version = stringArg(args, 'version', true)
  const changeNote = stringArg(args, 'changeNote', true)
  const title = stringArg(args, 'title')
  const tags = stringListArg(args, 'tags')
  const sources = stringListArg(args, 'sources')
  const sourceDate = stringArg(args, 'sourceDate')
  const sections = sectionsArg(args)

  if (sourceDate !== undefined && (sources === undefined || !/^U\d+$/.test(id))) {
    throw new Error('INVALID_ARGUMENT: sourceDate 只适用于带 sources 的用户认知条目')
  }

  if (/^K\d+$/.test(id)) {
    const view = await new KnowledgeStore(root).update(id, version, {
      ...(title === undefined ? {} : { title }),
      ...(tags === undefined ? {} : { tags }),
      ...(sources === undefined ? {} : { sources }),
      ...(sections === undefined ? {} : { sections }),
      changeNote,
    })
    return `已更新 [${view.id}] ${view.title}（items，新 version ${view.version}）。`
  }
  if (/^E\d+$/.test(id)) {
    const view = await new ExperienceStore(root).update(id, version, {
      ...(title === undefined ? {} : { title }),
      ...(tags === undefined ? {} : { tags }),
      ...(sources === undefined ? {} : { sources }),
      ...(sections === undefined ? {} : { sections }),
      changeNote,
    })
    return `已更新 [${view.id}] ${view.title}（新 version ${view.version}）。`
  }
  if (/^U\d+$/.test(id)) {
    const view = await new UserStore(root).update({
      id,
      version,
      ...(title === undefined ? {} : { title }),
      ...(tags === undefined ? {} : { tags }),
      ...(sources === undefined ? {} : { sources }),
      ...(sourceDate === undefined ? {} : { sourceDate }),
      ...(sections === undefined ? {} : { sections }),
      changeNote,
    })
    return `已更新 [${view.id}] ${view.title}（${view.status}，新 version ${view.version}）。`
  }
  throw new Error('INVALID_ARGUMENT: 第一版 update 只支持 K/E/U 条目')
}

async function removeMemoryEntry(
  args: Record<string, unknown>,
  exec: DshToolRunContext,
): Promise<string> {
  const root = await memoryRoot(exec)
  const id = stringArg(args, 'id', true)
  const version = stringArg(args, 'version', true)

  if (/^K\d+$/.test(id)) {
    const result = await new KnowledgeStore(root).remove(id, version)
    return `已删除 [${result.id}]。`
  }
  if (/^E\d+$/.test(id)) {
    const result = await new ExperienceStore(root).remove(id, version)
    return `已删除 [${result.id}]。`
  }
  if (/^U\d+$/.test(id)) {
    const result = await new UserStore(root).remove(id, version)
    return `已删除 [${result.id}]。`
  }
  throw new Error('INVALID_ARGUMENT: remove 只支持 K/E/U 条目')
}

async function expireMemoryEntry(
  args: Record<string, unknown>,
  exec: DshToolRunContext,
): Promise<string> {
  const root = await memoryRoot(exec)
  const id = stringArg(args, 'id', true)
  const version = stringArg(args, 'version', true)
  const reason = stringArg(args, 'reason', true)
  const supersededBy = stringArg(args, 'supersededBy')

  if (/^K\d+$/.test(id)) {
    if (supersededBy !== undefined) {
      throw new Error('INVALID_ARGUMENT: 只有 experience 支持 supersededBy')
    }
    const view = await new KnowledgeStore(root).expire(id, version, reason)
    return `已废弃 [${view.id}] ${view.title}（expired，新 version ${view.version}）。`
  }
  if (/^E\d+$/.test(id)) {
    const view = await new ExperienceStore(root).expire(id, version, reason, supersededBy)
    return `已废弃 [${view.id}] ${view.title}（expired，新 version ${view.version}）。`
  }
  if (/^U\d+$/.test(id)) {
    if (supersededBy !== undefined) {
      throw new Error('INVALID_ARGUMENT: 只有 experience 支持 supersededBy')
    }
    const view = await new UserStore(root).expire({ id, version, reason })
    return `已废弃 [${view.id}] ${view.title}（expired，新 version ${view.version}）。`
  }
  throw new Error('INVALID_ARGUMENT: expire 只支持 K/E/U 条目')
}

async function recordEntry(args: Record<string, unknown>, exec: DshToolRunContext): Promise<string> {
  const root = await memoryRoot(exec)
  const title = stringArg(args, 'title', true)
  const body = stringArg(args, 'body', true)
  const date = stringArg(args, 'date')
  const at = stringArg(args, 'at')
  const { date: actualDate, result } = await appendDailyRecord(root, {
    title,
    body,
    ...(date === undefined ? {} : { date }),
    ...(at === undefined ? {} : { at }),
  })

  const when = result.entryAt === undefined ? actualDate : `${actualDate} ${result.entryAt}`
  return result.changed
    ? `已记录到 ${when}：${title}。`
    : `这条内容已存在，未重复记录：${when} ${title}。`
}

const searchParameters = {
  type: 'object',
  properties: {
    module: {
      type: 'string',
      enum: [...MODULES],
      description: '限定记忆模块。knowledge=知识，experience=经验，user=用户认知，open_loops=事件流，records=日记录；不传则搜索全部模块。',
    },
    query: {
      type: 'string',
      description: '搜索关键词，多个关键词用空格或逗号分隔。命中任一分词即可返回，命中多个词的结果通常更靠前；建议用具体关键词，可同时带上同义说法。',
    },
    status: {
      type: 'string',
      description: '按条目状态筛选。knowledge 可选 items/expired；experience 可选 active/expired；user 可选 confirmed/observed/hypothesis/expired；open_loops 填组名；records 填日期前缀。通常不传。',
    },
    tags: { type: 'array', items: { type: 'string' }, description: '只返回同时包含这些标签的条目。' },
    limit: { type: 'integer', description: '返回条数，默认 10，最多 20。' },
  },
  required: ['query'],
  additionalProperties: false,
} satisfies Record<string, unknown>

const getParameters = {
  type: 'object',
  properties: {
    id: { type: 'string', description: '条目编号，例如 K1（知识）、E1（经验）、U1（用户认知）、OL-0001（事件流）、YYYY-MM-DD（日记录）。' },
    offset: {
      type: 'integer',
      minimum: 0,
      description: '从被截断小节正文的第几个字继续读，默认 0。读取被截断时，正文末尾会给出下一次该传的 offset；已完整显示过的小节不会重复显示。',
    },
  },
  required: ['id'],
  additionalProperties: false,
} satisfies Record<string, unknown>

const listParameters = {
  type: 'object',
  properties: {
    module: {
      type: 'string',
      enum: [...LIST_MODULES],
      description: '可选：要列出的模块，knowledge=知识，experience=经验，user=用户认知，records=日记录。不传时按 knowledge、experience、user、records 的顺序列出全部模块的未过期条目，并在每条前标出所属模块。',
    },
    status: {
      type: 'string',
      description: '可选：按条目状态筛选，必须与 module 一起使用。不传时只列未过期条目；knowledge 可用 items/expired/all，experience 可用 active/expired/all，user 可用 confirmed/observed/hypothesis/expired/all；records 不筛选状态，传 all 会被忽略（等同不传），其他值报错。',
    },
    offset: {
      type: 'integer',
      minimum: 0,
      description: '从 0 开始的偏移，默认 0。',
    },
    limit: {
      type: 'integer',
      minimum: 1,
      maximum: LIST_LIMIT_MAX,
      description: '每页条数，默认 50，最多 100。',
    },
    from: { type: 'string', description: '仅 module=records：起始日期 YYYY-MM-DD（含）。' },
    to: { type: 'string', description: '仅 module=records：结束日期 YYYY-MM-DD（含）。' },
  },
  additionalProperties: false,
} satisfies Record<string, unknown>

const createParameters = {
  type: 'object',
  properties: {
    module: { type: 'string', enum: ['knowledge', 'experience', 'user'] },
    title: { type: 'string' },
    tags: { type: 'array', items: { type: 'string' }, description: '2-8 个标签。' },
    sources: { type: 'array', items: { type: 'string' }, description: '至少一条来源标识，例如日记录引用、会话 id 或 URL；看不出日期时同时给 sourceDate。' },
    sourceDate: { type: 'string', description: '来源看不出日期时必填，YYYY-MM-DD。' },
    sections: SECTIONS_SCHEMA,
    kind: { type: 'string', enum: ['fact', 'rule', 'pattern'], description: 'module=user 时必填。' },
    dimension: {
      type: 'string',
      enum: ['capabilities', 'preferences', 'constraints', 'behavior', 'blind_spot'],
      description: 'module=user 时必填。',
    },
  },
  required: ['module', 'title', 'tags', 'sources', 'sections'],
  additionalProperties: false,
} satisfies Record<string, unknown>

const updateParameters = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'K/E/U 编号。' },
    version: { type: 'string', description: '条目当前 version。' },
    title: { type: 'string' },
    tags: { type: 'array', items: { type: 'string' } },
    sources: {
      type: 'array',
      items: { type: 'string' },
      description: '整组替换来源；至少一条，不能把仍然有效的来源丢掉。',
    },
    sourceDate: {
      type: 'string',
      description: '用户认知的新来源看不出日期时必填，YYYY-MM-DD；只和 sources 一起用。',
    },
    sections: SECTIONS_SCHEMA,
    changeNote: { type: 'string', description: '写进变更记录的说明，不能为空。' },
  },
  required: ['id', 'version', 'changeNote'],
  additionalProperties: false,
} satisfies Record<string, unknown>

const removeParameters = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'K/E/U 编号。' },
    version: { type: 'string', description: '条目当前 version。' },
  },
  required: ['id', 'version'],
  additionalProperties: false,
} satisfies Record<string, unknown>

const expireParameters = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'K/E/U 编号。' },
    version: { type: 'string', description: '条目当前 version。' },
    reason: {
      type: 'string',
      description: '废弃原因，写清是事实错误、接口/版本下线、被替代还是不再适用。',
    },
    supersededBy: {
      type: 'string',
      description: '仅 experience 可选：替代它的 E 编号。knowledge/user 不支持。',
    },
  },
  required: ['id', 'version', 'reason'],
  additionalProperties: false,
} satisfies Record<string, unknown>

const recordParameters = {
  type: 'object',
  properties: {
    title: { type: 'string', description: '单行小标题，最多 150 字。' },
    body: {
      type: 'string',
      description:
        '正文。第一句写清这是决定、事实、证据还是后续变化；不要出现裸的 ## 或 ###（要分层用 #### 或代码块）。',
    },
    date: { type: 'string', description: 'YYYY-MM-DD，默认今天。' },
    at: { type: 'string', description: '24 小时制 HH:MM，默认当前时间；今天不能晚于现在。' },
  },
  required: ['title', 'body'],
  additionalProperties: false,
} satisfies Record<string, unknown>

const outputSchema = { type: 'string' } satisfies Record<string, unknown>

/**
 * 记忆工具：execute 在宿主进程直接调 lemon-memory-service，由 <workspace>/.lemon/memory
 * 的存储层用 node:fs 落盘——不经过 ctx.fs，因此不受会话 space/permission 的 fs 沙箱
 * 约束（autonomous 空间的 Worker 也能正常读写记忆库）。参数只接受 id 和正文，记忆根由
 * cwd 向上解析，不能借它指到任意路径。写入开关由 Worker 的 memory 档位控制，见
 * workerToolRestriction。
 */
export const MEMORY_TOOLS: readonly DshToolDefinition[] = [
  {
    name: 'lemon_memory_search',
    description: TOOL_PROMPTS.lemon_memory_search,
    parameters: searchParameters,
    output: { schema: outputSchema, render: (_args, value) => text(String(value)) },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      return search(recordOf(args), exec)
    },
  },
  {
    name: 'lemon_memory_get',
    description: TOOL_PROMPTS.lemon_memory_get,
    parameters: getParameters,
    output: { schema: outputSchema, render: (_args, value) => text(String(value)) },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      return getDetail(recordOf(args), exec)
    },
  },
  {
    name: 'lemon_memory_list',
    description: TOOL_PROMPTS.lemon_memory_list,
    parameters: listParameters,
    output: { schema: outputSchema, render: (_args, value) => text(String(value)) },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      return listMemory(recordOf(args), exec)
    },
  },
  {
    name: 'lemon_memory_record',
    description: TOOL_PROMPTS.lemon_memory_record,
    parameters: recordParameters,
    output: { schema: outputSchema, render: (_args, value) => text(String(value)) },
    execute: async (args, exec) => {
      return recordEntry(recordOf(args), exec)
    },
  },
  {
    name: 'lemon_memory_create',
    description: TOOL_PROMPTS.lemon_memory_create,
    parameters: createParameters,
    output: { schema: outputSchema, render: (_args, value) => text(String(value)) },
    execute: async (args, exec) => {
      return createEntry(recordOf(args), exec)
    },
  },
  {
    name: 'lemon_memory_update',
    description: TOOL_PROMPTS.lemon_memory_update,
    parameters: updateParameters,
    output: { schema: outputSchema, render: (_args, value) => text(String(value)) },
    execute: async (args, exec) => {
      return updateEntry(recordOf(args), exec)
    },
  },
  {
    name: 'lemon_memory_expire',
    description: TOOL_PROMPTS.lemon_memory_expire,
    parameters: expireParameters,
    output: { schema: outputSchema, render: (_args, value) => text(String(value)) },
    execute: async (args, exec) => {
      return expireMemoryEntry(recordOf(args), exec)
    },
  },
  {
    name: 'lemon_memory_remove',
    description: TOOL_PROMPTS.lemon_memory_remove,
    parameters: removeParameters,
    output: { schema: outputSchema, render: (_args, value) => text(String(value)) },
    execute: async (args, exec) => {
      return removeMemoryEntry(recordOf(args), exec)
    },
  },
]

/** 注册到 ctx.tools；服务未就绪时静默等待。 */
export function registerMemoryTools(
  ctx: Context,
  memoryDir: string = DEFAULT_MEMORY_DIR,
  mode: MemoryToolMode = 'full',
): void {
  const allowed = toolNamesForMode(mode)
  if (allowed.size === 0) return
  ctx.inject(['tools'], (child) => {
    const tools = (child as unknown as DshAgentServices).tools
    if (tools === undefined) return
    child.effect(() => {
      // 配置的目录名只在注册时注入 exec，工具实现本身保持无状态。
      const configured = [...MEMORY_TOOLS, ...OPEN_LOOP_TOOLS]
        .filter((tool) => allowed.has(tool.name))
        .map((tool) => ({
          ...tool,
          execute: (args: unknown, exec: DshToolRunContext) =>
            tool.execute(args, {
              ...exec,
              memoryDir,
              workspaceRegistry: workspaceRegistryFromContext(ctx),
            }),
        }))
      const disposers = configured.map((tool) => tools.register(tool))
      return () => {
        for (const dispose of disposers) dispose()
      }
    })
  })
}
