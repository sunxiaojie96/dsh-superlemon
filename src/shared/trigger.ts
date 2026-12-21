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

/** job-done 的配置条件；unsuccessful 是四种非 success 的简写。 */
export type JobDoneCondition = JobOutcome | 'unsuccessful' | 'any'

/** self-wake：Worker 在运行时用工具给自己安排下一次唤醒。 */
export const SELF_WAKE_MIN_SECONDS = 60
export const SELF_WAKE_MAX_SECONDS = 2_592_000
export const SELF_WAKE_EXPIRES_DEFAULT_SECONDS = 604_800
