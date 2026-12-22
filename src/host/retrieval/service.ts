/**
 * 检索服务：模块唯一的对外入口。
 *
 * 负责输入校验、模块/状态/标签过滤、精确子串加分、摘要截断、limit；
 * 索引构建和缓存读取在 cache.ts，排序在 search-index.ts。
 *
 * 工具层（lemon_memory_search）暂时还没有切到这里；等这里测试稳定后再迁移。
 */

import { FieldError, ValidationError } from '../memory/errors.ts'
import { getRetrievalIndex } from './cache.ts'
import { buildIndex, searchBuilt } from './search-index.ts'
import { defaultTokenizer, type Tokenizer } from './tokenize.ts'
import {
  SEARCH_MODULES,
  type SearchDocument,
  type SearchHit,
  type SearchInput,
  type SearchModuleId,
  type SearchResult,
} from './types.ts'

const DEFAULT_LIMIT = 10
const MAX_LIMIT = 50
const MAX_QUERY_LENGTH = 200
const MAX_FILTER_TAGS = 20

export interface NormalizedSearchInput {
  query: string
  modules?: SearchModuleId[]
  limit: number
  filters: {
    status?: string
    tags: string[]
  }
}

export function normalizeSearchInput(input: SearchInput): NormalizedSearchInput {
  if (typeof input !== 'object' || input === null) {
    throw new ValidationError([new FieldError('input', '必须是对象')])
  }
  if (typeof input.query !== 'string') {
    throw new ValidationError([new FieldError('query', '必须是字符串')])
  }
  const query = input.query.trim()
  if (query.length === 0) {
    throw new ValidationError([new FieldError('query', '不能为空')])
  }
  if (query.length > MAX_QUERY_LENGTH) {
    throw new ValidationError([new FieldError('query', `不能超过 ${MAX_QUERY_LENGTH} 个字符`)])
  }

  let modules: SearchModuleId[] | undefined
  if (input.modules !== undefined) {
    if (!Array.isArray(input.modules)) {
      throw new ValidationError([new FieldError('modules', '必须是数组')])
    }
    const seen = new Set<SearchModuleId>()
    for (const value of input.modules) {
      if (typeof value !== 'string' || !(SEARCH_MODULES as readonly string[]).includes(value)) {
        throw new ValidationError([new FieldError('modules', `只能是 ${SEARCH_MODULES.join('/')}`)])
      }
      seen.add(value as SearchModuleId)
    }
    if (seen.size > 0) modules = [...seen]
  }

  const limit = input.limit ?? DEFAULT_LIMIT
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new ValidationError([new FieldError('limit', `必须是 1-${MAX_LIMIT} 的整数`)])
  }

  let status: string | undefined
  let tags: string[] = []
  if (input.filters !== undefined) {
    if (typeof input.filters !== 'object' || input.filters === null) {
      throw new ValidationError([new FieldError('filters', '必须是对象')])
    }
    if (input.filters.status !== undefined) {
      if (typeof input.filters.status !== 'string') {
        throw new ValidationError([new FieldError('filters.status', '必须是字符串')])
      }
      const trimmed = input.filters.status.trim()
      if (trimmed.length > 0 && trimmed !== 'all') status = trimmed
    }
    if (input.filters.tags !== undefined) {
      if (!Array.isArray(input.filters.tags)) {
        throw new ValidationError([new FieldError('filters.tags', '必须是数组')])
      }
      const seen = new Set<string>()
      for (const tag of input.filters.tags) {
        if (typeof tag !== 'string') {
          throw new ValidationError([new FieldError('filters.tags', '标签必须是字符串')])
        }
        const trimmed = tag.trim()
        if (trimmed.length > 0) seen.add(trimmed)
      }
      tags = [...seen]
      if (tags.length > MAX_FILTER_TAGS) {
        throw new ValidationError([new FieldError('filters.tags', `最多 ${MAX_FILTER_TAGS} 个标签`)])
      }
    }
  }

  const normalized: NormalizedSearchInput = { query, limit, filters: { tags } }
  if (modules !== undefined) normalized.modules = modules
  if (status !== undefined) normalized.filters.status = status
  return normalized
}

function snippetOf(doc: SearchDocument, query: string, tokens: readonly string[]): string {
  const plain = doc.body.replace(/^#{1,6}\s+/gm, '').replace(/\s+/g, ' ').trim()
  const source = plain.length > 0 ? plain : doc.title
  const lower = source.toLowerCase()

  let at = -1
  for (const token of tokens) {
    const index = lower.indexOf(token)
    if (index >= 0 && (at < 0 || index < at)) at = index
  }
  if (at < 0) {
    const index = lower.indexOf(query.toLowerCase())
    if (index >= 0) at = index
  }
  if (at < 0) at = 0

  const start = Math.max(0, at - 30)
  const end = Math.min(source.length, at + 90)
  const text = source.slice(start, end).trim()
  return `${start > 0 ? '…' : ''}${text}${end < source.length ? '…' : ''}`
}

function matchesFilters(doc: SearchDocument, filters: NormalizedSearchInput['filters']): boolean {
  if (filters.status !== undefined) {
    if (doc.status === undefined) return false
    // records 的 status 是完整日期，沿用工具历史的日期前缀语义（如 2026-01）。
    const prefixMatch = doc.module === 'records' && doc.status.startsWith(filters.status)
    if (doc.status !== filters.status && !prefixMatch) return false
  }
  for (const tag of filters.tags) {
    if (!doc.tags.includes(tag)) return false
  }
  return true
}

function runSearch(
  built: ReturnType<typeof buildIndex>,
  normalized: NormalizedSearchInput,
  tokenizer: Tokenizer,
  limit: number = normalized.limit,
): SearchResult {
  const ranked = searchBuilt(built, normalized.query, tokenizer)
  const query = normalized.query.toLowerCase()

  const filtered: Array<{ doc: SearchDocument; score: number }> = []
  for (const item of ranked) {
    if (normalized.modules !== undefined && !normalized.modules.includes(item.doc.module)) continue
    if (!matchesFilters(item.doc, normalized.filters)) continue

    let score = item.score
    if (query.length >= 2) {
      if (item.doc.title.toLowerCase().includes(query)) score += 4
      else if (item.doc.body.toLowerCase().includes(query)) score += 1
    }
    filtered.push({ doc: item.doc, score })
  }

  filtered.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score
    if (right.doc.updated !== left.doc.updated) return right.doc.updated.localeCompare(left.doc.updated)
    return left.doc.id.localeCompare(right.doc.id)
  })

  const tokens = [...new Set(tokenizer(normalized.query))]
  const hits: SearchHit[] = filtered.slice(0, limit).map(({ doc, score }) => {
    const hit: SearchHit = {
      id: doc.id,
      module: doc.module,
      title: doc.title,
      snippet: snippetOf(doc, normalized.query, tokens),
      score,
      updated: doc.updated,
      tags: [...doc.tags],
    }
    if (doc.status !== undefined) hit.status = doc.status
    if (doc.version !== undefined) hit.version = doc.version
    return hit
  })

  return { hits, total: filtered.length }
}

/** 纯内存入口，测试和不落盘的调用方用。 */
export function searchDocuments(
  docs: readonly SearchDocument[],
  input: SearchInput,
  tokenizer: Tokenizer = defaultTokenizer,
): SearchResult {
  const normalized = normalizeSearchInput(input)
  return runSearch(buildIndex(docs, tokenizer), normalized, tokenizer)
}

/** 从记忆库根目录搜索，索引走 workspace 级缓存。 */
export async function searchMemory(root: string, input: SearchInput): Promise<SearchResult> {
  const normalized = normalizeSearchInput(input)
  const built = await getRetrievalIndex(root)
  return runSearch(built, normalized, defaultTokenizer)
}

/**
 * 面板搜索：召回、过滤和排序与 searchMemory 完全相同，但不按工具上限截断。
 *
 * 面板还要在原地继续按月/分组等筛选，因此先返回完整有序命中，
 * 让调用方筛选时保留这里的相关度顺序。
 */
export async function searchMemoryAll(
  root: string,
  input: Pick<SearchInput, 'query' | 'modules'>,
): Promise<SearchResult> {
  const normalized = normalizeSearchInput(input)
  const built = await getRetrievalIndex(root)
  return runSearch(built, normalized, defaultTokenizer, Number.POSITIVE_INFINITY)
}
