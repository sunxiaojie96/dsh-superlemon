/** 运行中最新动作的一行展示：卡片和检查器共用。 */

import {
  Brain,
  CheckCircle2,
  CircleAlert,
  Loader2,
  MessageSquare,
  Terminal,
} from 'lucide-react'

import type { WorkerLatestAction } from '../../../../shared/worker.ts'
import { fill, type Translate } from '../model/format.ts'

interface WorkerActionLineProps {
  t: Translate
  action: WorkerLatestAction
  className?: string
}

export function WorkerActionLine({ t, action, className }: WorkerActionLineProps) {
  let icon = <Brain size={12} strokeWidth={1.9} aria-hidden="true" />
  let label = t('wk.actionThinking')
  let tone = ' is-muted'
  switch (action.phase) {
    case 'reply':
      icon = <MessageSquare size={12} strokeWidth={1.9} aria-hidden="true" />
      label = t('wk.actionReply')
      tone = ''
      break
    case 'ending':
      icon = <Loader2 size={12} strokeWidth={1.9} className="dmp-wk-spin" aria-hidden="true" />
      label = t('wk.actionEnding')
      break
    case 'tool': {
      const tool = action.tool ?? t('wk.actionTool')
      if (action.ok === undefined) {
        icon = <Loader2 size={12} strokeWidth={1.9} className="dmp-wk-spin" aria-hidden="true" />
        label = fill(t('wk.actionToolRunning'), { tool })
        tone = ''
      } else if (action.ok) {
        icon = <CheckCircle2 size={12} strokeWidth={1.9} aria-hidden="true" />
        label = fill(t('wk.actionToolDone'), { tool })
        tone = ''
      } else {
        icon = <CircleAlert size={12} strokeWidth={1.9} aria-hidden="true" />
        label = fill(t('wk.actionToolFailed'), { tool })
        tone = ' is-failed'
      }
      break
    }
    case 'thinking':
      icon = <Brain size={12} strokeWidth={1.9} aria-hidden="true" />
      label = t('wk.actionThinking')
      break
  }
  if (action.phase === 'tool' && action.tool === undefined) {
    // 没拿到工具名时仍保留工具图标，避免看起来像回复。
    icon = <Terminal size={12} strokeWidth={1.9} aria-hidden="true" />
  }
  const classes = `dmp-wk-action is-${action.phase}${tone}${className === undefined ? '' : ` ${className}`}`
  return (
    <div className={classes} title={action.text === '' ? undefined : action.text}>
      <span className="dmp-wk-action-icon" aria-hidden="true">{icon}</span>
      <span className="dmp-wk-action-label">{label}</span>
      {action.text === '' || action.phase === 'ending' ? null : (
        <span className="dmp-wk-action-text">{action.text}</span>
      )}
    </div>
  )
}
