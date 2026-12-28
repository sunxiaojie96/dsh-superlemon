/**
 * 每轮第一步把记忆简报分几条快照消息注入。
 *
 * 每条消息带自己的 source.kind（dsh-superlemon:user / loops / knowledge / records），
 * 进入会话日志；同一组内容不变时不重复追加。
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'

import { buildMemoryContext } from '../memory/context.ts'
import type {
  DshAgent,
  DshContentBlock,
  DshContextSection,
  DshLlmService,
  DshPreStepDecision,
  DshPreStepPayload,
  DshSessionEvent,
  DshUserMessage,
} from './contracts.ts'
import { buildRelatedSections, splitQuery, warmRelatedIndex } from '../retrieval/index.ts'
import { planQueryKeywordsDetailed, type PlanQueryResult } from './planner.ts'
import type { LemonRetrievalHit, LemonRetrievalMeta, LemonRetrievalRun } from '../../shared/retrieval.ts'
import { finishRetrievalRun, startRetrievalRun } from '../retrieval/runs.ts'
import type { ShownMemory } from '../retrieval/index.ts'
import { DEFAULT_MEMORY_DIR } from '../memory/layout.ts'
import {
  DEFAULT_CONTEXT_SETTINGS,
  isRetrievalEnabled,
  type LemonMemoryLayers,
  type LemonMemoryContextSettings,
} from '../../shared/settings.ts'
import { isMemoryActiveForAgent, memoryRootForAgent } from './workspace.ts'
import { workspaceRegistryFromContext } from '../workspace-directory.ts'
import { isLemonWorker } from '../worker/marker.ts'
import { recordLastQuery } from '../retrieval/index.ts'

const SOURCE_PREFIX = 'dsh-superlemon'
const RELATED_KIND = 'dsh-superlemon:related'
/** 检索去重窗口：最近多少轮内注入过的条目不再重复展示。 */
const SHOWN_WINDOW_TURNS = 10
const RELATED_GROUP: MemoryContextGroup = { kind: RELATED_KIND, sections: [] }

const GROUP_LAYERS: Record<string, keyof LemonMemoryLayers> = {
  'dsh-superlemon:user': 'user',
  'dsh-superlemon:loops': 'loops',
  'dsh-superlemon:knowledge': 'knowledge',
  'dsh-superlemon:records': 'records',
}

const RELATED_LAYERS: Record<string, keyof LemonMemoryLayers> = {
  'dsh-superlemon:related-user': 'user',
  'dsh-superlemon:related-loops': 'loops',
  'dsh-superlemon:related-knowledge': 'knowledge',
  'dsh-superlemon:related-experience': 'knowledge',
  'dsh-superlemon:related-records': 'records',
}

function layerEnabled(layers: LemonMemoryLayers, layer: keyof LemonMemoryLayers | undefined): boolean {
  return layer === undefined || layers[layer]
}

export interface MemoryContextGroup {
  kind: string
  sections: readonly string[]
}

export const GROUP_NOTICES: Record<string, string> = {
  'dsh-superlemon:user':
    '这里只给用户规则、约束和相关认知的摘要，完整细节调用 lemon_memory_get，按 U 编号读取完整条目。',
  'dsh-superlemon:loops':
    '这里只给紧急事项的摘要，完整细节调用 lemon_memory_get，按 OL 编号读取完整条目。',
  'dsh-superlemon:knowledge':
    '这里只给知识和经验的概览，完整细节调用 lemon_memory_get，按 K 或 E 编号读取完整条目。',
  'dsh-superlemon:records':
    '这里只给今天/昨天记录的时间与标题，完整细节调用 lemon_memory_get，按日期 YYYY-MM-DD 读取。',
}

/** 四个记忆层；每层第一条实际注入的消息开头会带该层的使用说明。 */
export const CONTEXT_GROUPS: readonly MemoryContextGroup[] = [
  {
    kind: 'dsh-superlemon:user',
    sections: ['dsh-superlemon:rules', 'dsh-superlemon:constraints', 'dsh-superlemon:user'],
  },
  {
    kind: 'dsh-superlemon:loops',
    sections: ['dsh-superlemon:loops'],
  },
  {
    kind: 'dsh-superlemon:knowledge',
    sections: ['dsh-superlemon:knowledge', 'dsh-superlemon:experience'],
  },
  {
    kind: 'dsh-superlemon:records',
    sections: ['dsh-superlemon:records'],
  },
]

function blockText(blocks: readonly DshContentBlock[] | undefined): string {
  return (blocks ?? [])
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
    .trim()
}

function messageText(message: DshUserMessage): string {
  return blockText(message.content)
}

function queryFromStep(payload: DshPreStepPayload): string {
  const fresh = payload.messages
    .filter((message) => !message.source?.kind?.startsWith(SOURCE_PREFIX))
    .map(messageText)
    .filter((text) => text !== '')
  if (fresh.length > 0) return fresh.join('\n')

  const events = payload.agent.session.snapshotEvents?.() ?? []
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event === undefined) continue
    if (event.type !== 'user/message') continue
    if (event.data?.source?.kind !== 'user') continue
    const text = blockText(event.data.content)
    if (text !== '') return text
  }
  return ''
}

function isOnSurface(agent: DshAgent, event: DshSessionEvent): boolean {
  const nodes = agent.session.surface?.nodes
  if (nodes === undefined) return true
  return typeof (nodes as ReadonlySet<number>).has === 'function'
    ? (nodes as ReadonlySet<number>).has(event.seq)
    : (nodes as readonly number[]).includes(event.seq)
}

function lastSnapshot(agent: DshAgent, kind: string): readonly DshContextSection[] | undefined {
  const events = agent.session.snapshotEvents?.() ?? []
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event === undefined) continue
    if (event.type !== 'user/message') continue
    const source = event.data?.source
    if (source?.kind !== kind || source.form !== 'snapshot') continue
    if (!isOnSurface(agent, event)) continue
    return source.sections ?? []
  }
  return undefined
}

function sameSections(left: readonly DshContextSection[], right: readonly DshContextSection[]): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

/**
 * 从会话日志里收集最近 windowTurns 轮注入过的记忆条目。
 *
 * 轮龄按「真实用户消息」计数：pre-step 时当前轮的用户消息还没写进日志，
 * 所以注入当轮 age 为 0、下一轮为 1；只认 dsh-superlemon 的快照消息。
 */
export function collectShownMemory(
  agent: DshAgent,
  windowTurns: number = SHOWN_WINDOW_TURNS,
): Map<string, ShownMemory> {
  const events = agent.session.snapshotEvents?.() ?? []
  const snapshots: Array<{ ageBase: number; kind: string; lines: string[] }> = []
  let turns = 0
  for (const event of events) {
    if (event.type !== 'user/message') continue
    const source = event.data?.source
    if (source?.kind === 'user') {
      turns += 1
      continue
    }
    if (source?.kind === undefined || !source.kind.startsWith(SOURCE_PREFIX)) continue
    if (source.form !== 'snapshot') continue
    const lines: string[] = []
    for (const section of source.sections ?? []) {
      lines.push(...section.text.split('\n'))
    }
    snapshots.push({ ageBase: turns, kind: source.kind, lines })
  }

  const shown = new Map<string, ShownMemory>()
  for (const snapshot of snapshots) {
    if (turns - snapshot.ageBase >= windowTurns) continue
    for (const line of snapshot.lines) {
      const match = /^-\s+\[([^\]\s]+)\]/.exec(line)
      if (match?.[1] === undefined) continue
      shown.set(match[1], { line, kind: snapshot.kind })
    }
  }
  return shown
}

/** 把该层的使用说明放到第一条正文的最前面。 */
function withNotice(
  group: MemoryContextGroup,
  sections: readonly DshContextSection[],
): DshContextSection[] {
  const notice = GROUP_NOTICES[group.kind]
  const first = sections[0]
  if (notice === undefined || first === undefined) return [...sections]
  return [
    { name: first.name, text: `${notice}\n\n${first.text}` },
    ...sections.slice(1),
  ]
}

function snapshotMessage(
  group: MemoryContextGroup,
  sections: readonly DshContextSection[],
  text: string,
): DshUserMessage {
  return {
    id: `${group.kind}:${randomUUID()}`,
    role: 'user',
    content: [{ type: 'text', text }],
    source: {
      kind: group.kind,
      form: 'snapshot',
      sections,
    },
  }
}

/** 把本次检索摘要挂到当前轮真实的用户消息上，历史消息靠它展示卡片。 */
function attachRetrievalToUserMessage(
  messages: readonly DshUserMessage[],
  retrieval: LemonRetrievalMeta,
): DshUserMessage[] {
  let target = -1
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.source?.kind === 'user') {
      target = index
      break
    }
  }
  if (target === -1) return [...messages]
  return messages.map((message, index) =>
    index === target
      ? { ...message, source: { ...(message.source ?? {}), retrieval } }
      : message,
  )
}

/** 从快照 section 中取命中的条目：快照用 `### 标题`，相关检索用 `- [id] 标题 — 摘要`。 */
function sectionHit(module: string, text: string): LemonRetrievalHit {
  const heading = /^###\s+(.+?)\s*$/m.exec(text)
  if (heading?.[1] !== undefined) return { module, title: heading[1] }
  const bullet = /^-\s+\[([^\]]+)\]\s+(?:\[[^\]]+\]\s+)?(.+?)(?:\s+—\s+.*)?$/m.exec(text)
  if (bullet?.[1] === undefined || bullet[2] === undefined) return { module, title: '' }
  return { module, id: bullet[1], title: bullet[2].trim() }
}

/** 可选读取 llm 服务；不能直接 ctx.llm，没有 inject 时 Cordis 会抛错。 */
function readLlm(ctx: Context): DshLlmService | undefined {
  const get = (ctx as unknown as { get?: (name: string) => unknown }).get
  if (typeof get !== 'function') return undefined
  return get.call(ctx, 'llm') as DshLlmService | undefined
}

export function registerMemoryContext(
  ctx: Context,
  now: () => Date = () => new Date(),
  memoryDir: string = DEFAULT_MEMORY_DIR,
  getContext: () => LemonMemoryContextSettings = () => DEFAULT_CONTEXT_SETTINGS,
): void {
  const bus = ctx as unknown as {
    on(
      event: 'agent/pre-step',
      listener: (
        payload: DshPreStepPayload,
        next: () => Promise<DshPreStepDecision>,
      ) => Promise<DshPreStepDecision>,
    ): () => void
  }

  bus.on('agent/pre-step', async (payload, next) => {
    const settings = getContext()
    const decision = await next()
    if (!settings.enabled || decision.kind === 'reject' || payload.step !== 1 || payload.signal.aborted) {
      return decision
    }

    // Worker 有自己注入的人设与只读记忆策略，不再叠加标准记忆简报。
    if (isLemonWorker(payload.agent)) return decision
    // 未启用或已停用的工作区既不注入简报，也不触发相关检索与后台索引。
    const workspaceRegistry = workspaceRegistryFromContext(ctx)
    if (!isMemoryActiveForAgent(payload.agent, memoryDir, workspaceRegistry)) return decision

    try {
      const root = await memoryRootForAgent(payload.agent, memoryDir, workspaceRegistry)
      if (root === null) return decision

      const query = queryFromStep(payload)
      const retrievalEnabled = isRetrievalEnabled(settings)
      // 供「分词检索」tab 兜底读取；只在对话检索开启时记录，关闭后不再收集检索诊断。
      if (retrievalEnabled) recordLastQuery(payload.agent.session.header?.id, query)

      // 第一轮：完整简报一次；后续轮次：只按当前问题推荐可能相关的条目。
      if (payload.turn > 1) {
        if (!retrievalEnabled) return decision
        // 去重窗口可配置；0 表示关闭去重。
        const shown = collectShownMemory(payload.agent, settings.dedupeWindow)
        const showCard = settings.retrieval.showCard
        const sessionId = payload.agent.session.header?.id ?? ''
        const modelMode = settings.retrieval.mode === 'model'
        const runStartedAt = Date.now()
        const lexicalTerms = modelMode ? undefined : splitQuery(query).terms
        let plan: PlanQueryResult | undefined
        let runHits: LemonRetrievalHit[] = []
        let run: LemonRetrievalRun | undefined
        if (showCard && modelMode && sessionId !== '') {
          run = startRetrievalRun(
            sessionId,
            payload.turn,
            query,
            'model',
            settings.retrieval.timeoutSeconds * 1000,
          )
        }
        try {
          if (modelMode) {
            plan = await planQueryKeywordsDetailed({
              llm: readLlm(ctx),
              agent: payload.agent,
              messages: payload.messages,
              query,
              settings: settings.retrieval,
              modelSelection: payload.modelSelection,
              timeoutMs: settings.retrieval.timeoutSeconds * 1000,
              signal: payload.signal,
            })
          }
          const keywords = modelMode ? (plan?.keywords ?? []) : (lexicalTerms ?? [])
          const concepts = modelMode ? (plan?.concepts ?? []) : []
          const sections = (await buildRelatedSections({
            root,
            query,
            memoryDir,
            shown,
            mode: 'relaxed',
            ...(concepts.length > 0 ? { concepts } : {}),
          })).filter(
            (section) => layerEnabled(settings.layers, RELATED_LAYERS[section.name]),
          )
          runHits = sections
            .map((section) => sectionHit(section.name, section.text))
            .filter((hit) => hit.title !== '')
          const retrieval: LemonRetrievalMeta | undefined = showCard
            ? {
                mode: modelMode ? 'model' : 'lexical',
                ...(plan === undefined ? {} : { model: plan.model, ...(plan.effort === undefined ? {} : { effort: plan.effort }) }),
                durationMs: plan?.durationMs ?? (Date.now() - runStartedAt),
                fallback: plan?.fallback ?? !modelMode,
                keywords,
                hits: runHits,
                ...(plan?.tokens === undefined ? {} : { tokens: plan.tokens }),
              }
            : undefined
          const decided: DshPreStepDecision =
            retrieval === undefined
              ? decision
              : {
                  ...decision,
                  messages: attachRetrievalToUserMessage(decision.messages, retrieval),
                }
          if (sections.length === 0) return decided
          const previous = lastSnapshot(payload.agent, RELATED_KIND)
          if (previous !== undefined && sameSections(previous, sections)) return decided
          const text = sections.map((section) => section.text).join('\n\n')
          return {
            ...decided,
            messages: [
              ...decided.messages,
              snapshotMessage(RELATED_GROUP, sections, text),
            ],
          }
        } finally {
          if (run !== undefined) {
            finishRetrievalRun(run.id, {
              keywords: plan?.keywords ?? lexicalTerms ?? [],
              hits: runHits,
              ...(plan?.model === undefined ? {} : { model: plan.model }),
              ...(plan?.effort === undefined ? {} : { effort: plan.effort }),
              fallback: plan?.fallback ?? !modelMode,
              durationMs: plan?.durationMs ?? (Date.now() - runStartedAt),
              ...(plan?.error === undefined ? {} : { error: plan.error }),
              ...(plan?.tokens === undefined ? {} : { tokens: plan.tokens }),
            })
          }
        }
      }

      if (!settings.brief) return decision
      const context = await buildMemoryContext({
        root,
        query,
        now: now(),
        budget: settings.budget,
      })
      // 首轮顺手预热检索索引：磁盘读慢，等下一轮再建会卡住
      if (retrievalEnabled) void warmRelatedIndex(root, memoryDir)
      const appended: DshUserMessage[] = []

      for (const group of CONTEXT_GROUPS) {
        if (!layerEnabled(settings.layers, GROUP_LAYERS[group.kind])) continue
        const nextSections = context.sections.filter((section) =>
          group.sections.includes(section.name),
        )
        // 模块没有条目就完全不注入，也不发「当前没有」占位消息。
        if (nextSections.length === 0) continue

        const sections = withNotice(group, nextSections)
        const previous = lastSnapshot(payload.agent, group.kind)
        if (previous !== undefined && sameSections(previous, sections)) continue
        const text = sections.map((section) => section.text).join('\n\n')
        appended.push(snapshotMessage(group, sections, text))
      }

      if (appended.length === 0) return decision
      return {
        ...decision,
        messages: [...decision.messages, ...appended],
      }
    } catch (error) {
      console.warn('[dsh-superlemon] 上下文注入失败', error)
      return decision
    }
  })
}
