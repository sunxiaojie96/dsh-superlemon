/** 宿主能力的最小契约：工具注册、系统提示词段落和 agent session。 */

import type { LemonRetrievalMeta } from '../../shared/retrieval.ts'
import type { WorkspaceRegistryLike } from '../workspace-directory.ts'

export interface DshContentBlock {
  type: 'text'
  text: string
}

export interface DshAgent {
  session: {
    header: {
      /** 会话 id；宿主实际会提供，静态类型里补成可选以兼容测试。 */
      id?: string
      cwd?: string
    }
    /** 会话日志快照；上下文注入用它做去重。 */
    snapshotEvents?(): readonly DshSessionEvent[]
    surface?: {
      nodes?: ReadonlySet<number> | readonly number[]
    }
  }
}

export interface DshContextSection {
  name: string
  text: string
}

export interface DshSessionEvent {
  seq: number
  type: string
  time?: number
  data?: {
    source?: {
      kind?: string
      form?: string
      sections?: readonly DshContextSection[]
    }
    content?: readonly DshContentBlock[]
  }
}

export interface DshUserMessage {
  id?: string
  role?: string
  content?: readonly DshContentBlock[]
  source?: {
    kind?: string
    form?: string
    sections?: readonly DshContextSection[]
    retrieval?: LemonRetrievalMeta
  }
}

export interface DshModelSelection {
  provider: string
  model: string
  reasoningEffort?: string
}

export interface DshPreStepPayload {
  agent: DshAgent
  messages: readonly DshUserMessage[]
  turn: number
  step: number
  signal: AbortSignal
  /** 当前会话的模型选择；宿主 0.2.2 起提供，用于“跟随当前会话”。 */
  modelSelection?: DshModelSelection
}

/** 模型抽词只需要流式的文本增量。 */
export interface DshLlmTokenUsage {
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number
}

export interface DshLlmChunk {
  type: string
  text?: string
  usage?: DshLlmTokenUsage
}

export interface DshLlmRequest {
  provider: string
  model: string
  messages: readonly { role: 'user' | 'assistant' | 'system'; content: readonly DshContentBlock[] }[]
  system?: string
  reasoningEffort?: string
  maxTokens?: number
  temperature?: number
  signal?: AbortSignal
}

export interface DshLlmReasoningInfo {
  efforts?: readonly { id: string }[]
  defaultEffort?: string
}

export interface DshLlmModelInfo {
  reasoning?: DshLlmReasoningInfo
}

export interface DshLlmService {
  stream(options: DshLlmRequest): AsyncIterable<DshLlmChunk>
  /** 宿主较新版本提供；用于判断当前路由支持哪些思考档位。 */
  resolveModelInfo?(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<DshLlmModelInfo>
}

export type DshPreStepDecision =
  | { kind: 'reject' }
  | {
      kind: 'enter'
      messages: readonly DshUserMessage[]
      startsRequestSeries?: true
    }

export interface DshToolRunContext {
  agent?: DshAgent
  signal: AbortSignal
  /** 插件配置的记忆目录名；缺省时用默认值。 */
  memoryDir?: string
  /** 由插件工具包装器注入的只读归属解析入口。 */
  workspaceRegistry?: WorkspaceRegistryLike | undefined
}

export interface DshToolDefinition {
  name: string
  description: string
  /** 原始 JSON Schema；宿主会按它校验模型参数。 */
  parameters: Record<string, unknown>
  output: {
    schema: Record<string, unknown>
    render(args: unknown, value: unknown): DshContentBlock[]
  }
  execute(args: unknown, exec: DshToolRunContext): Promise<unknown>
  /** 只读且不修改共享状态时可以并行。 */
  isConcurrencySafe?(args: unknown): boolean
}

export interface DshAssembleContext {
  /** 0.2.2 起组装上下文会带 agent；旧版本可能没有。 */
  agent?: DshAgent
}

export interface DshPromptSection {
  name: string
  order: number
  text: string | ((context: DshAssembleContext) => string)
}

/** 通过 ctx.inject 拿到的宿主服务。 */
export interface DshAgentServices {
  tools?: {
    register(tool: DshToolDefinition): () => void
  }
  systemPrompt?: {
    section(section: DshPromptSection): () => void
  }
}
