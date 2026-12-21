/**
 * 查询诊断：把 session 里的真实用户消息交给检索分词器，供「分词检索」调试 tab 展示。
 *
 * 只服务调试视图，不参与记忆注入，也不持久化。按会话 id 保留最新一条，
 * 容量有上限，避免长时间运行时无限增长。
 */

import type { DshContentBlock, DshSessionEvent } from '../agent/contracts.ts'
import type { LemonTokenDebugResult } from '../../shared/memory.ts'
import { analyzeQuery, segmenterName } from './analyze.ts'

/** 最多保留的会话数；超出后按插入顺序淘汰最旧的。 */
const MAX_SESSIONS = 100

export interface LastQueryRecord {
  query: string
  updatedAt: number
}

const lastQueries = new Map<string, LastQueryRecord>()

export function recordLastQuery(sessionId: string | undefined, query: string): void {
  const text = query.trim()
  if (sessionId === undefined || sessionId === '' || text === '') return
  // 重新插入，让最近使用的会话排到 Map 尾部。
  lastQueries.delete(sessionId)
  lastQueries.set(sessionId, { query: text, updatedAt: Date.now() })
  while (lastQueries.size > MAX_SESSIONS) {
    const oldest = lastQueries.keys().next().value
    if (oldest === undefined) break
    lastQueries.delete(oldest)
  }
}

export function getLastQuery(sessionId: string): LastQueryRecord | undefined {
  return lastQueries.get(sessionId)
}

function blockText(blocks: readonly DshContentBlock[] | undefined): string {
  return (blocks ?? [])
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
    .trim()
}

/** 调试视图默认展示的最近用户消息条数。 */
export const DEBUG_MESSAGE_LIMIT = 10

export interface UserQuerySample {
  query: string
  updatedAt: number
}

/**
 * 从会话事件里取最近的若干条真实用户消息，按时间倒序返回（最新在前）。
 *
 * 只看 user/message，且 source.kind 必须是 user，排除插件注入的上下文消息。
 */
export function recentUserQueries(
  events: readonly DshSessionEvent[] | undefined,
  limit: number = DEBUG_MESSAGE_LIMIT,
): UserQuerySample[] {
  if (events === undefined || limit <= 0) return []
  const samples: UserQuerySample[] = []
  for (let index = events.length - 1; index >= 0 && samples.length < limit; index -= 1) {
    const event = events[index]
    if (event === undefined) continue
    if (event.type !== 'user/message') continue
    if (event.data?.source?.kind !== 'user') continue
    const text = blockText(event.data.content)
    if (text === '') continue
    samples.push({
      query: text,
      updatedAt: typeof event.time === 'number' ? event.time : 0,
    })
  }
  return samples
}

/** 最近一条真实用户消息的文本，供 pre-step 缓存兜底。 */
export function latestUserQuery(events: readonly DshSessionEvent[] | undefined): string | undefined {
  const samples = recentUserQueries(events, 1)
  return samples[0]?.query
}

/**
 * 对一批用户消息做检索分词，返回调试视图需要的结果。
 *
 * 展示的就是 `analyzeQuery` 真正交给索引的那组词，和线上检索同一套逻辑。
 */
export function diagnoseQueries(samples: readonly UserQuerySample[]): LemonTokenDebugResult {
  return {
    messages: samples.map((sample) => {
      const analyzed = analyzeQuery(sample.query)
      return {
        query: sample.query,
        updatedAt: sample.updatedAt,
        terms: analyzed.terms,
        dropped: analyzed.dropped,
        posMode: analyzed.posMode,
      }
    }),
    segmenter: segmenterName(),
  }
}
