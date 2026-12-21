/**
 * 用户消息 → 检索词：把整句拆成少量可以交给 OR 召回的短词。
 *
 * 只给「自动相关检索」用；工具调用仍然要求模型直接给短词，不经过这里。
 * 优先用 jieba 的词性切分保留实词，jieba 不可用时退回 Segmenter 的词。
 */

import { analyzeQuery, isKnownWord, isPublicStopword, jiebaAvailable, tokenize } from './analyze.ts'
import type { Dropped, TermChannel, Token } from './analyze.ts'

export interface SplitResult {
  terms: string[]
  /** 与 terms 一一对应的权重/来源；词法检索用它识别路径、标识符这类结构强信号。 */
  details: SplitTerm[]
  dropped: Dropped[]
}

export interface SplitTerm {
  text: string
  weight: number
  channel: TermChannel
}

/** 最多交给检索的词数；再多 OR 会明显变宽。 */
const MAX_TERMS = 6

const CHANNEL_ORDER: Record<TermChannel, number> = {
  ident: 3,
  'ident-part': 2,
  latin: 2,
  word: 1,
  gram: 0,
}

function rank(tokens: readonly Token[], useDictionary: boolean): SplitTerm[] {
  const seen = new Set<string>()
  const picked: SplitTerm[] = []
  for (const token of tokens) {
    if (token.channel === 'gram') continue
    if (token.oov === true) continue
    // 拆查询词不享受领域词豁免：语料里出现过的「不会」这类停用词不算检索词。
    if (isPublicStopword(token.text)) continue
    if (token.text.length < 2) continue
    // jieba 的 HMM 偶尔把两个单字拼成词典里没有的词（如「我开」），当查询词只会添噪声。
    if (useDictionary && token.channel === 'word' && token.text.length === 2 && !isKnownWord(token.text)) continue
    if (seen.has(token.text)) continue
    seen.add(token.text)
    picked.push({ text: token.text, weight: token.weight, channel: token.channel })
  }
  picked.sort((left, right) => {
    if (right.weight !== left.weight) return right.weight - left.weight
    if (CHANNEL_ORDER[right.channel] !== CHANNEL_ORDER[left.channel]) {
      return CHANNEL_ORDER[right.channel] - CHANNEL_ORDER[left.channel]
    }
    return right.text.length - left.text.length
  })
  return picked.slice(0, MAX_TERMS)
}

/**
 * 拆出用于自动检索的短词。
 *
 * jieba 可用时走词性过滤（保留名词、动词、形容词、专名等实词），
 * 不可用时退回 Segmenter 的词并丢掉 2-gram。
 */
export function splitQuery(text: string): SplitResult {
  const query = text.trim()
  if (query === '') return { terms: [], details: [], dropped: [] }

  const result = tokenize(query, true)
  const picked = rank(result.tokens, jiebaAvailable())
  if (picked.length > 0) {
    return { terms: picked.map((item) => item.text), details: picked, dropped: result.dropped }
  }

  // 极端情况（整句都是被丢掉的虚词/单字）再从检索分析结果里捞词。
  const fallback: SplitTerm[] = []
  const seen = new Set<string>()
  for (const term of analyzeQuery(query).terms) {
    if (term.channel === 'gram' || term.text.length < 2 || seen.has(term.text)) continue
    seen.add(term.text)
    fallback.push({ text: term.text, weight: term.weight, channel: term.channel ?? 'word' })
    if (fallback.length >= MAX_TERMS) break
  }
  return { terms: fallback.map((item) => item.text), details: fallback, dropped: result.dropped }
}
