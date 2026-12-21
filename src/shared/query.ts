/** 关键词切分和轻量相关性评分，供工具搜索和上下文注入共用。 */

/** 按英文逗号、中文逗号和空白切分；去重、保留顺序。 */
export function tokenizeQuery(query: string): string[] {
  const seen = new Set<string>()
  const tokens: string[] = []
  for (const part of query.toLowerCase().split(/[\s,，]+/)) {
    const token = part.trim()
    if (token === '' || seen.has(token)) continue
    seen.add(token)
    tokens.push(token)
  }
  return tokens
}

const LATIN_RE = /[a-z0-9]+(?:[-_][a-z0-9]+)*/g
const CJK_RE = /[\u3400-\u9fff]+/g

/** 查询里的泛词；只用于相关性打分，不影响工具搜索。 */
const LATIN_STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'being', 'but', 'by',
  'can', 'could', 'did', 'do', 'does', 'for', 'from', 'had', 'has', 'have',
  'he', 'her', 'here', 'him', 'his', 'how', 'i', 'if', 'in', 'into', 'is',
  'it', 'its', 'me', 'my', 'of', 'on', 'or', 'our', 'please', 'she',
  'should', 'that', 'the', 'their', 'them', 'they', 'this', 'to', 'was',
  'we', 'were', 'what', 'when', 'where', 'which', 'who', 'why', 'with',
  'would', 'you', 'your',
])

const CJK_STOP_WORDS = new Set([
  '一个', '一下', '什么', '么东', '做了', '东西', '可以', '哪些', '如何',
  '怎么', '我们', '我想', '想看', '是否', '看看', '这个', '这些', '那个',
  '那些', '他们', '你们', '为什', '了什', '吗', '呢', '吧', '啊', '的',
])

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function hasLatinWord(text: string, word: string): boolean {
  return new RegExp(`(^|[^a-z0-9])${escapeRegExp(word)}([^a-z0-9]|$)`).test(text)
}

function latinTerms(query: string): string[] {
  const terms = new Set<string>()
  for (const match of query.matchAll(LATIN_RE)) {
    const value = match[0]
    if (value.length < 2 || LATIN_STOP_WORDS.has(value)) continue
    terms.add(value)
    for (const part of value.split(/[-_]/)) {
      if (part.length >= 2 && !LATIN_STOP_WORDS.has(part)) terms.add(part)
    }
  }
  return [...terms]
}

function cjkTerms(query: string): string[] {
  const terms = new Set<string>()
  for (const match of query.matchAll(CJK_RE)) {
    const run = match[0]
    for (let index = 0; index + 1 < run.length; index += 1) {
      const gram = run.slice(index, index + 2)
      if (!CJK_STOP_WORDS.has(gram)) terms.add(gram)
    }
  }
  return [...terms]
}

/**
 * 标题/概览/标签和查询的相关性。
 *
 * 拉丁词按词边界匹配，中文按 2-gram 匹配；避免 `in` 命中 `deadline`、
 * `sh` 命中 `SHA256` 这类跨词子串误报。0 表示不相关。
 */
export function relevanceScore(
  query: string,
  text: string,
  tags: readonly string[] = [],
): number {
  const cleanQuery = query.trim().toLowerCase()
  if (cleanQuery === '') return 0

  const lines = text.toLowerCase().split(/\r?\n/)
  const title = lines[0] ?? ''
  const body = lines.slice(1).join('\n')
  const cleanTags = tags.map((tag) => tag.toLowerCase())

  let score = 0
  for (const word of latinTerms(cleanQuery)) {
    if (hasLatinWord(title, word)) score += 10
    else if (hasLatinWord(body, word)) score += 6
    for (const tag of cleanTags) {
      if (tag === word) score += 10
      else if (tag.includes(word)) score += 6
    }
  }

  let cjkScore = 0
  for (const gram of cjkTerms(cleanQuery)) {
    if (title.includes(gram)) cjkScore += 4
    else if (body.includes(gram)) cjkScore += 2
    for (const tag of cleanTags) {
      if (tag.includes(gram)) cjkScore += 3
    }
  }
  return score + Math.min(cjkScore, 30)
}
