/** 记忆插件的可配置项与默认值（宿主/客户端共享）。 */

export type MemoryToolMode = 'off' | 'read' | 'write' | 'full'

export const MEMORY_TOOL_MODES: readonly MemoryToolMode[] = ['off', 'read', 'write', 'full']

/** 每一轮自动注入的上下文层级。 */
export interface LemonMemoryLayers {
  /** 用户规则、约束和相关认知。 */
  user: boolean
  /** 紧急事件流。 */
  loops: boolean
  /** 知识和经验。 */
  knowledge: boolean
  /** 今天/昨天记录。 */
  records: boolean
}

/** 后续轮次检索用户消息的模式：本地拆词或模型抽词。 */
export type RetrievalMode = 'lexical' | 'model'

export const RETRIEVAL_MODES: readonly RetrievalMode[] = ['lexical', 'model']

/** 模型抽词（planner）的配置；mode 为 model 时才生效。 */
export interface LemonMemoryRetrievalSettings {
  /** lexical：本地分词拆短词；model：先让模型抽关键词，失败回退本地。 */
  mode: RetrievalMode
  /** 模型路由；空表示跟随当前会话。 */
  provider: string
  /** 模型 id；空表示跟随当前会话。 */
  model: string
  /** 推理档位；默认 off，关闭思考。 */
  reasoningEffort: string
  /** 抽词时参考最近多少条用户消息；0 表示只给当前消息。 */
  contextTurns: number
  /** 模型抽词的最长等待时间（秒），超时丢弃并回退本地拆词。 */
  timeoutSeconds: number
  /** 参考对话的总字符上限。 */
  maxContextChars: number
  /** 模型最多输出多少个关键词。 */
  maxKeywords: number
  /** 是否在对话里展示检索卡片；关闭后不写元数据、不显示 loading。仅在对话检索开启时生效。 */
  showCard: boolean
}

export interface LemonMemoryContextSettings {
  /** 总开关；关闭后不再注入任何记忆简报。设置页里由 brief/related 推导。 */
  enabled: boolean
  /** 会话第一轮注入完整简报。 */
  brief: boolean
  /** 后续轮次按当前问题注入相关条目；系统级辅助能力，默认关闭。 */
  related: boolean
  /** 各层开关。 */
  layers: LemonMemoryLayers
  /** 简报字符预算。 */
  budget: number
  /** 检索去重窗口：最近多少轮内已展示过的条目不再重复注入；0 表示关闭去重。 */
  dedupeWindow: number
  /** 是否在聊天界面注册「分词检索」tab；仅在对话检索开启时生效，不影响检索与注入策略。 */
  showTokenDebug: boolean
  /** 是否在对话尾部展示本轮记忆活动卡片；只控制界面显隐，不影响记忆工具使用。 */
  showMemoryActivity: boolean
  /** 后续轮次检索模式与模型抽词配置。 */
  retrieval: LemonMemoryRetrievalSettings
}

export interface LemonMemorySettings {
  /** workspace 根下的记忆目录名。 */
  memoryDir: string
  /** 注册给 Agent 的工具档位。 */
  toolsMode: MemoryToolMode
  context: LemonMemoryContextSettings
}

export const DEFAULT_MEMORY_TOOL_MODE: MemoryToolMode = 'full'

export const DEFAULT_RETRIEVAL_SETTINGS: LemonMemoryRetrievalSettings = {
  mode: 'lexical',
  provider: '',
  model: '',
  reasoningEffort: 'off',
  contextTurns: 3,
  timeoutSeconds: 15,
  maxContextChars: 2000,
  maxKeywords: 6,
  showCard: false,
}

/** 模型抽词的默认超时（秒）。 */
export const RETRIEVAL_TIMEOUT_SECONDS_DEFAULT = 15
export const RETRIEVAL_TIMEOUT_SECONDS_MIN = 1
export const RETRIEVAL_TIMEOUT_SECONDS_MAX = 120

export const DEFAULT_CONTEXT_SETTINGS: LemonMemoryContextSettings = {
  enabled: true,
  brief: true,
  related: false,
  layers: {
    user: true,
    loops: true,
    knowledge: true,
    records: true,
  },
  budget: 3000,
  dedupeWindow: 10,
  showTokenDebug: false,
  showMemoryActivity: true,
  retrieval: { ...DEFAULT_RETRIEVAL_SETTINGS },
}

/**
 * 对话检索是否真正生效：总开关和「启用对话检索」都打开才算开启。
 * 首轮简报不走这里，它只看 enabled/brief。
 */
export function isRetrievalEnabled(
  context: Pick<LemonMemoryContextSettings, 'enabled' | 'related'>,
): boolean {
  return context.enabled && context.related
}

/**
 * 对话检索关闭时，所有检索专属的展示/内部子开关一并关掉。
 * 返回配置快照，不修改传入对象；非布尔的检索参数保留，重新开启后仍可复用。
 */
export function applyRetrievalGate(
  context: LemonMemoryContextSettings,
): LemonMemoryContextSettings {
  if (isRetrievalEnabled(context)) return context
  return {
    ...context,
    showTokenDebug: false,
    retrieval: { ...context.retrieval, showCard: false },
  }
}

export const CONTEXT_BUDGET_MIN = 500
export const CONTEXT_BUDGET_MAX = 20000
export const CONTEXT_DEDUPE_WINDOW_MIN = 0
export const CONTEXT_DEDUPE_WINDOW_MAX = 50
export const RETRIEVAL_CONTEXT_TURNS_MIN = 0
export const RETRIEVAL_CONTEXT_TURNS_MAX = 10
export const RETRIEVAL_MAX_CONTEXT_CHARS_MIN = 500
export const RETRIEVAL_MAX_CONTEXT_CHARS_MAX = 8000
export const RETRIEVAL_MAX_KEYWORDS_MIN = 1
export const RETRIEVAL_MAX_KEYWORDS_MAX = 10

/** 保存后需要重载插件的两个字段。 */
export interface LemonMemoryStaticSettings {
  memoryDir: string
  toolsMode: MemoryToolMode
}

export interface LemonMemorySaveStaticResult {
  /** 配置已写入 profile，宿主正在重载插件。 */
  restarting: true
}
