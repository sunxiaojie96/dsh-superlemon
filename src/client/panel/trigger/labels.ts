/**
 * 触发方式的统一说法。
 *
 * 同一个 worker-done 以前在时间轴里叫「Worker 完成」、在关系图里叫「worker-done」，
 * 换个模块又是一种写法。这里把「触发方式 + 触发条件」收成一套可复用的别名：
 * 时间轴、关系图、Worker/Job 编辑器都从这里取，文案改一处就全改。
 */

import type { SectionProps } from '../types.ts'

export type TriggerKind = 'cron' | 'manual' | 'file-change' | 'worker-done' | 'job-done' | 'self-wake'

const KIND_KEY: Record<TriggerKind, string> = {
  cron: 'trigger.kind.cron',
  manual: 'trigger.kind.manual',
  'file-change': 'trigger.kind.fileChange',
  'worker-done': 'trigger.kind.workerDone',
  'job-done': 'trigger.kind.jobDone',
  'self-wake': 'trigger.kind.selfWake',
}

const CONDITION_KEY: Record<string, string> = {
  success: 'trigger.on.success',
  failure: 'trigger.on.failure',
  timeout: 'trigger.on.timeout',
  interrupted: 'trigger.on.interrupted',
  unsuccessful: 'trigger.on.unsuccessful',
  any: 'trigger.on.any',
}

export function isTriggerKind(value: string): value is TriggerKind {
  return value in KIND_KEY
}

/** 只看触发方式：「定时」「worker 执行」「job 执行」…… */
export function triggerKindLabel(t: SectionProps['t'], kind: string): string {
  const key = isTriggerKind(kind) ? KIND_KEY[kind] : null
  return key === null ? kind : t(key)
}

/** 触发条件：「成功」「失败或超时」；没条件时返回空串。 */
export function triggerConditionLabel(t: SectionProps['t'], on: string | null | undefined): string {
  if (on === null || on === undefined || on.trim() === '') return ''
  const parts = on
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .map((part) => {
      const key = CONDITION_KEY[part]
      return key === undefined ? part : t(key)
    })
  return parts.join(t('trigger.or'))
}

/**
 * 触发方式的完整说法。
 * worker-done + success → 「worker 执行成功」；job-done + success,timeout → 「job 执行成功或超时」。
 * 自唤醒只描述方式本身（条件说的是上游怎么结束的，拼进来反而读不懂）。
 */
export function triggerLabel(
  t: SectionProps['t'],
  kind: string,
  on: string | null | undefined = null,
): string {
  const head = triggerKindLabel(t, kind)
  if (kind === 'self-wake') return head
  const condition = triggerConditionLabel(t, on)
  if (condition === '') return head
  return t('trigger.compose').replace('{kind}', head).replace('{on}', condition)
}
