/**
 * 当前对话轮的记忆活动。
 *
 * 纯客户端派生：从会话事件窗口里顺序读取本 Turn 的普通 `tool/call`/`tool/result`，
 * 以及 PTC 模式下的 `tool/ptc-dispatch`，把 lemon 记忆工具的结果解析成「查看 / 更新」
 * 条目。对话尾部的 MemoryActivityCard 读取它展示，历史会话回放时由同一份事件重建，
 * 无需宿主改动。PTC 派发事件不带 turn 字段，按事件流顺序归属当前 Turn。
 */

export type MemoryTabId = 'facts' | 'open-loops' | 'knowledge' | 'experience' | 'user-cognition'

export interface MemoryActivityRecord {
  /** 结算该结果的会话事件 seq；卡片按 Turn 结束位置截断。 */
  readonly seq: number
  readonly tab: MemoryTabId
  /** 展示用编号：K1 / E1 / U1 / OL-0001 / YYYY-MM-DD。 */
  readonly id: string
  readonly title: string
  readonly action: 'view' | 'update'
  /** 点击后聚焦的目标；已删除条目没有可聚焦的行。 */
  readonly key?: string
  readonly deleted?: boolean
  /** 更新调用没有实际改内容（例如重复记录同一段日记录）。 */
  readonly unchanged?: boolean
}

export interface MemoryActivityTurnData {
  readonly items: readonly MemoryActivityRecord[]
}

export interface MemoryActivityGroupItem {
  id: string
  title: string
  key?: string
  viewed: boolean
  updated: boolean
  unchanged: boolean
  deleted: boolean
}

export interface MemoryActivityGroup {
  tab: MemoryTabId
  items: MemoryActivityGroupItem[]
}

export interface MemoryActivityTurnLocation {
  readonly turn: number
  readonly end?: { readonly seq: number } | null
}

export interface MemoryActivityEventLike {
  readonly type: string
  readonly seq: number
  readonly surfaceOp?: unknown
  readonly data: {
    readonly turn?: unknown
    readonly callId?: string | number
    readonly name?: string
    readonly arguments?: unknown
    readonly rootCallId?: string | number
    readonly parentCallId?: string | number
    readonly subCallId?: string | number
    readonly isError?: boolean
    readonly content?: unknown
    readonly message?: {
      readonly isError?: boolean
      readonly content?: unknown
      readonly source?: { readonly callId?: string | number }
    }
  }
}

export interface MemoryActivityEventEntryLike {
  readonly type: string
  readonly event: MemoryActivityEventLike
}

export interface MemoryActivityEventWindowLike {
  readonly entries: readonly MemoryActivityEventEntryLike[]
}

export interface MemoryActivityEventFeed {
  getSnapshot(): MemoryActivityEventWindowLike
  subscribe(listener: () => void): () => void
}

const MEMORY_TOOL_NAMES: ReadonlySet<string> = new Set([
  'lemon_memory_search',
  'lemon_memory_get',
  'lemon_memory_record',
  'lemon_memory_create',
  'lemon_memory_update',
  'lemon_memory_expire',
  'lemon_memory_remove',
  'lemon_open_loops_focus',
  'lemon_open_loops_create',
  'lemon_open_loops_update',
  'lemon_open_loops_review',
  'lemon_open_loops_move',
  'lemon_open_loops_remove',
  'lemon_open_loops_close',
])

export function tabOfMemoryId(id: string): MemoryTabId | null {
  if (/^K\d+$/.test(id)) return 'knowledge'
  if (/^E\d+$/.test(id)) return 'experience'
  if (/^U\d+$/.test(id)) return 'user-cognition'
  if (/^OL-\d{4}$/.test(id)) return 'open-loops'
  if (/^\d{4}-\d{2}-\d{2}$/.test(id)) return 'facts'
  return null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringField(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key]
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

function parseArgs(raw: unknown): Record<string, unknown> {
  if (isRecord(raw)) return raw
  if (typeof raw !== 'string' || raw.trim() === '') return {}
  try {
    const value: unknown = JSON.parse(raw)
    return isRecord(value) ? value : {}
  } catch {
    return {}
  }
}

/** tool/result 的 content 通常是文本块数组；兼容直接给字符串或纯文本块。 */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (typeof block === 'string') {
      parts.push(block)
      continue
    }
    if (!isRecord(block)) continue
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

function firstLine(text: string): string {
  const cut = text.indexOf('\n')
  return (cut === -1 ? text : text.slice(0, cut)).trim()
}

function makeRecord(input: {
  seq: number
  id: string
  title?: string
  action: 'view' | 'update'
  deleted?: boolean
  unchanged?: boolean
}): MemoryActivityRecord | undefined {
  const tab = tabOfMemoryId(input.id)
  if (tab === null) return undefined
  const title = input.title?.trim() || input.id
  const deleted = input.deleted === true
  return {
    seq: input.seq,
    tab,
    id: input.id,
    title,
    action: input.action,
    ...(deleted ? { deleted: true } : { key: input.id }),
    ...(input.unchanged === true ? { unchanged: true } : {}),
  }
}

function parseSearch(seq: number, text: string): MemoryActivityRecord[] {
  const records: MemoryActivityRecord[] = []
  for (const rawLine of text.split('\n')) {
    const match = /^- \[([^\]]+)\]\s+(.+)$/.exec(rawLine.trim())
    if (!match) continue
    const id = match[1] ?? ''
    if (tabOfMemoryId(id) === null) continue
    const rest = match[2] ?? ''
    const previewIndex = rest.indexOf(' — ')
    const title =
      previewIndex >= 0
        ? rest.slice(0, previewIndex)
        : rest.replace(/（[a-zA-Z_]+(?:\/[^；（）]+)?；[^（）]*）$/, '')
    const record = makeRecord({ seq, id, title, action: 'view' })
    if (record !== undefined) records.push(record)
  }
  return records
}

function parseGet(seq: number, text: string, args: Record<string, unknown>): MemoryActivityRecord[] {
  const line = firstLine(text)
  const match = /^\[([^\]]+)\]\s*(.*)$/.exec(line)
  if (match === null) return []
  const id = match[1] ?? stringField(args, 'id')
  if (id === undefined) return []
  const title = match[2] ?? stringField(args, 'title')
  const record = makeRecord({
    seq,
    id,
    action: 'view',
    ...(title === undefined ? {} : { title }),
  })
  return record === undefined ? [] : [record]
}

function parseEntryWrite(seq: number, text: string, args: Record<string, unknown>): MemoryActivityRecord[] {
  const line = firstLine(text)
  const match = /^已(?:创建|更新|废弃) \[([^\]]+)\]\s*([\s\S]*?)（[^（）]*version [^\s）]+）/.exec(line)
  const id = match?.[1] ?? stringField(args, 'id')
  if (id === undefined) return []
  const title = match?.[2] ?? stringField(args, 'title')
  const record = makeRecord({
    seq,
    id,
    action: 'update',
    ...(title === undefined ? {} : { title }),
  })
  return record === undefined ? [] : [record]
}

function parseEntryRemove(seq: number, text: string, args: Record<string, unknown>): MemoryActivityRecord[] {
  const match = /^已删除 \[([^\]]+)\]/.exec(firstLine(text))
  const id = match?.[1] ?? stringField(args, 'id')
  if (id === undefined) return []
  const record = makeRecord({ seq, id, title: id, action: 'update', deleted: true })
  return record === undefined ? [] : [record]
}

function parseRecordWrite(seq: number, text: string, args: Record<string, unknown>): MemoryActivityRecord[] {
  const line = firstLine(text)
  const changed = /^已记录到 (\d{4}-\d{2}-\d{2})(?: \d{2}:\d{2})?：(.*)。$/.exec(line)
  if (changed) {
    const id = changed[1] ?? ''
    const record = makeRecord({
      seq,
      id,
      title: changed[2] ?? stringField(args, 'title') ?? id,
      action: 'update',
    })
    return record === undefined ? [] : [record]
  }
  const duplicate = /^这条内容已存在，未重复记录：(\d{4}-\d{2}-\d{2})(?: \d{2}:\d{2})?\s+(.*)。$/.exec(line)
  if (duplicate) {
    const id = duplicate[1] ?? ''
    const record = makeRecord({
      seq,
      id,
      title: duplicate[2] ?? stringField(args, 'title') ?? id,
      action: 'update',
      unchanged: true,
    })
    return record === undefined ? [] : [record]
  }
  // 容错：结果措辞变了但日期仍在第一行时，用参数标题兜底。
  const date = stringField(args, 'date') ?? /\d{4}-\d{2}-\d{2}/.exec(line)?.[0]
  if (date === undefined) return []
  const record = makeRecord({
    seq,
    id: date,
    title: stringField(args, 'title') ?? date,
    action: 'update',
  })
  return record === undefined ? [] : [record]
}

function parseOpenLoopsFocus(seq: number, text: string): MemoryActivityRecord[] {
  const records: MemoryActivityRecord[] = []
  for (const rawLine of text.split('\n')) {
    const match = /^- \[(OL-\d{4})\](?:\[[A-Z]\])?\s+(.*)$/.exec(rawLine.trim())
    if (!match) continue
    const id = match[1] ?? ''
    const rest = match[2] ?? ''
    const title = rest.replace(/（(?:score|priority|nextReview|next_review|version|due)[^（）]*）$/, '')
    const record = makeRecord({ seq, id, title, action: 'view' })
    if (record !== undefined) records.push(record)
  }
  return records
}

function parseOpenLoopWrite(seq: number, text: string, args: Record<string, unknown>): MemoryActivityRecord[] {
  const line = firstLine(text)
  const match =
    /^已(?:创建|更新|记录复核|转组) \[(OL-\d{4})\]\[[A-Z]\]\s*([\s\S]*?)（[^（）]*version [^\s）]+）/.exec(line)
  const id = match?.[1] ?? stringField(args, 'id')
  if (id === undefined) return []
  const title = match?.[2] ?? stringField(args, 'title')
  const record = makeRecord({
    seq,
    id,
    action: 'update',
    ...(title === undefined ? {} : { title }),
  })
  return record === undefined ? [] : [record]
}

function parseOpenLoopRemove(seq: number, text: string, args: Record<string, unknown>): MemoryActivityRecord[] {
  const match = /^已删除 \[(OL-\d{4})\]\[[A-Z]\]\s*([\s\S]*?)；/.exec(firstLine(text))
  const id = match?.[1] ?? stringField(args, 'id')
  if (id === undefined) return []
  const title = match?.[2] ?? id
  const record = makeRecord({ seq, id, title, action: 'update', deleted: true })
  return record === undefined ? [] : [record]
}

function parseOpenLoopClose(seq: number, text: string, args: Record<string, unknown>): MemoryActivityRecord[] {
  const line = firstLine(text)
  const match = /^已关闭 \[(OL-\d{4})\]\[[A-Z]\]\s*([\s\S]*?)；记录写至 (\d{4}-\d{2}-\d{2})/.exec(line)
  const id = match?.[1] ?? stringField(args, 'id')
  const title = match?.[2] ?? stringField(args, 'title') ?? id ?? ''
  const date = match?.[3] ?? stringField(args, 'date') ?? /\d{4}-\d{2}-\d{2}/.exec(line)?.[0]
  const records: MemoryActivityRecord[] = []
  if (id !== undefined) {
    const loop = makeRecord({ seq, id, title, action: 'update', deleted: true })
    if (loop !== undefined) records.push(loop)
  }
  if (date !== undefined) {
    const recordTitle = stringField(args, 'title') ?? (id === undefined ? title : `关闭 ${id}：${title}`)
    const entry = makeRecord({ seq, id: date, title: recordTitle, action: 'update' })
    if (entry !== undefined) records.push(entry)
  }
  return records
}

export function parseMemoryActivityResult(
  toolName: string,
  args: Record<string, unknown>,
  text: string,
  seq: number,
): MemoryActivityRecord[] {
  try {
    switch (toolName) {
      case 'lemon_memory_search':
        return parseSearch(seq, text)
      case 'lemon_memory_get':
        return parseGet(seq, text, args)
      case 'lemon_memory_record':
        return parseRecordWrite(seq, text, args)
      case 'lemon_memory_create':
      case 'lemon_memory_update':
      case 'lemon_memory_expire':
        return parseEntryWrite(seq, text, args)
      case 'lemon_memory_remove':
        return parseEntryRemove(seq, text, args)
      case 'lemon_open_loops_focus':
        return parseOpenLoopsFocus(seq, text)
      case 'lemon_open_loops_create':
      case 'lemon_open_loops_update':
      case 'lemon_open_loops_review':
      case 'lemon_open_loops_move':
        return parseOpenLoopWrite(seq, text, args)
      case 'lemon_open_loops_remove':
        return parseOpenLoopRemove(seq, text, args)
      case 'lemon_open_loops_close':
        return parseOpenLoopClose(seq, text, args)
      default:
        return []
    }
  } catch {
    return []
  }
}

function explicitTurn(event: MemoryActivityEventLike): number | undefined {
  const turn = event.data.turn
  return typeof turn === 'number' && Number.isSafeInteger(turn) && turn >= 0 ? turn : undefined
}

/**
 * 从会话事件窗口提取某个 Turn 到指定 seq 为止的记忆活动。
 *
 * 普通工具调用按 `tool/call` + `tool/result` 配对；PTC 内嵌工具调用只产生
 * `tool/ptc-dispatch-start` / `tool/ptc-dispatch`，两者都没有 turn 字段，因此按
 * 事件顺序维护「当前 Turn」（与官方 LocationIndex 一致），窗口缺 turn/start
 * 时再用 rootCallId 对应的顶层调用/结果补出 Turn。
 */
export function selectMemoryActivityFromEvents(
  entries: readonly MemoryActivityEventEntryLike[] | undefined | null,
  turn: number | undefined,
  endSeq?: number,
): readonly MemoryActivityRecord[] {
  if (
    entries === undefined ||
    entries === null ||
    turn === undefined ||
    !Number.isSafeInteger(turn) ||
    turn < 0 ||
    endSeq === undefined ||
    !Number.isFinite(endSeq)
  ) {
    return []
  }

  const events: MemoryActivityEventLike[] = []
  for (const entry of entries) {
    if (entry.type !== 'event') continue
    const event = entry.event
    if (event === undefined || event === null || typeof event.seq !== 'number') continue
    if (event.seq > endSeq) continue
    events.push(event)
  }
  events.sort((left, right) => left.seq - right.seq)

  // 顶层调用/结果带显式 turn；用它们给 PTC 的 rootCallId 建立兜底归属。
  const callTurns = new Map<string, number>()
  for (const event of events) {
    const eventTurn = explicitTurn(event)
    if (eventTurn === undefined) continue
    let callId: string | number | undefined
    if (event.type === 'tool/call') callId = event.data.callId
    else if (event.type === 'tool/result') callId = event.data.message?.source?.callId
    if (callId !== undefined) callTurns.set(String(callId), eventTurn)
  }

  const records: MemoryActivityRecord[] = []
  const calls = new Map<string, { name: string; args: Record<string, unknown> }>()
  let currentTurn: number | undefined

  for (const event of events) {
    const explicit = explicitTurn(event)
    const sessionScoped = event.data.turn === null
    if (event.type === 'turn/start' || event.type === 'step/start') currentTurn = explicit
    if (explicit !== undefined) currentTurn = explicit

    let effectiveTurn = sessionScoped ? undefined : explicit ?? currentTurn
    if (
      event.type === 'tool/ptc-dispatch' &&
      effectiveTurn === undefined &&
      !sessionScoped &&
      event.data.rootCallId !== undefined
    ) {
      effectiveTurn = callTurns.get(String(event.data.rootCallId))
    }

    if (effectiveTurn === turn) {
      if (event.type === 'tool/call') {
        const name = event.data.name
        const callId = event.data.callId
        if (name !== undefined && callId !== undefined && MEMORY_TOOL_NAMES.has(name)) {
          calls.set(String(callId), { name, args: parseArgs(event.data.arguments) })
        }
      } else if (event.type === 'tool/result') {
        if (event.surfaceOp === undefined || event.surfaceOp === 'append') {
          const message = event.data.message
          const callId = message?.source?.callId
          if (message !== undefined && callId !== undefined && message.isError !== true) {
            const call = calls.get(String(callId))
            if (call !== undefined) {
              records.push(
                ...parseMemoryActivityResult(call.name, call.args, resultText(message.content), event.seq),
              )
            }
          }
        }
      } else if (event.type === 'tool/ptc-dispatch') {
        const name = event.data.name
        if (event.data.isError !== true && name !== undefined && MEMORY_TOOL_NAMES.has(name)) {
          const args = isRecord(event.data.arguments) ? event.data.arguments : parseArgs(event.data.arguments)
          records.push(...parseMemoryActivityResult(name, args, resultText(event.data.content), event.seq))
        }
      }
    }

    if (event.type === 'turn/end' && currentTurn === explicit) currentTurn = undefined
  }

  return records
}

/** 把一次 Turn 的原始记录按模块分组；同一模块内相同编号+标题合并查看/更新标记。 */
export function groupMemoryActivity(records: readonly MemoryActivityRecord[]): MemoryActivityGroup[] {
  const groups = new Map<
    MemoryTabId,
    { tab: MemoryTabId; items: MemoryActivityGroupItem[]; index: Map<string, MemoryActivityGroupItem> }
  >()
  for (const record of records) {
    let group = groups.get(record.tab)
    if (group === undefined) {
      group = { tab: record.tab, items: [], index: new Map() }
      groups.set(record.tab, group)
    }
    const aggregateKey = `${record.id}\u0000${record.title}`
    let item = group.index.get(aggregateKey)
    if (item === undefined) {
      item = {
        id: record.id,
        title: record.title,
        viewed: false,
        updated: false,
        unchanged: false,
        deleted: false,
      }
      if (record.key !== undefined && record.deleted !== true) item.key = record.key
      group.index.set(aggregateKey, item)
      group.items.push(item)
    }
    if (record.action === 'view') {
      item.viewed = true
    } else if (record.unchanged === true) {
      if (!item.updated && !item.deleted) item.unchanged = true
    } else if (record.deleted === true) {
      item.deleted = true
      item.unchanged = false
      delete item.key
    } else {
      item.updated = true
      item.unchanged = false
    }
    if (record.deleted !== true && record.key !== undefined) item.key = record.key
  }
  return [...groups.values()].map(({ tab, items }) => ({ tab, items }))
}
