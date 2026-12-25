/**
 * 触发方式的通用类型：脚本任务和 Worker 共用。
 *
 * 只放判别字段，不放配置结构；具体 trigger 的 YAML 解析留给各自宿主。
 */

export type TriggerKind = 'cron' | 'file-change' | 'worker-done' | 'job-done' | 'self-wake'

/** 一次运行的实际触发原因；manual 只来自手动执行。 */
export type RunTrigger = TriggerKind | 'manual'

/** job 的一次完成结果；interrupted 由重启补记，不是 runner 直接产出。 */
export type JobOutcome = 'success' | 'failure' | 'timeout' | 'error' | 'interrupted'

/**
 * job 脚本在成功退出时声明的业务信号：
 * ready 表示有下一步可做，idle 表示本轮无事可做。
 * 信号只描述成功运行；失败、超时、错误、中断不携带信号。
 */
export type JobSignal = 'ready' | 'idle'

export const JOB_SIGNALS: readonly JobSignal[] = ['ready', 'idle']

export function isJobSignal(value: unknown): value is JobSignal {
  return value === 'ready' || value === 'idle'
}

/**
 * job-done 的配置条件：结果（success/failure/...）、业务信号（ready/idle）
 * 或简写（unsuccessful/any）。多个条件之间是“或”的关系。
 */
export type JobDoneCondition = JobOutcome | JobSignal | 'unsuccessful' | 'any'

/** self-wake：Worker 在运行时用工具给自己安排下一次唤醒。 */
export const SELF_WAKE_MIN_SECONDS = 60
export const SELF_WAKE_MAX_SECONDS = 2_592_000
export const SELF_WAKE_EXPIRES_DEFAULT_SECONDS = 604_800
