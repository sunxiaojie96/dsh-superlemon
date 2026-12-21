/**
 * Worker 面板的视图模型。
 *
 * 形状刻意贴近宿主返回的 WorkerRow：逻辑接入后，把宿主数据映射成
 * WorkerView 即可；目前数据来自 `data/demo.ts` 的本地示例。
 */

import type { WorkerLatestAction, WorkerRow, WorkerRunRecord } from '../../../../shared/worker.ts'

export type WorkerFilter = 'all' | 'running' | 'enabled' | 'disabled' | 'problems'

/** 一个精确的模型选择：provider + model；面板里用 `provider/model` 展示。 */
export interface WorkerModelRef {
  provider: string
  model: string
}

/** 编辑弹窗里的完整草稿；逻辑接入后写回 worker.yml。 */
export interface WorkerConfigDraft {
  /** 推荐头像 id；空字符串或未知 id 时显示上传的图片或图标。 */
  avatar: string
  description: string
  enabled: boolean
  timeoutMinutes: number
  maxRunsPerDay: number
  /** 会话复用配置；不传上限用 null。 */
  conversation: {
    reuse: boolean
    maxAgeHours: number | null
    maxRuns: number | null
    onFailure: 'reuse' | 'fresh'
  }
  space: WorkerRow['space']
  sessionWorkspace: WorkerRow['sessionWorkspace']
  /** auto 模式的工作区标题；空字符串用默认名。 */
  sessionWorkspaceName: string
  memory: WorkerRow['memory']
  permission: WorkerRow['permission']
  /** 继承默认模型时为 null。 */
  model: WorkerModelRef | null
  /** 空字符串表示使用默认预设。 */
  agentPreset: string
}

/** 面板里的一个 Worker：宿主行 + 面板要用的运行信息。 */
export interface WorkerView extends WorkerRow {
  /** 展示用头像；文件头像的 data URL，或内置头像的 data URL；null 显示 Bot。 */
  avatarSrc: string | null
  /** 正在运行时这次运行的开始时间；否则为 null。 */
  startedAt: string | null
  /** 运行中最新动作；没在运行或还没有动作时为 null。 */
  latestAction: WorkerLatestAction | null
  /** 最近的运行记录，最新的在前。 */
  runs: readonly WorkerRunRecord[]
}
