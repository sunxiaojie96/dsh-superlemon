/** 各模块共用的「刷新」按钮：点击重新加载数据，busy 时图标旋转并禁用。 */

import { RotateCw } from 'lucide-react'

interface RefreshButtonProps {
  label: string
  busy?: boolean
  onClick: () => void
}

export function RefreshButton({ label, busy = false, onClick }: RefreshButtonProps) {
  return (
    <button
      type="button"
      className={busy ? 'dmp-mem-refresh is-busy' : 'dmp-mem-refresh'}
      onClick={onClick}
      disabled={busy}
      aria-label={label}
      title={label}
    >
      <RotateCw size={12} strokeWidth={1.8} aria-hidden="true" />
      <span>{label}</span>
    </button>
  )
}
