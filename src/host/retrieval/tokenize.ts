/**
 * 检索分词器。
 *
 * 默认用 Node 内置的 Intl.Segmenter（词粒度）。实验里它比 jieba 全词略好，
 * 且零依赖；jieba 的领域词/词性能力留到后续需要时再作为可替换实现接入。
 *
 * 这里额外做两件事：
 * 1. 路径、带命名空间的标识、K12/E3/R-... 这类编号先整体抽成 token；
 * 2. 去掉中英文停用词和纯标点，避免短关键词查询被噪声稀释。
 *
 * 分词是纯函数，索引和查询共用同一个函数，保证两侧切法一致。
 */

const EN_STOP = new Set(
  'the a an and or of to in for on with from this that these those is are was were be been being has have had do does did not but if then than so as at by it its you your we our they their can could will would should may might must more most much many few some any all no nor only own same very just about above after again against below between both during each few further here how into once other over such too under until up what when where which while who whom why'
    .split(/\s+/)
    .filter(Boolean),
)

const CJK_STOP = new Set('的了是在和与等这那就也都把被让给对从到会能要有不很再还并或其之而则里上中下'.split(''))

const IDENTIFIER_RE = /[A-Za-z0-9_$][A-Za-z0-9_$]*(?:[.:/_-][A-Za-z0-9_$]+)+/g
const CODE_ID_RE = /\b[A-Z]{1,4}-?\d{1,4}\b/g

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })

/** 把路径/命名空间/编号这类“切碎就丢信息”的片段先抽出来。 */
function extractIdentifiers(text: string, out: string[]): string {
  let rest = text.replace(IDENTIFIER_RE, (match) => {
    out.push(match.toLowerCase())
    return ' '
  })
  rest = rest.replace(CODE_ID_RE, (match) => {
    out.push(match.toLowerCase())
    return ' '
  })
  return rest
}

export type Tokenizer = (text: string) => string[]

export function tokenizeText(text: string): string[] {
  if (typeof text !== 'string' || text.length === 0) return []
  const normalized = text.normalize('NFKC')
  const tokens: string[] = []
  const rest = extractIdentifiers(normalized, tokens)

  for (const part of segmenter.segment(rest)) {
    if (!part.isWordLike) continue
    const word = String(part.segment ?? '').trim()
    if (word.length === 0 || !/[\p{L}\p{N}]/u.test(word)) continue
    const lower = word.toLowerCase()
    if (EN_STOP.has(lower) || CJK_STOP.has(word)) continue
    tokens.push(lower)
  }
  return tokens
}

/**
 * 供测试和后续替换：允许调用方注入自己的 tokenizer。
 * 默认实现保持上面的行为。
 */
export const defaultTokenizer: Tokenizer = tokenizeText
