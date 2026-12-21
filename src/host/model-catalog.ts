/**
 * 用宿主 `llm` 服务构建模型目录。
 *
 * DSH 0.3 移除了 `session/modelCatalog`，所以 dsh-superlemon 自己从
 * `llm.listProviders()` / `llm.listModels()` / `resolveModelInfo()` 组装
 * 与 composer 同源的最小模型目录，再经由 `lemonMemory` Remote 给客户端。
 */

import type { Context } from '@deepseek-ai/cordis'
import type {
  DshModelCatalog,
  DshModelCatalogFailure,
  DshModelCatalogModel,
  DshModelProviderGroup,
  DshModelReasoning,
  DshModelSelection,
} from '../shared/model-catalog.ts'

interface LlmProvider {
  id: string
  name?: string
}

interface LlmModel {
  id: string
  name?: string
  description?: string
}

interface LlmReasoningEffort {
  id: string
  name?: string
  description?: string
}

interface LlmReasoningInfo {
  efforts?: readonly LlmReasoningEffort[]
  defaultEffort?: string
}

interface LlmResolvedModelInfo {
  reasoning?: LlmReasoningInfo
}

export interface ModelCatalogLlm {
  listProviders(): readonly LlmProvider[]
  listModels(provider: string): Promise<readonly LlmModel[]>
  resolveModelInfo?(provider: string, model: string): Promise<LlmResolvedModelInfo>
}

interface DefaultModelService {
  currentSelection?: () => {
    provider?: string
    model?: string
    reasoningEffort?: string
  } | undefined
}

function toReasoning(reasoning: LlmReasoningInfo | undefined): DshModelReasoning | undefined {
  const efforts = (reasoning?.efforts ?? []).map((effort) => ({
    id: effort.id,
    name: effort.name ?? effort.id,
    ...(effort.description === undefined ? {} : { description: effort.description }),
  }))
  if (efforts.length === 0) return undefined
  return {
    efforts,
    ...(reasoning?.defaultEffort === undefined ? {} : { defaultEffort: reasoning.defaultEffort }),
  }
}

export async function buildModelCatalog(
  llm: ModelCatalogLlm | undefined,
  defaultSelection: DshModelSelection,
): Promise<DshModelCatalog> {
  if (llm === undefined) throw new Error('llm 服务不可用')

  const providers = llm.listProviders()
  const results = await Promise.all(providers.map(async (provider) => {
    const providerId = provider.id
    const providerName = provider.name ?? provider.id
    try {
      const models = await llm.listModels(providerId)
      const catalogModels = await Promise.all(models.map(async (model): Promise<DshModelCatalogModel> => {
        let reasoning: DshModelReasoning | undefined
        if (llm.resolveModelInfo !== undefined) {
          try {
            const info = await llm.resolveModelInfo(providerId, model.id)
            reasoning = toReasoning(info.reasoning)
          } catch {
            // 推理档位只是辅助信息；解析失败时仍保留模型本身。
          }
        }
        return {
          id: model.id,
          name: model.name ?? model.id,
          ...(model.description === undefined ? {} : { description: model.description }),
          ...(reasoning === undefined ? {} : { reasoning }),
        }
      }))
      const group: DshModelProviderGroup | undefined = catalogModels.length === 0
        ? undefined
        : { id: providerId, name: providerName, models: catalogModels }
      return { group, failure: undefined }
    } catch (error) {
      const failure: DshModelCatalogFailure = {
        id: providerId,
        name: providerName,
        message: error instanceof Error ? error.message : String(error),
      }
      return { group: undefined, failure }
    }
  }))

  const groups: DshModelProviderGroup[] = []
  const failures: DshModelCatalogFailure[] = []
  for (const result of results) {
    if (result.group !== undefined) groups.push(result.group)
    if (result.failure !== undefined) failures.push(result.failure)
  }

  return {
    default: {
      provider: defaultSelection.provider ?? '',
      model: defaultSelection.model ?? '',
      ...(defaultSelection.reasoningEffort === undefined
        ? {}
        : { reasoningEffort: defaultSelection.reasoningEffort }),
    },
    routableProviders: providers.map((provider) => provider.id),
    groups,
    failures,
  }
}

function readService<T>(ctx: Context, name: string): T | undefined {
  try {
    return (ctx as unknown as { get(name: string): unknown }).get(name) as T | undefined
  } catch {
    return undefined
  }
}

/** 从运行中的宿主 ctx 读取模型目录。 */
export async function readModelCatalog(ctx: Context): Promise<DshModelCatalog> {
  const llm = readService<ModelCatalogLlm>(ctx, 'llm')
  const defaults = readService<DefaultModelService>(ctx, 'agentDefaultModel')
  let selection: DshModelSelection = { provider: '', model: '' }
  try {
    const current = defaults?.currentSelection?.()
    if (current !== undefined) {
      selection = {
        provider: current.provider ?? '',
        model: current.model ?? '',
        ...(current.reasoningEffort === undefined
          ? {}
          : { reasoningEffort: current.reasoningEffort }),
      }
    }
  } catch {
    // 没有默认模型服务时返回空选择。
  }
  return buildModelCatalog(llm, selection)
}
