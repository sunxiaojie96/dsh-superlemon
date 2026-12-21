/**
 * 检索用的文本分析层：把一段自然语言/代码混杂的输入拆成带权重的检索词。
 *
 * 流程：
 *   ① 抽取特殊结构（路径、命名空间、带符号标识符）→ 整体保留
 *   ② 含「:」的命名空间再拆段（dsh-superlemon:related → dsh-superlemon、related）
 *   ③ 剩余文本走分词（jieba 可用时按词性过滤，否则 Segmenter + 2-gram）
 *   ④ 合并去重，取最大权重
 *
 * 不涉及打分与索引；那些在 search.ts。本文件不依赖 memory 业务层，可单独复用。
 */

import * as jieba from '@isdk/nlp-jieba'

import baiduStopwords from '../../../assets/stopwords/baidu_stopwords.txt'
import cnStopwords from '../../../assets/stopwords/cn_stopwords.txt'
import hitStopwords from '../../../assets/stopwords/hit_stopwords.txt'
import scuStopwords from '../../../assets/stopwords/scu_stopwords.txt'

export type TermChannel = 'ident' | 'ident-part' | 'latin' | 'word' | 'gram'

export interface Term {
  text: string
  weight: number
  tf: number
  /** 分词来源，仅用于调试展示；检索打分不依赖它。 */
  channel?: TermChannel
}

export interface Dropped {
  text: string
  reason: string
}

export interface Token {
  text: string
  weight: number
  channel: TermChannel
  parts?: readonly string[]
  /** jieba 把两个连续 OOV 单字拼成的词；索引可以用，拆查询词时应丢弃。 */
  oov?: boolean
}

export interface TokenizeResult {
  tokens: Token[]
  words: string[]
  dropped: Dropped[]
}

function parseWordList(raw: string): string[] {
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
}

/**
 * 公开中文停用词表的并集（cn / 哈工大 / 百度 / 川大），来源见 assets/stopwords/。
 *
 * 这些表是通用语料（新闻、邮件）整理出来的，会带进一批在技术文档里有意义的词
 * （开始、结果、经过、根据、所有…），所以配合领域白名单使用：命中白名单的词不丢。
 * 用 setStopWords() 可以整体覆盖。
 */
const PUBLIC_STOPWORDS: ReadonlySet<string> = new Set([
  ...parseWordList(cnStopwords),
  ...parseWordList(hitStopwords),
  ...parseWordList(baiduStopwords),
  ...parseWordList(scuStopwords),
])

let STOP_WORDS: ReadonlySet<string> = PUBLIC_STOPWORDS

let STOPWORD_DOMAIN_EXEMPTION = true

/** 停用词是否对领域词豁免（命中记忆库标题/标签的词不丢）。 */
export function setStopwordDomainExemption(enabled: boolean): void {
  STOPWORD_DOMAIN_EXEMPTION = enabled
}

/** 覆盖停用词表（传空数组等于关闭）。 */
export function setStopWords(words: Iterable<string>): void {
  STOP_WORDS = new Set(words)
}

/** 是否属于公开停用词表（不判断领域豁免）。 */
export function isPublicStopword(value: string): boolean {
  return PUBLIC_STOPWORDS.has(value)
}

/**
 * 虚字：只用来判断「这个单字是否阻断兜底 2-gram」。
 * 单字本身一律不进词表，所以这张表不影响检索词，只影响被切碎的复合词能否拼回来
 * （「东|财」不能被阻断，而「的|实」应该被阻断）。
 */
const FUNC_CHARS: ReadonlySet<string> = new Set([
  '的', '了', '着', '过', '是', '在', '我', '你', '他', '她', '它', '们',
  '这', '那', '有', '和', '与', '也', '就', '都', '而', '及', '被', '把',
  '对', '为', '以', '之', '于', '其', '所', '如', '果', '但', '还', '又',
  '没', '很', '太', '会', '能', '要', '吗', '呢', '吧', '啊', '个', '些',
  '怎', '么', '哪', '什', '呀', '请', '帮',
])

/** 纯虚词词性：连词、副词、介词、代词、数词、量词、语气、时间、方位、疑问、习语。 */
const DROP_TAGS: ReadonlySet<string> = new Set([
  'c', 'd', 'p', 'r', 'm', 'q', 'y', 'e', 'o', 'f', 't', 'ry', 'l', 'rz', 'zg',
])

const STOP_LATIN: ReadonlySet<string> = new Set([
  'the', 'and', 'for', 'are', 'was', 'were', 'this', 'that', 'with', 'you',
  'your', 'from', 'have', 'has', 'had', 'not', 'but', 'can', 'does', 'did',
  'what', 'when', 'where', 'which', 'who', 'why', 'how', 'all', 'any', 'our',
])

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff]+/g
const LATIN_RE = /[A-Za-z][A-Za-z0-9]*/g
const IDENT_RE = /[A-Za-z0-9_$][A-Za-z0-9_$]*(?:[.:_/-][A-Za-z0-9_$]+)+/g
const CJK_ONLY = /^[\u3400-\u9fff]+$/

/** 领域词白名单：出现在记忆库标题/标签里的词，即使词性像虚词也保留。 */
const DOMAIN = new Set<string>()
/** 全局词频（跨模块合并）：判断某个词在记忆库里到底存不存在。 */
const GLOBAL_DF = new Map<string, number>()

interface JiebaTag {
  word: string
  tag: string
}

interface JiebaApi {
  tag(sentence: string, hmm?: boolean | null): JiebaTag[]
  split(text: string, options?: { mode?: string; hmm?: boolean | null } | null): string[]
  hasWord(word: string): boolean
  addDefaultDict(clear?: boolean | null): void
  addWord(word: string, freq?: number | null, tag?: string | null): number
  removeWord(word: string): boolean
}

interface JiebaTag {
  word: string
  tag: string
}

interface JiebaApi {
  tag(sentence: string, hmm?: boolean | null): JiebaTag[]
  split(text: string, options?: { mode?: string; hmm?: boolean | null } | null): string[]
  hasWord(word: string): boolean
  addDefaultDict(clear?: boolean | null): void
  addWord(word: string, freq?: number | null, tag?: string | null): number
  removeWord(word: string): boolean
}

let jiebaReady = false

/** 兜底 2-gram 的权重：分词器认不出的复合词靠它兜住，但它也是噪声来源。 */
let GRAM_WEIGHT = 0.7

export function setGramWeight(weight: number): void {
  GRAM_WEIGHT = weight
}

/**
 * 分词器是插件的内联依赖（wasm 随 dist 一起打包），首次使用时装载词典。
 * 装载失败不阻断检索，退回 Intl.Segmenter。
 */
function jiebaApi(): JiebaApi | null {
  try {
    if (!jiebaReady) {
      jieba.addDefaultDict(false)
      jiebaReady = true
    }
    return jieba as unknown as JiebaApi
  } catch {
    return null
  }
}

const SEGMENTER: Intl.Segmenter | null =
  typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh', { granularity: 'word' }) : null

export function normalize(text: string): string {
  return text.normalize('NFKC').toLowerCase()
}

function splitCamel(value: string): string[] {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/\s+/)
    .filter((part) => part !== '')
}

/** 把已抽出的特殊结构从原文里抹掉，剩余文本再做正常分词。 */
function stripIdents(text: string, idents: readonly string[]): string {
  let rest = text
  for (const ident of idents) rest = rest.split(ident).join(' ')
  return rest
}

export function setDomainWords(words: Iterable<string>): void {
  DOMAIN.clear()
  for (const word of words) DOMAIN.add(word)
}

export function addDomainWords(words: Iterable<string>): void {
  for (const word of words) DOMAIN.add(word)
}

export function setCorpusDf(pairs: Iterable<readonly [string, number]>): void {
  GLOBAL_DF.clear()
  for (const [term, count] of pairs) GLOBAL_DF.set(term, (GLOBAL_DF.get(term) ?? 0) + count)
}

export function corpusDfOf(term: string): number {
  return GLOBAL_DF.get(term) ?? 0
}

/** 领域词白名单判定：本身在库里，或它是某个库内词的一部分（如「前端」之于「前端开发」）。 */
function inDomain(word: string): boolean {
  if (DOMAIN.has(word)) return true
  for (const known of DOMAIN) if (known.length > word.length && known.includes(word)) return true
  return false
}

export function jiebaAvailable(): boolean {
  return jiebaApi() !== null
}

export function isKnownWord(value: string): boolean {
  const api = jiebaApi()
  if (api === null) return false
  try {
    return api.hasWord(value)
  } catch {
    return false
  }
}

/**
 * 连续两枚非虚字单字拼回一个词（只处理长度正好为 2 的连续单字段）。
 * 用于修复分词器没能识别出的复合词，如「幂|等」→「幂等」。
 */
function joinOovRuns(pieces: readonly { word: string; tag: string }[]): { word: string; tag: string }[] {
  const out: { word: string; tag: string }[] = []
  let run: string[] = []
  const flush = (): void => {
    if (run.length === 2) {
      const joined = run.join('')
      out.push({ word: joined, tag: '' })
    } else {
      for (const char of run) out.push({ word: char, tag: '' })
    }
    run = []
  }
  for (const piece of pieces) {
    const first = piece.word.charAt(0)
    if (piece.word.length === 1 && !FUNC_CHARS.has(first)) {
      run.push(piece.word)
      continue
    }
    flush()
    out.push(piece)
  }
  flush()
  return out
}

/**
 * 切分：特殊结构整体保留，剩余文本分词。
 * jieba 可用时按词性过滤，否则用 Segmenter + 字符 2-gram 兜底。
 */
export function tokenize(text: string, usePos = true): TokenizeResult {
  const tokens: Token[] = []
  const words: string[] = []
  const dropped: Dropped[] = []
  const api = usePos ? jiebaApi() : null

  const push = (
    value: string,
    weight: number,
    channel: TermChannel,
    parts?: readonly string[],
    oov = false,
  ): void => {
    if (value === '') return
    tokens.push(parts === undefined
      ? { text: value, weight, channel, oov }
      : { text: value, weight, channel, parts, oov })
  }
  const drop = (value: string, reason: string): void => {
    dropped.push({ text: value, reason })
  }

  // ① 特殊结构：整体当一个词
  const idents = [...text.matchAll(IDENT_RE)].map((match) => match[0])
  const boundary = stripIdents(text, idents)

  for (const ident of idents) {
    const whole = normalize(ident)
    // 路径 / 命名空间按 / 和 : 切段，连字符属于名字本身不拆
    const parts: string[] = []
    for (const segment of ident.split(/[/:]+/)) {
      if (segment === '') continue
      const clean = normalize(segment)
      if (clean.length >= 2 && !STOP_LATIN.has(clean)) parts.push(clean)
    }
    push(whole, 1.5, 'ident', parts)

    // ② 含「:」的命名空间再拆段
    if (ident.includes(':')) {
      for (const segment of ident.split(/[:]+/)) {
        const part = normalize(segment)
        if (part === '' || part === whole || part.length < 2) continue
        push(part, 1, 'ident-part')
      }
    }
  }

  // ③ 剩余文本：拉丁词
  for (const match of boundary.matchAll(LATIN_RE)) {
    const value = match[0].toLowerCase()
    if (value.length < 3) {
      drop(value, '拉丁词过短')
      continue
    }
    if (STOP_LATIN.has(value)) {
      drop(value, '拉丁停用词')
      continue
    }
    push(value, 1, 'latin')
  }

  // ③ 剩余文本：中文
  for (const match of normalize(boundary).matchAll(CJK_RE)) {
    const run = match[0]
    const covered = new Array<boolean>(run.length).fill(false)
    const blocked = new Array<boolean>(run.length).fill(false)

    if (api !== null) {
      let offset = 0
      const pieces = joinOovRuns(api.tag(run, true))
      let previousDropped: string | null = null

      for (const piece of pieces) {
        const value = piece.word
        const start = offset
        offset += value.length
        const previous = previousDropped
        previousDropped = null

        const tag = piece.tag
        if (STOP_WORDS.has(value) && (!STOPWORD_DOMAIN_EXEMPTION || !inDomain(value))) {
          drop(value, '功能词')
          for (let index = start; index < start + value.length; index += 1) blocked[index] = true
          if (value.length > 1) previousDropped = value
          continue
        }
        if (DROP_TAGS.has(tag) && !inDomain(value)) {
          drop(`${value}/${tag}`, '虚词词性')
          for (let index = start; index < start + value.length; index += 1) blocked[index] = true
          if (value.length > 1) previousDropped = value
          continue
        }
        if (value.length === 1) {
          if (FUNC_CHARS.has(value.charAt(0))) {
            drop(value, '虚字')
            blocked[start] = true
            continue
          }
          if (previous !== null && isKnownWord(previous + value)) {
            drop(value, '功能词残片')
            blocked[start] = true
            continue
          }
          drop(value, '单字')
          if (FUNC_CHARS.has(value.charAt(0))) blocked[start] = true
          continue
        }
        push(value, 1, 'word', undefined, tag === '')
        words.push(value)
        for (let index = start; index < start + value.length; index += 1) covered[index] = true
      }
    } else if (SEGMENTER !== null) {
      let offset = 0
      let previousDropped: string | null = null
      for (const piece of SEGMENTER.segment(run)) {
        const value = piece.segment
        const start = offset
        offset += value.length
        const previous = previousDropped
        previousDropped = null

        if (!piece.isWordLike) {
          drop(value, '非词片段')
          continue
        }
        if (STOP_WORDS.has(value) && (!STOPWORD_DOMAIN_EXEMPTION || !inDomain(value))) {
          drop(value, '中文停用词')
          for (let index = start; index < start + value.length; index += 1) blocked[index] = true
          if (value.length > 1) previousDropped = value
          continue
        }
        if ([...value].every((char) => FUNC_CHARS.has(char))) {
          drop(value, '全虚字词')
          for (let index = start; index < start + value.length; index += 1) blocked[index] = true
          if (value.length > 1) previousDropped = value
          continue
        }
        if (value.length === 1) {
          // 单字不进词表（「样」「拉」「条」只会带来噪声）；
          // 但只有虚字才阻断兜底 2-gram——否则「东|财」这类被切碎的复合词就再也拼不回来了。
          drop(value, '单字')
          if (FUNC_CHARS.has(value.charAt(0))) blocked[start] = true
          continue
        }
        push(value, 1, 'word')
        words.push(value)
        for (let index = start; index < start + value.length; index += 1) covered[index] = true
      }

      // 兜底：未被多字词覆盖的位置补 2-gram
      for (let index = 0; index + 1 < run.length; index += 1) {
        const gram = run.slice(index, index + 2)
        if (STOP_WORDS.has(gram)) continue
        if (blocked[index] === true || blocked[index + 1] === true) continue
        const left = gram.charAt(0)
        const right = gram.charAt(1)
        if (FUNC_CHARS.has(left) || FUNC_CHARS.has(right)) continue
        if (covered[index] === true && covered[index + 1] === true) continue
        push(gram, GRAM_WEIGHT, 'gram')
      }
    }
  }

  return { tokens, words, dropped }
}

function countTokens(tokens: readonly Token[]): Map<string, number> {
  // 同一个词可能来自多个通道，按通道分别计数后取最大，避免同一处出现被算成两次词频。
  const perChannel = new Map<string, Map<string, number>>()
  for (const token of tokens) {
    const counts = perChannel.get(token.text) ?? new Map<string, number>()
    counts.set(token.channel, (counts.get(token.channel) ?? 0) + 1)
    perChannel.set(token.text, counts)
  }
  const tf = new Map<string, number>()
  for (const [text, counts] of perChannel) tf.set(text, Math.max(...counts.values()))
  return tf
}

export interface AnalyzedText {
  terms: Term[]
  words: string[]
  dropped: Dropped[]
  posMode: boolean
}

/** 检索侧入口：返回真正参与打分的那一组词（合并去重后）。 */
export function analyzeQuery(text: string): AnalyzedText {
  // 长句才走词性过滤：短句用 Segmenter + 2-gram 更稳（评测里短句走词性反而掉点）
  const usePos = text.length >= 60
  const { tokens, words, dropped } = tokenize(text, usePos)
  const tf = countTokens(tokens)
  const merged = new Map<string, Term>()
  for (const token of tokens) {
    const previous = merged.get(token.text)
    if (previous === undefined || token.weight > previous.weight) {
      merged.set(token.text, {
        text: token.text,
        weight: token.weight,
        tf: tf.get(token.text) ?? 1,
        channel: token.channel,
      })
    }
  }
  return { terms: [...merged.values()], words, dropped, posMode: usePos }
}

export interface FieldTokens {
  tf: Map<string, number>
  length: number
}

/** 索引侧入口：把一个字段拆成词频表。 */
export function analyzeField(text: string): FieldTokens {
  // 索引侧统一用 Segmenter + 2-gram，保证与短句查询同构
  const { tokens } = tokenize(text, false)
  return { tf: countTokens(tokens), length: tokens.length }
}

/** 从记忆库条目里收集领域词，并写进 jieba 词典（让其按名词处理）。 */
export function primeDomain(words: Iterable<string>): void {
  const api = jiebaApi()
  for (const word of words) {
    if (word.length < 2 || !CJK_ONLY.test(word)) continue
    DOMAIN.add(word)
    if (api === null) continue
    try {
      api.removeWord(word)
      api.addWord(word, 1000, 'n')
    } catch {
      // 词典写入失败不影响检索
    }
  }
}

/** 分词器是否具备词性能力（用于诊断与文档）。 */
export function segmenterName(): string {
  return jiebaApi() === null ? 'Intl.Segmenter' : 'jieba(长句)/Segmenter(短句)'
}

export function normalizeText(text: string): string {
  return normalize(text)
}

/** 用当前分词器把一段文本切成词（用于收集领域词，不做过滤）。 */
export function segmentWords(text: string): string[] {
  const api = jiebaApi()
  if (api === null) {
    if (SEGMENTER === null) return []
    const out: string[] = []
    for (const piece of SEGMENTER.segment(text)) if (piece.isWordLike) out.push(piece.segment)
    return out
  }
  try {
    return api.split(text, { mode: 'Default', hmm: false })
  } catch {
    return []
  }
}
