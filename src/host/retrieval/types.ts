/**
 * 检索模块的公共类型。
 *
 * 这里只放“对外”的形状，不依赖具体存储和 MiniSearch；store 适配、索引实现
 * 都留在模块内部。这样后续把 lemon_memory_search 或自动注入迁移过来时，
 * 调用方只需要依赖这一份接口。
 */

export const SEARCH_MODULES = [
  'knowledge',
  'experience',
  'user',
  'open_loops',
  'records',
] as const

export type SearchModuleId = (typeof SEARCH_MODULES)[number]

/** 一条可被检索的记忆文档；正文已去掉 frontmatter，标题/标签单独成字段。 */
export interface SearchDocument {
  id: string
  module: SearchModuleId
  title: string
  body: string
  tags: string[]
  updated: string
  status?: string
  version?: string
}

export interface SearchFilters {
  /** 精确状态过滤；'all' 或省略表示不过滤。 */
  status?: string
  /** 标签过滤，语义为“同时包含”。 */
  tags?: string[]
}

export interface SearchInput {
  /** 关键词，空格或逗号分隔；不做问句解析。 */
  query: string
  /** 不传或空数组表示搜索全部模块。 */
  modules?: readonly SearchModuleId[]
  limit?: number
  filters?: SearchFilters
}

export interface SearchHit {
  id: string
  module: SearchModuleId
  title: string
  snippet: string
  score: number
  updated: string
  tags: string[]
  status?: string
  version?: string
}

export interface SearchResult {
  hits: SearchHit[]
  /** 过滤后、截断前的命中总数。 */
  total: number
}
