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
  error: 'trigger.on.error',
  interrupted: 'trigger.on.interrupted',
  ready: 'trigger.on.ready',
  idle: 'trigger.on.idle',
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

export type UpstreamKind = 'job' | 'worker'

/** 上游名称：「上游 Job「build」」/「上游 Worker「digest」」。 */
export function upstreamNameLabel(t: SectionProps['t'], kind: UpstreamKind, name: string): string {
  const key = kind === 'job' ? 'trigger.upstream.job' : 'trigger.upstream.worker'
  return t(key).replace('{name}', name)
}

/**
 * 上游触发方式的完整说法，例如「上游 Job「build」· 可继续或无事可做时触发」。
 * 条件为空时只说明上游完成，不拼出残缺的「时触发」。
 */
export function upstreamTriggerText(
  t: SectionProps['t'],
  kind: UpstreamKind,
  name: string,
  on: string | null | undefined,
): string {
  const upstream = upstreamNameLabel(t, kind, name)
  const condition = triggerConditionLabel(t, on)
  if (condition === '') return t('trigger.upstream.triggerAny').replace('{upstream}', upstream)
  return t('trigger.upstream.trigger').replace('{upstream}', upstream).replace('{condition}', condition)
}

/** 等待上游时的状态文案，例如「等待上游 Job「build」完成（可继续）」。 */
export function upstreamWaitingText(
  t: SectionProps['t'],
  kind: UpstreamKind,
  name: string,
  on: string | null | undefined,
): string {
  const upstream = upstreamNameLabel(t, kind, name)
  const condition = triggerConditionLabel(t, on)
  if (condition === '') return t('trigger.upstream.waitingAny').replace('{upstream}', upstream)
  return t('trigger.upstream.waiting').replace('{upstream}', upstream).replace('{condition}', condition)
}

/**
 * 运行记录里的触发说明。
 * 新记录带上了上游名称和条件；旧记录没有这两个字段，退回泛化的触发方式。
 */
export function runTriggerLabel(
  t: SectionProps['t'],
  trigger: string,
  after: string | null | undefined,
  on: string | null | undefined,
): string {
  if ((trigger === 'job-done' || trigger === 'worker-done') && after !== null && after !== undefined && after.trim() !== '') {
    return upstreamTriggerText(t, trigger === 'job-done' ? 'job' : 'worker', after, on)
  }
  return triggerLabel(t, trigger, on)
}
