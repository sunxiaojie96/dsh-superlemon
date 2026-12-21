/** 对话检索的展示元数据（宿主写进用户消息 source，客户端据此绘制卡片）。 */

export type RetrievalKind = 'lexical' | 'model'

/** 检索概念：组内词是同义词/别名（任一命中即可），required 的概念必须全部命中。 */
export interface RetrievalConcept {
  terms: readonly string[]
  required: boolean
}

/** 一次模型抽词的运行状态；只用于客户端 loading，不落盘。 */
export interface LemonRetrievalRun {
  /** 单次运行标识；结束时按 id 精确更新，避免并发会话串记录。 */
  id: string
  sessionId: string
  turn?: number
  /** 这次检索对应的用户消息原文，只用于诊断展示。 */
  query?: string
  mode?: RetrievalKind
  startedAt: number
  /** 模型抽词的超时上限；客户端据此判断运行记录是否已经失效。 */
  timeoutMs?: number
  finishedAt?: number
  keywords?: string[]
  hits?: LemonRetrievalHit[]
  model?: string
  effort?: string
  fallback?: boolean
  durationMs?: number
  error?: string
  tokens?: LemonRetrievalTokens
}

/** 检索命中的一条记忆（模块 + 可选条目 ID + 标题）。 */
export interface LemonRetrievalHit {
  module: string
  id?: string
  title: string
}

/** 一次模型抽词请求消耗的 Token；字段与宿主 TokenUsage 对齐。 */
export interface LemonRetrievalTokens {
  inputTokens: number
  outputTokens: number
  totalTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number
}

/** 用户消息 source 里携带的摘要。 */
export interface LemonRetrievalMeta {
  mode: RetrievalKind
  model?: string
  effort?: string
  durationMs: number
  fallback: boolean
  keywords: readonly string[]
  hits: readonly LemonRetrievalHit[]
  tokens?: LemonRetrievalTokens
}

function readTokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function readRetrievalTokens(value: unknown): LemonRetrievalTokens | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  const inputTokens = readTokenCount(record.inputTokens)
  const outputTokens = readTokenCount(record.outputTokens)
  if (inputTokens === undefined || outputTokens === undefined) return undefined
  const totalTokens = readTokenCount(record.totalTokens)
  const cacheReadTokens = readTokenCount(record.cacheReadTokens)
  const cacheWriteTokens = readTokenCount(record.cacheWriteTokens)
  const reasoningTokens = readTokenCount(record.reasoningTokens)
  return {
    inputTokens,
    outputTokens,
    ...(totalTokens === undefined ? {} : { totalTokens }),
    ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
    ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
    ...(reasoningTokens === undefined ? {} : { reasoningTokens }),
  }
}

/** 读取用户消息 source 上的检索摘要；历史消息没有或格式不对时返回 null。 */
export function readRetrievalMeta(source: unknown): LemonRetrievalMeta | null {
  if (typeof source !== 'object' || source === null) return null
  const retrieval = (source as { retrieval?: unknown }).retrieval
  if (typeof retrieval !== 'object' || retrieval === null) return null
  const candidate = retrieval as {
    mode?: unknown
    model?: unknown
    effort?: unknown
    durationMs?: unknown
    fallback?: unknown
    keywords?: unknown
    hits?: unknown
    tokens?: unknown
  }
  if (candidate.mode !== 'model' && candidate.mode !== 'lexical') return null
  const keywords = Array.isArray(candidate.keywords)
    ? candidate.keywords.filter((keyword): keyword is string => typeof keyword === 'string')
    : []
  const hits = Array.isArray(candidate.hits)
    ? candidate.hits.flatMap((hit): LemonRetrievalHit[] => {
        if (typeof hit !== 'object' || hit === null) return []
        const value = hit as { module?: unknown; id?: unknown; title?: unknown }
        if (typeof value.module !== 'string' || typeof value.title !== 'string') return []
        return [{
          module: value.module,
          ...(typeof value.id === 'string' ? { id: value.id } : {}),
          title: value.title,
        }]
      })
    : []
  const tokens = readRetrievalTokens(candidate.tokens)
  return {
    mode: candidate.mode,
    ...(typeof candidate.model === 'string' ? { model: candidate.model } : {}),
    ...(typeof candidate.effort === 'string' ? { effort: candidate.effort } : {}),
    durationMs: typeof candidate.durationMs === 'number' ? candidate.durationMs : 0,
    fallback: candidate.fallback === true,
    keywords,
    hits,
    ...(tokens === undefined ? {} : { tokens }),
  }
}

const DEFAULT_RUN_TIMEOUT_MS = 20_000
const RUN_GRACE_MS = 2_000

/** 当前会话正在进行中的模型抽词运行；结束、过期或词法模式都不算。 */
export function findActiveModelRun(
  runs: readonly LemonRetrievalRun[],
  sessionId: string,
  now: number,
): LemonRetrievalRun | null {
  if (sessionId === '') return null
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const run = runs[index]
    if (
      run === undefined ||
      run.sessionId !== sessionId ||
      run.mode !== 'model' ||
      run.finishedAt !== undefined
    ) {
      continue
    }
    const timeoutMs =
      typeof run.timeoutMs === 'number' && run.timeoutMs > 0 ? run.timeoutMs : DEFAULT_RUN_TIMEOUT_MS
    if (now - run.startedAt > timeoutMs + RUN_GRACE_MS) continue
    return run
  }
  return null
}
