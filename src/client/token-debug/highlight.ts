/** 在原句里标出最终进入检索的词，供「分词检索」视图高亮。 */

export interface TermRange {
  start: number
  end: number
}

/**
 * 找出 terms 在 text 中的所有不重叠区间。
 *
 * 匹配忽略大小写；同一位置优先选更长的词，避免 ident 和它的
 * ident-part 互相嵌套。返回区间按 start 正序。
 */
export function findTermRanges(text: string, terms: readonly string[]): TermRange[] {
  if (text === '' || terms.length === 0) return []
  const haystack = text.toLocaleLowerCase()
  const candidates: Array<TermRange & { length: number }> = []
  const seen = new Set<string>()

  for (const raw of terms) {
    const term = raw.trim()
    if (term === '' || seen.has(term)) continue
    seen.add(term)
    const needle = term.toLocaleLowerCase()
    if (needle.length === 0 || needle.length > haystack.length) continue
    let from = 0
    while (from <= haystack.length - needle.length) {
      const at = haystack.indexOf(needle, from)
      if (at < 0) break
      candidates.push({ start: at, end: at + term.length, length: term.length })
      from = at + Math.max(1, needle.length)
    }
  }

  candidates.sort((left, right) => left.start - right.start || right.length - left.length)
  const ranges: TermRange[] = []
  let lastEnd = -1
  for (const candidate of candidates) {
    if (candidate.start < lastEnd) continue
    ranges.push({ start: candidate.start, end: candidate.end })
    lastEnd = candidate.end
  }
  return ranges
}
