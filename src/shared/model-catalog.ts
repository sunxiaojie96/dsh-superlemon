/** 宿主模型目录：设置页抽词模型与 Worker 模型选择共用的最小类型。 */

/** 模型选择；Worker 只存 provider/model，reasoningEffort 暂时忽略。 */
export interface DshModelSelection {
  provider: string
  model: string
  reasoningEffort?: string
}

/** 一个可选模型的推理档位；Worker 暂不支持，保留形状以便以后透传。 */
export interface DshModelReasoningEffort {
  id: string
  name: string
  description?: string
}

/** 一个模型的推理元数据。 */
export interface DshModelReasoning {
  efforts: readonly DshModelReasoningEffort[]
  defaultEffort?: string
}

/** provider 分组里的一个模型。 */
export interface DshModelCatalogModel {
  id: string
  name: string
  description?: string
  reasoning?: DshModelReasoning
}

/** 一个 provider 及其可用模型。 */
export interface DshModelProviderGroup {
  id: string
  name: string
  models: readonly DshModelCatalogModel[]
}

/** 某个 provider 的目录加载失败。 */
export interface DshModelCatalogFailure {
  id: string
  name: string
  message: string
}

/** 模型目录返回值。 */
export interface DshModelCatalog {
  default: DshModelSelection
  routableProviders: readonly string[]
  groups: readonly DshModelProviderGroup[]
  failures: readonly DshModelCatalogFailure[]
}
