/** 插件 Config 的形状与读取工具。 */

import type { Volatile } from '@deepseek-ai/cordis'

import {
  applyRetrievalGate,
  CONTEXT_BUDGET_MAX,
  CONTEXT_BUDGET_MIN,
  CONTEXT_DEDUPE_WINDOW_MAX,
  CONTEXT_DEDUPE_WINDOW_MIN,
  DEFAULT_CONTEXT_SETTINGS,
  DEFAULT_RETRIEVAL_SETTINGS,
  RETRIEVAL_CONTEXT_TURNS_MAX,
  RETRIEVAL_CONTEXT_TURNS_MIN,
  RETRIEVAL_MAX_CONTEXT_CHARS_MAX,
  RETRIEVAL_MAX_CONTEXT_CHARS_MIN,
  RETRIEVAL_MAX_KEYWORDS_MAX,
  RETRIEVAL_MAX_KEYWORDS_MIN,
  RETRIEVAL_TIMEOUT_SECONDS_MAX,
  RETRIEVAL_TIMEOUT_SECONDS_MIN,
  type LemonMemoryContextSettings,
  type LemonMemoryLayers,
  type LemonMemoryRetrievalSettings,
  type RetrievalMode,
} from '../shared/settings.ts'

/** 上下文配置在 schema 里是 volatile 字段，运行时读取要经过 get()。 */
export interface ContextConfig {
  enabled: Volatile<boolean>
  brief: Volatile<boolean>
  related: Volatile<boolean>
  layers: {
    user: Volatile<boolean>
    loops: Volatile<boolean>
    knowledge: Volatile<boolean>
    records: Volatile<boolean>
  }
  budget: Volatile<number>
  dedupeWindow: Volatile<number>
  showTokenDebug: Volatile<boolean>
  showMemoryActivity: Volatile<boolean>
  retrieval: {
    mode: Volatile<RetrievalMode>
    provider: Volatile<string>
    model: Volatile<string>
    reasoningEffort: Volatile<string>
    contextTurns: Volatile<number>
    timeoutSeconds: Volatile<number>
    maxContextChars: Volatile<number>
    maxKeywords: Volatile<number>
    showCard: Volatile<boolean>
  }
}

function read<T>(value: Volatile<T> | T): T {
  const candidate = value as { get?: () => T }
  return typeof candidate.get === 'function' ? candidate.get() : (value as T)
}

function clampBudget(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_CONTEXT_SETTINGS.budget
  return Math.min(CONTEXT_BUDGET_MAX, Math.max(CONTEXT_BUDGET_MIN, Math.round(value)))
}

function clampDedupeWindow(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_CONTEXT_SETTINGS.dedupeWindow
  return Math.min(CONTEXT_DEDUPE_WINDOW_MAX, Math.max(CONTEXT_DEDUPE_WINDOW_MIN, Math.round(value)))
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}

function normalizeRetrieval(
  input: Partial<LemonMemoryRetrievalSettings> | undefined,
): LemonMemoryRetrievalSettings {
  const defaults = DEFAULT_RETRIEVAL_SETTINGS
  const mode: RetrievalMode = input?.mode === 'model' ? 'model' : 'lexical'
  return {
    mode,
    showCard: typeof input?.showCard === 'boolean' ? input.showCard : defaults.showCard,
    provider: typeof input?.provider === 'string' ? input.provider.trim() : defaults.provider,
    model: typeof input?.model === 'string' ? input.model.trim() : defaults.model,
    reasoningEffort:
      typeof input?.reasoningEffort === 'string' && input.reasoningEffort.trim() !== ''
        ? input.reasoningEffort.trim()
        : defaults.reasoningEffort,
    contextTurns: clampInt(
      input?.contextTurns,
      defaults.contextTurns,
      RETRIEVAL_CONTEXT_TURNS_MIN,
      RETRIEVAL_CONTEXT_TURNS_MAX,
    ),
    timeoutSeconds: clampInt(
      input?.timeoutSeconds,
      defaults.timeoutSeconds,
      RETRIEVAL_TIMEOUT_SECONDS_MIN,
      RETRIEVAL_TIMEOUT_SECONDS_MAX,
    ),
    maxContextChars: clampInt(
      input?.maxContextChars,
      defaults.maxContextChars,
      RETRIEVAL_MAX_CONTEXT_CHARS_MIN,
      RETRIEVAL_MAX_CONTEXT_CHARS_MAX,
    ),
    maxKeywords: clampInt(
      input?.maxKeywords,
      defaults.maxKeywords,
      RETRIEVAL_MAX_KEYWORDS_MIN,
      RETRIEVAL_MAX_KEYWORDS_MAX,
    ),
  }
}

function readRetrieval(
  config: ContextConfig['retrieval'] | undefined,
): LemonMemoryRetrievalSettings {
  if (config === undefined) return { ...DEFAULT_RETRIEVAL_SETTINGS }
  return normalizeRetrieval({
    mode: read(config.mode),
    provider: read(config.provider),
    model: read(config.model),
    reasoningEffort: read(config.reasoningEffort),
    contextTurns: read(config.contextTurns),
    timeoutSeconds: read(config.timeoutSeconds),
    maxContextChars: read(config.maxContextChars),
    maxKeywords: read(config.maxKeywords),
    showCard: read(config.showCard),
  })
}

function normalizeLayers(input: Partial<LemonMemoryLayers> | undefined): LemonMemoryLayers {
  return {
    user: input?.user ?? DEFAULT_CONTEXT_SETTINGS.layers.user,
    loops: input?.loops ?? DEFAULT_CONTEXT_SETTINGS.layers.loops,
    knowledge: input?.knowledge ?? DEFAULT_CONTEXT_SETTINGS.layers.knowledge,
    records: input?.records ?? DEFAULT_CONTEXT_SETTINGS.layers.records,
  }
}

/** 从 volatile Config 取一份普通快照；每次注入/读取时调用，保证生命周期内生效。 */
export function readContextSettings(config: ContextConfig): LemonMemoryContextSettings {
  return applyRetrievalGate({
    enabled: read(config.enabled),
    brief: read(config.brief),
    related: read(config.related),
    layers: {
      user: read(config.layers.user),
      loops: read(config.layers.loops),
      knowledge: read(config.layers.knowledge),
      records: read(config.layers.records),
    },
    budget: clampBudget(read(config.budget)),
    dedupeWindow: clampDedupeWindow(read(config.dedupeWindow)),
    showTokenDebug: read(config.showTokenDebug),
    showMemoryActivity: read(config.showMemoryActivity ?? DEFAULT_CONTEXT_SETTINGS.showMemoryActivity),
    retrieval: readRetrieval(config.retrieval),
  })
}

/** 校验并收紧客户端传来的上下文设置。 */
export function normalizeContextSettings(
  input: LemonMemoryContextSettings,
): LemonMemoryContextSettings {
  return applyRetrievalGate({
    enabled: input.enabled,
    brief: input.brief,
    related: input.related,
    layers: normalizeLayers(input.layers),
    budget: clampBudget(input.budget),
    dedupeWindow: clampDedupeWindow(input.dedupeWindow),
    showTokenDebug: input.showTokenDebug ?? DEFAULT_CONTEXT_SETTINGS.showTokenDebug,
    showMemoryActivity: input.showMemoryActivity ?? DEFAULT_CONTEXT_SETTINGS.showMemoryActivity,
    retrieval: normalizeRetrieval(input.retrieval),
  })
}
