/** 当前工作区没有记忆文件、尚未启用或已停用时的空态：说明原因并给出下一步入口。 */

import { ChevronDown, FolderOpen } from 'lucide-react'
import type { WorkspaceActivationState } from '../../../shared/workspace-activation.ts'

interface WorkspaceEmptyStateProps {
  t: (key: string) => string
  /** 打开标题右侧的工作区弹窗，复用同一套选择逻辑。 */
  onSwitch: () => void
  activation?: WorkspaceActivationState | undefined
  diagnostic?: string | undefined
}

export function WorkspaceEmptyState({ t, onSwitch, activation, diagnostic }: WorkspaceEmptyStateProps) {
  const inactive = activation === 'disabled' || activation === 'unconfigured'
  const unavailable = activation === 'missing' || activation === 'error'
  const kind = inactive ? activation : unavailable ? 'unavailable' : 'empty'
  const title = inactive
    ? t(`panel.workspaceInactive.${activation}.title`)
    : unavailable
      ? t('panel.workspaceUnavailableTitle')
      : t('panel.emptyWorkspaceTitle')
  const hint = inactive
    ? t(`panel.workspaceInactive.${activation}.hint`)
    : unavailable
      ? diagnostic ?? t('panel.workspaceUnavailableHint')
      : t('panel.emptyWorkspaceHint')
  const action = inactive || unavailable ? t('panel.openWorkspaceMenu') : t('panel.emptyWorkspaceSwitch')
  return (
    <div className="dmp-workspace-empty" data-workspace-state={kind}>
      <span className="dmp-workspace-empty-icon">
        <FolderOpen size={18} strokeWidth={1.6} aria-hidden="true" />
      </span>
      <h2 className="dmp-workspace-empty-title">{title}</h2>
      <p className="dmp-workspace-empty-hint">{hint}</p>
      <button type="button" className="dmp-workspace-empty-action" onClick={onSwitch}>
        <span>{action}</span>
        <ChevronDown size={13} strokeWidth={1.9} aria-hidden="true" />
      </button>
    </div>
  )
}
