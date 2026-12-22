/**
 * host/retrieval 的公开入口。
 *
 * 记忆检索只有这一个入口：工具搜索和后续轮次的自动注入都从这里取。
 * 文本拆分、索引、缓存、语料规则都在模块内部，调用方不需要再碰 agent/tokenize。
 */

export {
  analyzeField,
  analyzeQuery,
  isPublicStopword,
  primeDomain,
  segmentWords,
  segmenterName,
  tokenize,
} from './analyze.ts'
export type { AnalyzedText, FieldTokens, Term, Token } from './analyze.ts'
export { getRetrievalIndex, resetRetrievalCache, retrievalStats } from './cache.ts'
export { loadDocuments } from './corpus.ts'
export type { CorpusIssue, LoadedCorpus } from './corpus.ts'
export {
  DEBUG_MESSAGE_LIMIT,
  diagnoseQueries,
  getLastQuery,
  latestUserQuery,
  recentUserQueries,
  recordLastQuery,
} from './diagnostics.ts'
export type { LastQueryRecord, UserQuerySample } from './diagnostics.ts'
export { fingerprintOf } from './fingerprint.ts'
export {
  buildRelatedSections,
  relatedIndexStats,
  resetRelatedIndexCache,
  warmRelatedIndex,
} from './related.ts'
export type {
  BuildRelatedSectionsOptions,
  RelatedModule,
  RelatedSection,
  ShownMemory,
} from './related.ts'
export { splitQuery } from './split.ts'
export type { SplitResult, SplitTerm } from './split.ts'
export { buildIndex, searchBuilt } from './search-index.ts'
export type { BuiltIndex, IndexedDocument, RankedDocument } from './search-index.ts'
export { normalizeSearchInput, searchDocuments, searchMemory, searchMemoryAll } from './service.ts'
export type { NormalizedSearchInput } from './service.ts'
export { defaultTokenizer, tokenizeText } from './tokenize.ts'
export type { Tokenizer } from './tokenize.ts'
export type {
  SearchDocument,
  SearchFilters,
  SearchHit,
  SearchInput,
  SearchModuleId,
  SearchResult,
} from './types.ts'
export { SEARCH_MODULES } from './types.ts'
