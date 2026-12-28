/**
 * open-loops 的 agent 工具：聚焦、创建、更新、复核、转组、删除、关闭。
 *
 * 读单条详情仍用 lemon_memory_get；按组/关键词搜索仍用 lemon_memory_search。
 */

import { checkVersion } from '../file-base/core.ts'
import { OpenLoopsStore } from '../memory/open-loops.ts'
import type {
  OpenLoopCreatePayload,
  OpenLoopUpdateInput,
  OpenLoopView,
} from '../memory/open-loops.ts'
import { OPEN_LOOP_GROUPS } from '../../shared/open-loops.ts'
import type { OpenLoopGroup, OpenLoopPriority } from '../../shared/open-loops.ts'
import {
  DEFAULT_THRESHOLD,
  scoreLoop,
  scoreParts,
  todayIso,
} from '../../shared/open-loops-scoring.ts'
import type { ScorePartKey } from '../../shared/open-loops-scoring.ts'
import type { DshToolDefinition, DshToolRunContext } from './contracts.ts'
import { appendDailyRecord } from './records.ts'
import { GROUP_HELP, TOOL_PROMPTS } from '../tool-prompts.ts'
import {
  SECTIONS_SCHEMA,
  booleanArg,
  integerArg,
  memoryRoot,
  nullableStringArg,
  recordOf,
  sectionsArg,
  stringArg,
  stringListArg,
  text,
} from './tool-utils.ts'

const GROUPS = OPEN_LOOP_GROUPS
const PRIORITIES: readonly OpenLoopPriority[] = ['高', '中', '低']
const FOCUS_GROUPS: readonly OpenLoopGroup[] = ['W', 'A', 'C', 'B', 'D']

const PART_LABEL: Record<ScorePartKey, string> = {
  base: '组底分',
  due: 'due',
  review: 'nextReview',
  priority: '优先级',
  stale: '陈旧',
}

function has(args: Record<string, unknown>, name: string): boolean {
  return Object.prototype.hasOwnProperty.call(args, name)
}

function groupArg(args: Record<string, unknown>, name = 'group'): OpenLoopGroup {
  const value = stringArg(args, name, true)
  if (!(GROUPS as readonly string[]).includes(value)) {
    throw new Error(`INVALID_ARGUMENT: ${name} 只能是 ${GROUPS.join('/')}`)
  }
  return value as OpenLoopGroup
}

function focusGroupsArg(args: Record<string, unknown>): OpenLoopGroup[] {
  const values = stringListArg(args, 'groups')
  if (values === undefined) return [...FOCUS_GROUPS]
  const groups: OpenLoopGroup[] = []
  for (const value of values) {
    if (!(GROUPS as readonly string[]).includes(value)) {
      throw new Error(`INVALID_ARGUMENT: groups 只能包含 ${GROUPS.join('/')}`)
    }
    if (value === 'N' || value === 'S') continue
    if (!groups.includes(value as OpenLoopGroup)) groups.push(value as OpenLoopGroup)
  }
  return groups
}

function priorityArg(args: Record<string, unknown>): OpenLoopPriority | undefined {
  const value = stringArg(args, 'priority')
  if (value === undefined) return undefined
  if (!(PRIORITIES as readonly string[]).includes(value)) {
    throw new Error(`INVALID_ARGUMENT: priority 只能是 ${PRIORITIES.join('/')}`)
  }
  return value as OpenLoopPriority
}

function createPayload(args: Record<string, unknown>): OpenLoopCreatePayload {
  const title = stringArg(args, 'title', true)
  const summary = stringArg(args, 'summary', true)
  const tags = stringListArg(args, 'tags') ?? []
  const sections = sectionsArg(args) ?? {}
  const priority = priorityArg(args)
  const reporter = stringArg(args, 'reporter')
  const due = nullableStringArg(args, 'due')
  const dueReason = nullableStringArg(args, 'dueReason')
  const nextReview = nullableStringArg(args, 'nextReview')
  return {
    title,
    summary,
    tags,
    sections,
    ...(priority === undefined ? {} : { priority }),
    ...(reporter === undefined ? {} : { reporter }),
    ...(due === undefined ? {} : { due }),
    ...(dueReason === undefined ? {} : { dueReason }),
    ...(nextReview === undefined ? {} : { nextReview }),
  }
}

function updatePatch(args: Record<string, unknown>): OpenLoopUpdateInput {
  const patch: OpenLoopUpdateInput = {
    id: stringArg(args, 'id', true),
    version: stringArg(args, 'version', true),
    changeNote: stringArg(args, 'changeNote', true),
  }
  if (has(args, 'title')) patch.title = stringArg(args, 'title', true)
  if (has(args, 'summary')) patch.summary = stringArg(args, 'summary', true)
  if (has(args, 'priority')) {
    const priority = priorityArg(args)
    if (priority !== undefined) patch.priority = priority
  }
  if (has(args, 'reporter')) patch.reporter = stringArg(args, 'reporter', true)
  if (has(args, 'tags')) {
    const tags = stringListArg(args, 'tags')
    if (tags !== undefined) patch.tags = tags
  }
  if (has(args, 'sections')) {
    const sections = sectionsArg(args)
    if (sections !== undefined) patch.sections = sections
  }
  if (has(args, 'due')) patch.due = nullableStringArg(args, 'due') ?? null
  if (has(args, 'dueReason')) patch.dueReason = nullableStringArg(args, 'dueReason') ?? null
  if (has(args, 'nextReview')) patch.nextReview = nullableStringArg(args, 'nextReview') ?? null
  return patch
}

function compareDate(a: string | undefined, b: string | undefined): number {
  if (a === undefined && b === undefined) return 0
  if (a === undefined) return 1
  if (b === undefined) return -1
  return a.localeCompare(b)
}

function viewLine(view: OpenLoopView): string {
  const detail = [
    `priority ${view.priority ?? '—'}`,
    ...(view.due === undefined ? [] : [`due ${view.due}`]),
    ...(view.nextReview === undefined ? [] : [`nextReview ${view.nextReview}`]),
    `version ${view.version}`,
  ].join('；')
  return `[${view.id}][${view.group}] ${view.title}（${detail}）`
}

function focus(args: Record<string, unknown>, exec: DshToolRunContext): Promise<string> {
  return (async () => {
    const root = await memoryRoot(exec)
    const limit = integerArg(args, 'limit', 8, 1, 20)
    const threshold = integerArg(args, 'threshold', DEFAULT_THRESHOLD, 0, 200)
    const includeN = booleanArg(args, 'includeN', true)
    const includeS = booleanArg(args, 'includeS', false)
    const groups = focusGroupsArg(args)
    const today = todayIso()
    const items = (await new OpenLoopsStore(root).list()).items

    const eligible = items
      .filter((item) => groups.includes(item.group))
      .map((item) => ({
        item,
        score: scoreLoop(item, today),
        parts: scoreParts(item, today),
      }))
    const qualified = eligible
      .filter((entry) => entry.score >= threshold)
      .sort(
        (left, right) =>
          right.score - left.score ||
          compareDate(left.item.nextReview, right.item.nextReview) ||
          compareDate(left.item.due, right.item.due) ||
          right.item.updateTime.localeCompare(left.item.updateTime) ||
          left.item.id.localeCompare(right.item.id),
      )
    const scored = qualified.slice(0, limit)
    const belowThreshold = eligible.length - qualified.length
    const notShown = qualified.length - scored.length

    const lines: string[] = []
    if (scored.length === 0) {
      lines.push(`没有达到阈值 ${threshold} 的未决条目（参与评分 ${eligible.length} 条，低于阈值 ${belowThreshold} 条）。`)
    } else {
      lines.push(`最该看（显示 ${scored.length} 条，共 ${qualified.length} 条达标，阈值 ${threshold}）：`)
      for (const { item, score, parts } of scored) {
        lines.push(
          `- [${item.id}][${item.group}] ${item.title}（score ${score}；priority ${item.priority ?? '—'}` +
            `${item.due === undefined ? '' : `；due ${item.due}`}` +
            `${item.nextReview === undefined ? '' : `；nextReview ${item.nextReview}`}）`,
        )
        if (item.preview) lines.push(`  ${item.preview}`)
        if (parts.length > 0) {
          lines.push(`  加分：${parts.map((part) => `${PART_LABEL[part.key]} +${part.value}`).join('；')}`)
        }
      }
    }
    lines.push(
      '',
      `评分范围：参与 ${eligible.length} 条，达标 ${qualified.length} 条，低于阈值 ${belowThreshold} 条` +
        `${notShown > 0 ? `；另有 ${notShown} 条达标但未在当前列表显示（limit ${limit}）` : ''}。`,
    )

    if (includeN) {
      const n = items
        .filter((item) => item.group === 'N')
        .sort(
          (left, right) =>
            compareDate(left.nextReview, right.nextReview) ||
            right.updateTime.localeCompare(left.updateTime) ||
            left.id.localeCompare(right.id),
        )
        .slice(0, limit)
      if (n.length > 0) {
        lines.push('', `长期关注（N，${n.length} 条）：`)
        for (const item of n) {
          lines.push(
            `- [${item.id}] ${item.title}（${item.nextReview === undefined ? '无 nextReview' : `nextReview ${item.nextReview}`}）`,
          )
          if (item.preview) lines.push(`  ${item.preview}`)
        }
      }
    }

    if (includeS) {
      const s = items
        .filter((item) => item.group === 'S')
        .sort(
          (left, right) =>
            compareDate(left.nextReview, right.nextReview) ||
            right.updateTime.localeCompare(left.updateTime) ||
            left.id.localeCompare(right.id),
        )
        .slice(0, limit)
      if (s.length > 0) {
        lines.push('', `已搁置（S，${s.length} 条）：`)
        for (const item of s) {
          lines.push(`- [${item.id}] ${item.title}${item.nextReview === undefined ? '' : `（nextReview ${item.nextReview}）`}`)
        }
      }
    }

    lines.push('', '需要完整正文时请按 id 单独读取。')
    return lines.join('\n')
  })()
}

async function create(args: Record<string, unknown>, exec: DshToolRunContext): Promise<string> {
  const root = await memoryRoot(exec)
  const group = groupArg(args)
  const view = await new OpenLoopsStore(root).create({
    group,
    ...createPayload(args),
  })
  return `已创建 ${viewLine(view)}`
}

async function update(args: Record<string, unknown>, exec: DshToolRunContext): Promise<string> {
  const root = await memoryRoot(exec)
  const view = await new OpenLoopsStore(root).update(updatePatch(args))
  return `已更新 ${viewLine(view)}`
}

async function review(args: Record<string, unknown>, exec: DshToolRunContext): Promise<string> {
  const root = await memoryRoot(exec)
  const id = stringArg(args, 'id', true)
  const version = stringArg(args, 'version', true)
  const note = stringArg(args, 'note', true)
  const nextReview = nullableStringArg(args, 'nextReview')
  const view = await new OpenLoopsStore(root).recordReview({
    id,
    version,
    note,
    ...(nextReview === undefined ? {} : { nextReview }),
  })
  return `已记录复核 ${viewLine(view)}`
}

async function move(args: Record<string, unknown>, exec: DshToolRunContext): Promise<string> {
  const root = await memoryRoot(exec)
  const id = stringArg(args, 'id', true)
  const version = stringArg(args, 'version', true)
  const targetGroup = groupArg(args, 'targetGroup')
  const store = new OpenLoopsStore(root)
  const source = await store.get(id)
  const view = await store.move({
    id,
    version,
    targetGroup,
    create: createPayload(args),
  })
  return `已转组 ${viewLine(view)}（从 ${source.group} 到 ${targetGroup}）`
}

async function remove(args: Record<string, unknown>, exec: DshToolRunContext): Promise<string> {
  const root = await memoryRoot(exec)
  const id = stringArg(args, 'id', true)
  const version = stringArg(args, 'version', true)
  const store = new OpenLoopsStore(root)
  const view = await store.get(id)
  await store.remove({ id, version })
  return `已删除 [${id}][${view.group}] ${view.title}；没有写记录。`
}

async function close(args: Record<string, unknown>, exec: DshToolRunContext): Promise<string> {
  const root = await memoryRoot(exec)
  const id = stringArg(args, 'id', true)
  const version = stringArg(args, 'version', true)
  const conclusion = stringArg(args, 'conclusion', true)
  const title = stringArg(args, 'title')
  const date = stringArg(args, 'date')
  const at = stringArg(args, 'at')
  const store = new OpenLoopsStore(root)
  const view = await store.get(id)
  checkVersion(view.path, version, view.version)

  const record = await appendDailyRecord(root, {
    title: title ?? `关闭 ${id}：${view.title}`,
    body: `[${id}][${view.group}] ${view.title}\n\n${conclusion}`,
    ...(date === undefined ? {} : { date }),
    ...(at === undefined ? {} : { at }),
  })

  try {
    await store.remove({ id, version })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const when = record.result.entryAt === undefined
      ? record.date
      : `${record.date} ${record.result.entryAt}`
    throw new Error(`记录已写入 ${when}，但删除未决条目失败：${message}`)
  }

  const when = record.result.entryAt === undefined
    ? record.date
    : `${record.date} ${record.result.entryAt}`
  return `已关闭 [${id}][${view.group}] ${view.title}；记录写至 ${when}，未决条目已删除。`
}

const groupProperty = {
  type: 'string',
  enum: [...GROUPS],
  description: `组：${GROUP_HELP}。按所选的组补齐条件必填字段：priority（除 N 组外）、nextReview（A 组）、reporter（W 组）；有 due 时还要 dueReason。`,
} satisfies Record<string, unknown>

const priorityProperty = {
  type: 'string',
  enum: [...PRIORITIES],
  description: '条件必填：N 组不写；其它组必须传。',
} satisfies Record<string, unknown>

const focusParameters = {
  type: 'object',
  properties: {
    limit: { type: 'integer', description: '默认 8，最多 20。' },
    groups: {
      type: 'array',
      items: { type: 'string', enum: [...GROUPS] },
      description: '参与评分的组，默认 W/A/C/B/D；N/S 用 includeN/includeS。',
    },
    includeN: { type: 'boolean', description: '是否列出 N 组长期关注，默认 true。' },
    includeS: { type: 'boolean', description: '是否列出 S 组已搁置，默认 false。' },
    threshold: { type: 'integer', description: `评分阈值，默认 ${DEFAULT_THRESHOLD}。` },
  },
  additionalProperties: false,
} satisfies Record<string, unknown>

const createParameters = {
  type: 'object',
  description: '条件必填（不在顶层 required 中，必须按 group 补齐）：priority 除 N 组外必传；A 组还要 nextReview；W 组还要 reporter；传 due 时必须同时传 dueReason。',
  properties: {
    group: groupProperty,
    title: { type: 'string' },
    summary: { type: 'string', description: '一句话摘要。' },
    tags: { type: 'array', items: { type: 'string' }, description: '2-5 个标签。' },
    priority: priorityProperty,
    due: { type: 'string', description: 'YYYY-MM-DD；N 组不允许；有 due 时必须同时给 dueReason。' },
    dueReason: { type: 'string', description: '条件必填：有 due 时必须同时传；没有 due 时不能写。' },
    nextReview: { type: 'string', description: 'YYYY-MM-DD；条件必填：A 组必须传。' },
    reporter: { type: 'string', description: '条件必填：W 组必须传。' },
    sections: SECTIONS_SCHEMA,
  },
  required: ['group', 'title', 'summary', 'tags', 'sections'],
  additionalProperties: false,
} satisfies Record<string, unknown>

const updateParameters = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'OL-0001。' },
    version: { type: 'string', description: '条目当前 version。' },
    title: { type: 'string' },
    summary: { type: 'string' },
    priority: priorityProperty,
    due: { type: 'string', description: '传空字符串清空；有 due 时必须同时给 dueReason。' },
    dueReason: { type: 'string', description: '有 due 时必填；传空字符串清空。' },
    nextReview: { type: 'string', description: '传空字符串清空。' },
    reporter: { type: 'string' },
    tags: { type: 'array', items: { type: 'string' } },
    sections: SECTIONS_SCHEMA,
    changeNote: { type: 'string', description: '写进变动记录的说明，不能为空。' },
  },
  required: ['id', 'version', 'changeNote'],
  additionalProperties: false,
} satisfies Record<string, unknown>

const reviewParameters = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    version: { type: 'string' },
    note: { type: 'string', description: '这次复核看到了什么；追加到变动记录。' },
    nextReview: { type: 'string', description: 'YYYY-MM-DD；传空字符串清空。' },
  },
  required: ['id', 'version', 'note'],
  additionalProperties: false,
} satisfies Record<string, unknown>

const moveParameters = {
  type: 'object',
  description: '条件必填（不在顶层 required 中，必须按 targetGroup 补齐）：priority 除 N 组外必传；A 组还要 nextReview；W 组还要 reporter；传 due 时必须同时传 dueReason。',
  properties: {
    id: { type: 'string' },
    version: { type: 'string' },
    targetGroup: groupProperty,
    title: { type: 'string' },
    summary: { type: 'string' },
    tags: { type: 'array', items: { type: 'string' } },
    priority: priorityProperty,
    due: { type: 'string', description: 'YYYY-MM-DD；N 组不允许；有 due 时必须同时给 dueReason。' },
    dueReason: { type: 'string', description: '条件必填：有 due 时必须同时传；没有 due 时不能写。' },
    nextReview: { type: 'string', description: 'YYYY-MM-DD；条件必填：转到 A 组时必须传。' },
    reporter: { type: 'string', description: '条件必填：转到 W 组时必须传。' },
    sections: SECTIONS_SCHEMA,
  },
  required: ['id', 'version', 'targetGroup', 'title', 'summary', 'tags', 'sections'],
  additionalProperties: false,
} satisfies Record<string, unknown>

const removeParameters = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    version: { type: 'string' },
  },
  required: ['id', 'version'],
  additionalProperties: false,
} satisfies Record<string, unknown>

const closeParameters = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    version: { type: 'string' },
    conclusion: { type: 'string', description: '最终结论，会写进当天记录。' },
    title: { type: 'string', description: '记录标题；默认用未决条目标题。' },
    date: { type: 'string', description: 'YYYY-MM-DD，默认今天。' },
    at: { type: 'string', description: 'HH:MM，默认当前时间。' },
  },
  required: ['id', 'version', 'conclusion'],
  additionalProperties: false,
} satisfies Record<string, unknown>

const outputSchema = { type: 'string' } satisfies Record<string, unknown>

export const OPEN_LOOP_TOOLS: readonly DshToolDefinition[] = [
  {
    name: 'lemon_open_loops_focus',
    description: TOOL_PROMPTS.lemon_open_loops_focus,
    parameters: focusParameters,
    output: { schema: outputSchema, render: (_args, value) => text(String(value)) },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => focus(recordOf(args), exec),
  },
  {
    name: 'lemon_open_loops_create',
    description: TOOL_PROMPTS.lemon_open_loops_create,
    parameters: createParameters,
    output: { schema: outputSchema, render: (_args, value) => text(String(value)) },
    execute: async (args, exec) => create(recordOf(args), exec),
  },
  {
    name: 'lemon_open_loops_update',
    description: TOOL_PROMPTS.lemon_open_loops_update,
    parameters: updateParameters,
    output: { schema: outputSchema, render: (_args, value) => text(String(value)) },
    execute: async (args, exec) => update(recordOf(args), exec),
  },
  {
    name: 'lemon_open_loops_review',
    description: TOOL_PROMPTS.lemon_open_loops_review,
    parameters: reviewParameters,
    output: { schema: outputSchema, render: (_args, value) => text(String(value)) },
    execute: async (args, exec) => review(recordOf(args), exec),
  },
  {
    name: 'lemon_open_loops_move',
    description: TOOL_PROMPTS.lemon_open_loops_move,
    parameters: moveParameters,
    output: { schema: outputSchema, render: (_args, value) => text(String(value)) },
    execute: async (args, exec) => move(recordOf(args), exec),
  },
  {
    name: 'lemon_open_loops_remove',
    description: TOOL_PROMPTS.lemon_open_loops_remove,
    parameters: removeParameters,
    output: { schema: outputSchema, render: (_args, value) => text(String(value)) },
    execute: async (args, exec) => remove(recordOf(args), exec),
  },
  {
    name: 'lemon_open_loops_close',
    description: TOOL_PROMPTS.lemon_open_loops_close,
    parameters: closeParameters,
    output: { schema: outputSchema, render: (_args, value) => text(String(value)) },
    execute: async (args, exec) => close(recordOf(args), exec),
  },
]
