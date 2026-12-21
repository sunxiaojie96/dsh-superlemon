/** 当前工作区没有记忆文件时的空态：说明原因并给出切换入口。 */

import { ChevronDown, FolderOpen } from 'lucide-react'

interface WorkspaceEmptyStateProps {
  t: (key: string) => string
  /** 打开标题右侧的工作区弹窗，复用同一套选择逻辑。 */
  onSwitch: () => void
}

export function WorkspaceEmptyState({ t, onSwitch }: WorkspaceEmptyStateProps) {
  return (
    <div className="dmp-workspace-empty">
      <span className="dmp-workspace-empty-icon">
        <FolderOpen size={18} strokeWidth={1.6} aria-hidden="true" />
      </span>
      <h2 className="dmp-workspace-empty-title">{t('panel.emptyWorkspaceTitle')}</h2>
      <p className="dmp-workspace-empty-hint">{t('panel.emptyWorkspaceHint')}</p>
      <button type="button" className="dmp-workspace-empty-action" onClick={onSwitch}>
        <span>{t('panel.emptyWorkspaceSwitch')}</span>
        <ChevronDown size={13} strokeWidth={1.9} aria-hidden="true" />
      </button>
    </div>
  )
}
