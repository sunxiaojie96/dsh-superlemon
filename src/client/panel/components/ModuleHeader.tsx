/** 模块头：工作区选择 + 标题 + 说明 + 设置入口。 */

import { Settings } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

import { BlockMosaic } from './BlockMosaic.tsx'

interface ModuleHeaderProps {
  icon: LucideIcon
  title: string
  subtitle: string
  t: (key: string) => string
  onSettings: () => void
  /** 记忆面板的工作区选择器；设置页不传。 */
  workspacePicker?: ReactNode
}

export function ModuleHeader({
  icon: Icon,
  title,
  subtitle,
  t,
  onSettings,
  workspacePicker,
}: ModuleHeaderProps) {
  return (
    <header className="dmp-module-head">
      <BlockMosaic seed={title} tone="brand" variant="header" blur />
      <span className="dmp-module-head-icon">
        <Icon size={16} strokeWidth={1.7} aria-hidden="true" />
      </span>
      <div className="dmp-module-head-text">
        <div className="dmp-module-head-title-row">
          <h1 className="dmp-module-head-title">{title}</h1>
          {workspacePicker}
        </div>
        <p className="dmp-module-head-sub">{subtitle}</p>
      </div>
      <div className="dmp-module-menu">
        <button
          type="button"
          className="dmp-module-action"
          aria-label={t('module.settings')}
          title={t('module.settings')}
          onClick={onSettings}
        >
          <Settings size={14} strokeWidth={1.8} aria-hidden="true" />
        </button>
      </div>
    </header>
  )
}
