/**
 * 触发 driver 注册表与状态原语。
 *
 * 这里不解析任何 YAML：各宿主把配置解析成 Trigger 后，统一从这里取 driver。
 * cron / file-change / worker-done / job-done / self-wake 的判别只在这个文件里出现一次。
 */

import { cronDriver } from './cron.ts'
import { fileChangeDriver } from './file-change.ts'
import { jobDoneDriver } from './job-done.ts'
import { selfWakeDriver } from './self-wake.ts'
import { workerDoneDriver } from './worker-done.ts'
import type { TriggerDriver, TriggerState, Trigger } from './types.ts'

export function triggerDriver(trigger: Trigger): TriggerDriver {
  if (trigger.kind === 'cron') return cronDriver
  if (trigger.kind === 'file-change') return fileChangeDriver
  if (trigger.kind === 'self-wake') return selfWakeDriver
  if (trigger.kind === 'job-done') return jobDoneDriver
  return workerDoneDriver
}

/** 配置指纹：trigger 类型 + 它自己的关键字段。 */
export function triggerSignature(trigger: Trigger): string {
  return triggerDriver(trigger).signature(trigger)
}

export function triggerDescription(trigger: Trigger): string {
  return triggerDriver(trigger).describe(trigger)
}

export function emptyTriggerState(signature: string): TriggerState {
  return { signature, delivered: null, deliveredAt: null, pending: null }
}

/** 事件被消费：cron 在观察时调用，事件型在启动成功后调用。 */
export function commitTriggerState(state: TriggerState, signal: { version: string }, now: Date): void {
  state.delivered = signal.version
  state.deliveredAt = now.toISOString()
  state.pending = null
  if (state.wake !== undefined) state.wake = null
}
