/** 指标卡片：每个 tab 顶部的数据面板。左边图标和说明，右边大数字。 */

import type { LucideIcon } from 'lucide-react'

export interface StatItem {
  label: string
  /** 副标题：说明这个数字数的是什么；不传就不显示。 */
  hint?: string
  value: string
  icon: LucideIcon
}

export function StatsPanel({ items }: { items: readonly StatItem[] }) {
  return (
    <div className="dmp-stats">
      {items.map((item) => {
        const Icon = item.icon
        return (
          <div className="dmp-stat" key={item.label}>
            <span className="dmp-stat-icon">
              <Icon size={16} strokeWidth={1.8} aria-hidden="true" />
            </span>
            <span className="dmp-stat-text">
              <span className="dmp-stat-label">{item.label}</span>
              {item.hint ? <span className="dmp-stat-hint">{item.hint}</span> : null}
            </span>
            <span className="dmp-stat-value">{item.value}</span>
          </div>
        )
      })}
    </div>
  )
}
