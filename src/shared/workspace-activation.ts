/**
 * 按工作区启用的共享契约：宿主、守护进程和面板使用同一组状态名。
 *
 * `unconfigured` 是第一次见到、尚未做选择的工作区；`disabled` 是用户明确
 * 关闭过的工作区。两者对所有功能都按未启用处理，面板文案不同。
 */
export type WorkspaceActivationState =
  | 'enabled'
  | 'disabled'
  | 'unconfigured'
  | 'missing'
  | 'error'

export interface WorkspaceActivation {
  /** 工作区真实路径；设置文件按这个键存储。 */
  path: string
  state: WorkspaceActivationState
  /** 只有 enabled 为 true；其余状态一律不启用任何功能。 */
  enabled: boolean
  /** 本次读取发现的异常，例如设置文件损坏或目录无法创建。 */
  diagnostic?: string
}

/** 设置页/选择器需要的最小远程结果。 */
export interface LemonWorkspaceActivationResult {
  workspaceId: string
  activation: WorkspaceActivation
  /** 开关没有改变时用来解释原因，例如目录不可写。 */
  message?: string
}
