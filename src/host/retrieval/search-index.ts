/**
 * MiniSearch 的薄封装：只负责“把文档变成索引”和“给查询返回候选 + 分数”。
 *
 * 模块过滤、状态/标签过滤、精确子串加分、摘要截断都不在这里做，留给
 * service；这样索引层可以被独立测试，也方便以后替换排序实现。
 */

import MiniSearch from 'minisearch'

import { defaultTokenizer, type Tokenizer } from './tokenize.ts'
import type { SearchDocument } from './types.ts'

export interface IndexedDocument extends SearchDocument {
  /** 跨模块唯一：`module:id`。 */
  ref: string
}

export interface BuiltIndex {
  index: MiniSearch<IndexedDocument>
  docs: Map<string, IndexedDocument>
}

export interface RankedDocument {
  doc: IndexedDocument
  score: number
}

export function buildIndex(
  docs: readonly SearchDocument[],
  tokenizer: Tokenizer = defaultTokenizer,
): BuiltIndex {
  const index = new MiniSearch<IndexedDocument>({
    idField: 'ref',
    fields: ['title', 'tags', 'body'],
    storeFields: ['module', 'title', 'tags', 'updated', 'status', 'version'],
    tokenize: (text) => tokenizer(text),
    extractField: (doc, field) => {
      const value = doc[field as keyof IndexedDocument]
      if (Array.isArray(value)) return value.join(' ')
      return typeof value === 'string' ? value : ''
    },
    searchOptions: {
      boost: { title: 3, tags: 2.5 },
      // 多词按 OR 召回：命中任一分词即可，由 BM25 让具体词的权重高于常见词。
      // 不用全词 AND：一个分词错位或词表不一致，就会把相关记忆直接筛空。
      combineWith: 'OR',
      prefix: false,
      fuzzy: false,
    },
  })

  const indexed: IndexedDocument[] = docs.map((doc) => ({
    ...doc,
    ref: `${doc.module}:${doc.id}`,
  }))
  index.addAll(indexed)

  return {
    index,
    docs: new Map(indexed.map((doc) => [doc.ref, doc])),
  }
}

/** 查询候选（未做模块/状态/标签过滤，也未截断）。 */
export function searchBuilt(
  built: BuiltIndex,
  query: string,
  tokenizer: Tokenizer = defaultTokenizer,
): RankedDocument[] {
  if (tokenizer(query).length === 0) return []

  const ranked: RankedDocument[] = []
  for (const result of built.index.search(query)) {
    if (typeof result.id !== 'string') continue
    const doc = built.docs.get(result.id)
    if (doc === undefined) continue
    ranked.push({ doc, score: Number(result.score) })
  }
  return ranked
}
