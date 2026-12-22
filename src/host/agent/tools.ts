/**
 * Agent 工具：按需检索、读取、记录和写入项目记忆库。
 *
 * 工具只接受 id，不接受任意文件路径；workspace 从 agent session cwd 解析。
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
import { UserStore } from '../memory/user.ts'
import { searchMemory } from '../retrieval/service.ts'
import type { SearchHit, SearchInput, SearchResult } from '../retrieval/types.ts'
import type { UserDimension, UserKind } from '../../shared/user-cognition.ts'
import { OPEN_LOOP_TOOLS } from './open-loops-tools.ts'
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
  relativePath,
  sectionsArg,
  stringArg,
  stringListArg,
  text,
} from './tool-utils.ts'

const MODULES = ['knowledge', 'experience', 'user', 'open_loops', 'records'] as const
type MemoryModuleId = (typeof MODULES)[number]

const SEARCH_LIMIT_DEFAULT = 10
const SEARCH_LIMIT_MAX = 20
const SECTION_MAX = 4000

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
  path: string
  version: string
  updated: string
  kind?: string
  dimension?: string
  group?: string
  sections: DetailSection[]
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

function truncate(value: string): string {
  if (value.length <= SECTION_MAX) return value
  return `${value.slice(0, SECTION_MAX)}\n…（已截断）`
}

function sectionsOf(map: Record<string, string>): DetailSection[] {
  return Object.entries(map).map(([name, body]) => ({ name, text: truncate(body) }))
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

  let detail: DetailResult
  if (/^K\d+$/.test(id)) {
    const view = await new KnowledgeStore(root).get(id)
    detail = {
      id: view.id,
      module: 'knowledge',
      title: view.title,
      status: view.status,
      tags: view.tags,
      sources: view.sources,
      path: relativePath(root, view.path),
      version: view.version,
      updated: view.updateTime,
      sections: sectionsOf(view.sections),
    }
  } else if (/^E\d+$/.test(id)) {
    const view = await new ExperienceStore(root).get(id)
    detail = {
      id: view.id,
      module: 'experience',
      title: view.title,
      status: view.status,
      tags: view.tags,
      sources: view.sources,
      path: relativePath(root, view.path),
      version: view.version,
      updated: view.updateTime,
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
      path: relativePath(root, view.path),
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
      path: relativePath(root, view.path),
      version: view.version,
      updated: view.updateTime,
      group: view.group,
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
      path: relativePath(root, view.path),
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
    `updated: ${detail.updated}`,
    `version: ${detail.version}`,
    `path: ${detail.path}`,
    ...(detail.tags.length === 0 ? [] : [`tags: ${detail.tags.join('、')}`]),
    ...(detail.sources.length === 0 ? [] : [`sources: ${detail.sources.join('、')}`]),
  ].join('\n')

  const body = detail.sections
    .map((section) => `## ${section.name}\n\n${section.text}`)
    .join('\n\n')

  return `[${detail.id}] ${detail.title}\n${meta}\n\n${body}`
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
    return `已创建 [${view.id}] ${view.title}（items，version ${view.version}）。\npath: ${relativePath(root, view.path)}`
  }
  if (module === 'experience') {
    const view = await new ExperienceStore(root).create({ title, tags, sources, sections })
    return `已创建 [${view.id}] ${view.title}（version ${view.version}）。\npath: ${relativePath(root, view.path)}`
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
    return `已创建 [${view.id}] ${view.title}（${view.status}，version ${view.version}）。\npath: ${relativePath(root, view.path)}`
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
    return `已更新 [${view.id}] ${view.title}（items，新 version ${view.version}）。\npath: ${relativePath(root, view.path)}`
  }
  if (/^E\d+$/.test(id)) {
    const view = await new ExperienceStore(root).update(id, version, {
      ...(title === undefined ? {} : { title }),
      ...(tags === undefined ? {} : { tags }),
      ...(sources === undefined ? {} : { sources }),
      ...(sections === undefined ? {} : { sections }),
      changeNote,
    })
    return `已更新 [${view.id}] ${view.title}（新 version ${view.version}）。\npath: ${relativePath(root, view.path)}`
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
    return `已更新 [${view.id}] ${view.title}（${view.status}，新 version ${view.version}）。\npath: ${relativePath(root, view.path)}`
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
    return `已删除 [${result.id}]。\npath: ${relativePath(root, result.path)}`
  }
  if (/^E\d+$/.test(id)) {
    const result = await new ExperienceStore(root).remove(id, version)
    return `已删除 [${result.id}]。\npath: ${relativePath(root, result.path)}`
  }
  if (/^U\d+$/.test(id)) {
    const result = await new UserStore(root).remove(id, version)
    return `已删除 [${result.id}]。\npath: ${relativePath(root, result.path)}`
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
    return `已废弃 [${view.id}] ${view.title}（expired，新 version ${view.version}）。\npath: ${relativePath(root, view.path)}`
  }
  if (/^E\d+$/.test(id)) {
    const view = await new ExperienceStore(root).expire(id, version, reason, supersededBy)
    return `已废弃 [${view.id}] ${view.title}（expired，新 version ${view.version}）。\npath: ${relativePath(root, view.path)}`
  }
  if (/^U\d+$/.test(id)) {
    if (supersededBy !== undefined) {
      throw new Error('INVALID_ARGUMENT: 只有 experience 支持 supersededBy')
    }
    const view = await new UserStore(root).expire({ id, version, reason })
    return `已废弃 [${view.id}] ${view.title}（expired，新 version ${view.version}）。\npath: ${relativePath(root, view.path)}`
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
    ? `已记录到 ${when}：${title}。\npath: ${relativePath(root, result.path)}`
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
      description: '搜索关键词，多个关键词用空格或逗号分隔。关键词越多筛选越严；同义说法分开搜索。',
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
  },
  required: ['id'],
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
            tool.execute(args, { ...exec, memoryDir }),
        }))
      const disposers = configured.map((tool) => tools.register(tool))
      return () => {
        for (const dispose of disposers) dispose()
      }
    })
  })
}
