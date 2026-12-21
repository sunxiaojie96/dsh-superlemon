/**
 * 后续轮次的「相关记忆」检索：输入拆分、索引、检索、分组都在检索模块内部。
 *
 * 与旧的 relevanceScore/BM25 实现的区别：
 *   - 文本拆分沿用 analyze.ts（中文分词、词性、2-gram、路径/命名空间抽取）
 *   - 索引与打分用 MiniSearch，和 lemon_memory_search 同一套引擎
 *   - 默认严格 AND；自动相关检索用 relaxed：概念组 OR 召回 + required 覆盖 + 加权打分
 *   - 选条目按模块配额，避免单个模块刷屏
 */

import MiniSearch from 'minisearch'

import { ExperienceStore } from '../memory/experience.ts'
import { KnowledgeStore } from '../memory/knowledge.ts'
import { OpenLoopsStore } from '../memory/open-loops.ts'
import { RecordsStore } from '../memory/records.ts'
import { UserStore } from '../memory/user.ts'
import type { RetrievalConcept } from '../../shared/retrieval.ts'
import { analyzeQuery, primeDomain, segmentWords, tokenize } from './analyze.ts'
import { fingerprintOf } from './fingerprint.ts'
import { splitQuery, type SplitTerm } from './split.ts'

export interface RelatedSection {
  name: string
  text: string
}

export type RelatedModule = 'user' | 'knowledge' | 'experience' | 'loops' | 'records'

export interface BuildRelatedSectionsOptions {
  root: string
  query: string
  /** 兼容旧调用；新索引在进程内缓存，不再写 runtime 目录 */
  memoryDir?: string
  /** 每类记忆每轮最多给几条，默认 user/知识/经验/事件流各 2、记录 1 */
  quota?: Partial<Record<RelatedModule, number>>
  /** 本会话最近几轮已经注入过的条目（id → 展示行与来源），用于去重 */
  shown?: ReadonlyMap<string, ShownMemory>
  /**
   * 'and'（默认）：所有词必须同时命中；'relaxed'：概念组 OR 召回 + required 覆盖 + 加权过滤。
   */
  mode?: 'and' | 'relaxed'
  /** 模型 planner 给的概念分组；给了就按组内 OR、组间 required 覆盖检索。 */
  concepts?: readonly RetrievalConcept[]
  /** 兼容旧调用方的扁平关键词；按可选概念处理，不再本地拆词。 */
  keywords?: readonly string[]
}

/** 会话里最近展示过的条目：展示行原文 + 注入时的快照 kind。 */
export interface ShownMemory {
  line: string
  kind: string
}

/** 本模块注入的相关记忆快照统一用这个 kind；简报的 kind 按模块区分。 */
const RELATED_SOURCE_KIND = 'dsh-superlemon:related'

const MODULE_SECTION: Record<RelatedModule, { name: string; heading: string }> = {
  user: { name: 'dsh-superlemon:related-user', heading: '## 相关用户认知' },
  knowledge: { name: 'dsh-superlemon:related-knowledge', heading: '## 相关知识' },
  experience: { name: 'dsh-superlemon:related-experience', heading: '## 相关经验' },
  loops: { name: 'dsh-superlemon:related-loops', heading: '## 相关事件流' },
  records: { name: 'dsh-superlemon:related-records', heading: '## 相关记录' },
}

const DEFAULT_QUOTA: Record<RelatedModule, number> = {
  user: 2,
  knowledge: 2,
  experience: 2,
  loops: 2,
  records: 1,
}

const NOTICE =
  '说明：以下是根据当前问题检索到的可能相关记忆，只是摘要；查看细节请调用 lemon_memory_get，按 id 读取完整条目。'

const LINE_MAX = 160

/**
 * 日记录只用「摘要 + 条目标题」建索引。
 * 条目正文不参与：单日记录会越记越长，全文会让这一天变成任何话题都能命中的万能条目。
 */
function recordIndexBody(summary: string, raw: string): string {
  const titles: string[] = []
  for (const line of raw.split('\n')) {
    const match = /^###\s+(.+)$/.exec(line.trim())
    if (match?.[1] !== undefined) titles.push(match[1].trim())
  }
  return titles.length === 0 ? summary : `${summary}\n${titles.join('\n')}`
}

/** 建索引时不参与匹配的元数据小节：来源、变更记录这类只对人工追溯有意义。 */
const META_SECTIONS: ReadonlySet<string> = new Set([
  '来源', '变更记录', '修改记录', '验证记录', '依据来源', '反证', '参考',
])

/**
 * 把 markdown 正文压成可索引文本：去掉 `## ` 标题、丢掉元数据小节。
 * 标题行不进正文，是因为标题已经单独作为字段参与加权，重复计入会虚高。
 */
function indexableBody(raw: string): string {
  const parts = raw.split(/\n(?=## )/)
  const kept: string[] = []
  for (const part of parts) {
    const heading = /^## (.+)/.exec(part)
    if (heading === null) {
      const cleaned = part.replace(/^# .*$/m, '').trim()
      if (cleaned !== '') kept.push(cleaned)
      continue
    }
    const name = (heading[1] ?? '').trim()
    if (META_SECTIONS.has(name)) continue
    const content = part.slice(heading[0].length).trim()
    if (content !== '') kept.push(content)
  }
  return kept.join('\n')
}

function oneLine(value: string): string {
  const text = value.replace(/\s+/g, ' ').trim()
  return text.length > LINE_MAX ? `${text.slice(0, LINE_MAX)}…` : text
}

interface RelatedDocument {
  id: string
  module: RelatedModule
  title: string
  tags: string[]
  body: string
  summary?: string
  updated: string
}

interface Candidates {
  docs: RelatedDocument[]
  groups: Map<string, string>
}

async function loadCandidates(root: string): Promise<Candidates> {
  const [users, knowledge, experience, loops, records] = await Promise.all([
    new UserStore(root).list({ includeBody: true }),
    new KnowledgeStore(root).list({ status: 'items', sort: 'id', includeBody: true }),
    new ExperienceStore(root).list({ status: 'active', sort: 'update_time', includeBody: true }),
    new OpenLoopsStore(root).list(),
    new RecordsStore(root).list({ includeBody: true }).catch(() => []),
  ])

  const docs: RelatedDocument[] = []
  const groups = new Map<string, string>()

  for (const item of users.items) {
    if (item.status !== 'confirmed') continue
    docs.push({
      id: item.id,
      module: 'user',
      title: item.title,
      tags: item.tags,
      body: indexableBody(item.body ?? item.preview),
      updated: item.updateTime,
    })
  }
  for (const item of knowledge) {
    docs.push({
      id: item.id,
      module: 'knowledge',
      title: item.title,
      tags: item.tags,
      body: indexableBody(item.body ?? item.preview),
      updated: item.updateTime,
    })
  }
  for (const item of experience) {
    docs.push({
      id: item.id,
      module: 'experience',
      title: item.title,
      tags: item.tags,
      body: indexableBody(item.body ?? item.preview),
      updated: item.updateTime,
    })
  }
  for (const item of loops.items) {
    groups.set(item.id, item.group)
    docs.push({
      id: item.id,
      module: 'loops',
      title: item.title,
      tags: item.tags,
      body: item.summary,
      updated: item.updateTime,
    })
  }
  for (const item of records) {
    docs.push({
      id: item.date,
      module: 'records',
      title: item.title,
      tags: item.tags,
      body: recordIndexBody(item.summary, item.body ?? ''),
      summary: item.summary,
      updated: item.date,
    })
  }

  return { docs, groups }
}

/** 索引侧分词：与 analyzeField 同构（短句和正文都走 Segmenter + 2-gram）。 */
function indexTokens(text: string): string[] {
  return tokenize(text, false).tokens.map((token) => token.text)
}

interface RelatedIndex {
  fingerprint: string
  index: MiniSearch<RelatedDocument>
  docs: Map<string, RelatedDocument>
  groups: Map<string, string>
}

const CACHE = new Map<string, RelatedIndex>()

/** 索引缓存命中情况，供测试与排查查看。 */
export const relatedIndexStats = { memory: 0, rebuild: 0 }

/** 测试用：清空进程内缓存，强制重新构建。 */
export function resetRelatedIndexCache(): void {
  CACHE.clear()
}

function buildRelatedIndex(docs: readonly RelatedDocument[]): MiniSearch<RelatedDocument> {
  const index = new MiniSearch<RelatedDocument>({
    idField: 'id',
    fields: ['title', 'tags', 'body'],
    storeFields: ['module', 'title', 'tags', 'body', 'summary', 'updated'],
    tokenize: (text) => indexTokens(text),
    extractField: (doc, field) => {
      const value = (doc as unknown as Record<string, unknown>)[field]
      if (Array.isArray(value)) return value.join(' ')
      return typeof value === 'string' ? value : ''
    },
    searchOptions: {
      boost: { title: 3, tags: 2.5 },
      combineWith: 'AND',
      prefix: false,
      fuzzy: false,
    },
  })
  index.addAll(docs)
  return index
}

async function loadIndex(root: string): Promise<RelatedIndex> {
  const fingerprint = await fingerprintOf(root)
  const hit = CACHE.get(root)
  if (hit !== undefined && hit.fingerprint === fingerprint) {
    relatedIndexStats.memory += 1
    return hit
  }

  const { docs, groups } = await loadCandidates(root)

  // 把记忆库自己的标题/标签当作领域词，让分词器认识本项目术语
  const domainWords = new Set<string>()
  for (const doc of docs) {
    for (const source of [doc.title, ...doc.tags]) {
      for (const word of segmentWords(source)) domainWords.add(word)
    }
  }
  primeDomain(domainWords)

  const cached: RelatedIndex = {
    fingerprint,
    index: buildRelatedIndex(docs),
    docs: new Map(docs.map((doc) => [doc.id, doc])),
    groups,
  }
  CACHE.set(root, cached)
  relatedIndexStats.rebuild += 1
  return cached
}

/** 预热索引：提前在后台建好，避免下一轮首次检索时卡住。 */
export async function warmRelatedIndex(root: string, _memoryDir?: string): Promise<void> {
  try {
    await loadIndex(root)
  } catch {
    // 预热失败不影响主流程
  }
}

interface RankedDocument {
  doc: RelatedDocument
  score: number
  /** relaxed 模式下命中了几个概念；AND 模式不填。 */
  matched?: number
}

interface PlannedPhrase {
  terms: string[]
  weights: Map<string, number>
  weight: number
}

interface PlannedConcept {
  phrases: PlannedPhrase[]
  required: boolean
  weight: number
}

interface ConceptQuery {
  concepts: PlannedConcept[]
  lexical: boolean
}

/** 把一个关键词短语拆成检索词；组内短语按 AND（短语完整命中），概念之间按 OR。 */
function planPhrase(text: string): PlannedPhrase | null {
  const analyzed = analyzeQuery(text)
  const weights = new Map<string, number>()
  for (const term of analyzed.terms) {
    if (term.text === '') continue
    const previous = weights.get(term.text)
    if (previous === undefined || term.weight > previous) weights.set(term.text, term.weight)
  }
  if (weights.size === 0) return null
  const terms = [...weights.keys()]
  const weight = [...weights.values()].reduce((sum, value) => sum + value, 0)
  return { terms, weights, weight }
}

function modelConceptQuery(
  concepts: readonly RetrievalConcept[],
  keywords?: readonly string[],
): ConceptQuery | null {
  const source: readonly RetrievalConcept[] = concepts.length > 0
    ? concepts
    : (keywords ?? []).map((term) => ({ terms: [term], required: false }))
  const planned: PlannedConcept[] = []
  for (const concept of source) {
    const phrases: PlannedPhrase[] = []
    const seen = new Set<string>()
    for (const term of concept.terms) {
      const phrase = planPhrase(term)
      if (phrase === null) continue
      const key = phrase.terms.join(' ')
      if (seen.has(key)) continue
      seen.add(key)
      phrases.push(phrase)
    }
    if (phrases.length === 0) continue
    const weight = Math.max(...phrases.map((phrase) => phrase.weight))
    planned.push({ phrases, required: concept.required, weight })
  }
  if (planned.length === 0) return null
  return { concepts: planned, lexical: false }
}

/** 词法模式的客观强信号：路径、命名空间、带符号标识符和带数字的编号必须命中。 */
function isStrongTerm(term: SplitTerm): boolean {
  if (term.channel === 'ident') return true
  return term.channel === 'latin' && /[0-9]/.test(term.text)
}

function lexicalConceptQuery(query: string): ConceptQuery | null {
  const split = splitQuery(query)
  const details = split.details.length > 0
    ? split.details
    : split.terms.map((text): SplitTerm => ({ text, weight: 1, channel: 'word' }))
  const concepts: PlannedConcept[] = []
  for (const detail of details) {
    const phrase = planPhrase(detail.text)
    if (phrase === null) continue
    concepts.push({
      phrases: [phrase],
      required: isStrongTerm(detail),
      weight: phrase.weight,
    })
  }
  return concepts.length === 0 ? null : { concepts, lexical: true }
}

function conceptMatches(concept: PlannedConcept, matched: ReadonlySet<string>): boolean {
  return concept.phrases.some((phrase) =>
    phrase.terms.every((term) => matched.has(term)),
  )
}

function searchConcepts(cached: RelatedIndex, plan: ConceptQuery): RankedDocument[] {
  const termWeights = new Map<string, number>()
  const allTerms = new Set<string>()
  for (const concept of plan.concepts) {
    const factor = concept.required ? 1.5 : 0.8
    for (const phrase of concept.phrases) {
      for (const term of phrase.terms) {
        allTerms.add(term)
        const weight = (phrase.weights.get(term) ?? 1) * factor
        const previous = termWeights.get(term)
        if (previous === undefined || weight > previous) termWeights.set(term, weight)
      }
    }
  }
  const terms = [...allTerms]
  if (terms.length === 0) return []

  const results = cached.index.search(terms.join(' '), {
    tokenize: () => terms,
    combineWith: 'OR',
    boost: { title: 3, tags: 2.5 },
    boostTerm: (term) => termWeights.get(term) ?? 1,
    prefix: false,
    fuzzy: false,
  })
  const required = plan.concepts.filter((concept) => concept.required)
  const totalWeight = plan.concepts.reduce((sum, concept) => sum + concept.weight, 0)
  const ranked: RankedDocument[] = []
  for (const result of results) {
    const matchedTerms = new Set(result.queryTerms)
    let matched = 0
    let matchedWeight = 0
    let requiredMatched = true
    for (const concept of plan.concepts) {
      const ok = conceptMatches(concept, matchedTerms)
      if (ok) {
        matched += 1
        matchedWeight += concept.weight
      }
      if (concept.required && !ok) {
        requiredMatched = false
        break
      }
    }
    if (!requiredMatched) continue
    if (required.length === 0) {
      if (matched < 1) continue
      if (plan.lexical) {
        const minMatched = plan.concepts.length <= 2
          ? 1
          : Math.max(2, Math.ceil(plan.concepts.length * 0.4))
        if (matched < minMatched) continue
        if (totalWeight > 0 && matchedWeight / totalWeight < 0.3) continue
      }
    }
    const doc = cached.docs.get(String(result.id))
    if (doc === undefined) continue
    ranked.push({ doc, score: Number(result.score), matched })
  }
  const top = ranked[0]?.score ?? 0
  return ranked.filter((item) => top === 0 || item.score >= top * 0.25)
}

function searchDocuments(
  cached: RelatedIndex,
  query: string,
  mode: 'and' | 'relaxed' = 'and',
  keywords?: readonly string[],
  concepts?: readonly RetrievalConcept[],
): RankedDocument[] {
  if (mode === 'relaxed' || (concepts !== undefined && concepts.length > 0)) {
    let plan: ConceptQuery | null
    if (concepts !== undefined && concepts.length > 0) {
      plan = modelConceptQuery(concepts)
    } else if (keywords !== undefined && keywords.length > 0) {
      plan = modelConceptQuery([], keywords)
    } else {
      plan = lexicalConceptQuery(query)
    }
    return plan === null ? [] : searchConcepts(cached, plan)
  }

  const analyzed = analyzeQuery(query)
  // 去重：同一个词可能同时来自整词和 2-gram 通道
  const terms = [...new Set(analyzed.terms.map((term) => term.text))]
  if (terms.length === 0) return []

  const ranked: RankedDocument[] = []
  for (const result of cached.index.search(query, {
    tokenize: () => terms,
    combineWith: 'AND',
    boost: { title: 3, tags: 2.5 },
    prefix: false,
    fuzzy: false,
  })) {
    const doc = cached.docs.get(String(result.id))
    if (doc === undefined) continue
    ranked.push({ doc, score: Number(result.score) })
  }
  return ranked
}

function lineOf(doc: RelatedDocument, groups: Map<string, string>): string {
  const title = oneLine(doc.title)
  const body = oneLine(doc.summary ?? doc.body)
  if (doc.module === 'loops') {
    const group = groups.get(doc.id)
    const tag = group === undefined ? '' : `[${group}] `
    return `- [${doc.id}] ${tag}${title} — ${body}`
  }
  return `- [${doc.id}] ${title} — ${body}`
}

/** 根据当前用户消息检索可能相关的记忆，返回按模块分组的 section。 */
export async function buildRelatedSections(
  options: BuildRelatedSectionsOptions,
): Promise<RelatedSection[]> {
  const query = options.query.trim()
  if (query === '') return []

  const cached = await loadIndex(options.root)
  if (cached.docs.size === 0) return []

  const quota: Record<RelatedModule, number> = { ...DEFAULT_QUOTA, ...options.quota }
  const shown = options.shown
  const lineFor = (doc: RelatedDocument): string => lineOf(doc, cached.groups)

  const ranked = searchDocuments(cached, query, options.mode, options.keywords, options.concepts)
  if (ranked.length === 0) return []

  // 最近展示过、内容没变的条目先剔掉再按配额选，避免配额被旧条目占满
  const kept: RankedDocument[] = []
  const used: Record<RelatedModule, number> = {
    user: 0,
    knowledge: 0,
    experience: 0,
    loops: 0,
    records: 0,
  }
  for (const item of ranked) {
    const prior = shown?.get(item.doc.id)
    if (prior !== undefined && prior.line === lineFor(item.doc)) continue
    if (used[item.doc.module] >= quota[item.doc.module]) continue
    used[item.doc.module] += 1
    kept.push(item)
  }
  if (kept.length === 0) return []

  // 同来源、展示行变了：内容更新过，重新展示并标注
  const updated = new Set<string>()
  if (shown !== undefined) {
    for (const item of kept) {
      const prior = shown.get(item.doc.id)
      if (prior === undefined || prior.kind !== RELATED_SOURCE_KIND) continue
      if (prior.line !== lineFor(item.doc)) updated.add(item.doc.id)
    }
  }

  // 按模块聚合，模块顺序按各自最高分（结果已全局按分数排序，取首次出现顺序即可）
  const buckets = new Map<RelatedModule, RankedDocument[]>()
  for (const item of kept) {
    const bucket = buckets.get(item.doc.module) ?? []
    bucket.push(item)
    buckets.set(item.doc.module, bucket)
  }

  const sections: RelatedSection[] = []
  for (const [module, items] of buckets) {
    const meta = MODULE_SECTION[module]
    const lines = items
      .map((item) => {
        const line = lineFor(item.doc)
        if (line === '') return ''
        return updated.has(item.doc.id) ? `${line}（已更新）` : line
      })
      .filter((line) => line !== '')
    if (lines.length === 0) continue
    sections.push({ name: meta.name, text: `${meta.heading}\n${lines.join('\n')}` })
  }

  const first = sections[0]
  if (first !== undefined) {
    const notice = updated.size === 0
      ? NOTICE
      : `${NOTICE}\n标注（已更新）的条目内容有变化，以这里为准。`
    sections[0] = { name: first.name, text: `${notice}\n\n${first.text}` }
  }
  return sections
}
