/**
 * 读取宿主模型目录，供设置页抽词模型和 Worker 编辑器复用模型选择。
 *
 * 数据由 dsh-superlemon 宿主侧用 DSH 0.3 的 `llm` 服务构建，再通过
 * `lemonMemory` Remote 返回；不再依赖已被 DSH 0.3 移除的
 * `session/modelCatalog`，也不引入 session-controller 依赖。
 */

import type { DshModelCatalog } from '../../shared/model-catalog.ts'

export type {
  DshModelCatalog,
  DshModelCatalogFailure,
  DshModelCatalogModel,
  DshModelProviderGroup,
  DshModelReasoning,
  DshModelReasoningEffort,
  DshModelSelection,
} from '../../shared/model-catalog.ts'

/** 消费的模型目录读取器；拿不到时返回 null（界面回退到手输）。 */
export interface DshModelCatalogClient {
  load(): Promise<DshModelCatalog | null>
}

/**
 * 创建模型目录客户端。
 *
 * @param loadCatalog - 实际请求宿主目录的函数；失败时抛出。
 * @returns 带缓存的 load()：同一面板生命周期内成功后不再重复请求。
 */
export function createDshModelCatalogClient(
  loadCatalog: () => Promise<DshModelCatalog>,
): DshModelCatalogClient {
  let cached: DshModelCatalog | undefined
  return {
    load: async () => {
      if (cached !== undefined) return cached
      try {
        cached = await loadCatalog()
        return cached
      } catch {
        // 拿不到目录不阻塞编辑：界面回退到 provider/model 手输；
        // 失败不缓存，下次重试或重新打开面板会再请求一次。
        return null
      }
    },
  }
}
