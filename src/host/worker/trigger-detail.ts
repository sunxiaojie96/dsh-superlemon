/**
 * 把触发这次运行的上游和条件固化到运行记录。
 *
 * 运行记录里的 trigger 只说明“由上游触发”，不说明是哪个上游、等什么结果；
 * 面板要显示完整条件，就必须在运行开始时把这些信息写进记录。
 */

import type { RunTrigger } from '../../shared/trigger.ts'
import type { WorkerDefinition, WorkerWakeNotice } from './workers.ts'

export interface WorkerTriggerDetail {
  triggerAfter?: string
  triggerOn?: string
}

export function triggerDetailOf(
  worker: WorkerDefinition,
  trigger: RunTrigger,
  wakeNotice?: WorkerWakeNotice,
): WorkerTriggerDetail {
  if (trigger === 'job-done' && worker.trigger.kind === 'job-done') {
    const job = wakeNotice?.job
    return {
      triggerAfter: job?.name ?? worker.trigger.rawAfter,
      // 实际触发时记录真实信号/结果；没有 wakeNotice（例如测试直接调用）时退回配置条件。
      triggerOn: job === undefined ? worker.trigger.on.join(',') : (job.signal ?? job.outcome),
    }
  }
  if (trigger === 'worker-done' && worker.trigger.kind === 'worker-done') {
    return {
      triggerAfter: worker.trigger.rawAfter,
      triggerOn: worker.trigger.on,
    }
  }
  return {}
}
