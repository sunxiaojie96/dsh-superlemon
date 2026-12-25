/**
 * 通用触发层类型：把“什么时候该跑”从具体任务（脚本/Worker）里拆出来。
 *
 * 一个目标当前只配置一个 trigger；这里只定义数据、driver 和调度器契约，
 * 具体解析（YAML 字段）留在各自的宿主里，具体探测在各自的 driver 里。
 */

import type { CronSchedule } from '../cron.ts'
import type { JobDoneCondition, JobOutcome, JobSignal, RunTrigger, TriggerKind } from '../../shared/trigger.ts'
import type { WorkerOutcome } from '../../shared/worker.ts'

export interface CronTrigger {
  kind: 'cron'
  schedule: string
  /** 解析失败时为 null；宿主的问题列表里会有说明。 */
  cron: CronSchedule | null
}

/** `watch` 段解析后的结果；path 是绝对路径，rawPath 只用于展示。 */
export interface FileChangeWatch {
  path: string
  rawPath: string
  recursive: boolean
  patterns: readonly string[]
  ignore: readonly string[]
  settleSeconds: number
}

export interface FileChangeTrigger {
  kind: 'file-change'
  watch: FileChangeWatch
}

/** 上游 Worker 运行完成后触发；on 决定成功/失败/任意结果都算。 */
export type WorkerDoneOn = 'success' | 'failure' | 'any'

export interface WorkerDoneTrigger {
  kind: 'worker-done'
  /** 上游 Worker 名字（同工作区）。 */
  after: string
  on: WorkerDoneOn
  /** 上游 Worker 的定义目录，用来读 runs.jsonl。 */
  workerDir: string
  /** 上游 Worker 名字的展示用原值；目前和 after 一致。 */
  rawAfter: string
}

/** 等某个脚本 job 的下一次完成；on 是已经展开的结果与业务信号条件。 */
export interface JobDoneTrigger {
  kind: 'job-done'
  /** job 名（同工作区）。 */
  after: string
  /** 展示用原值；目前和 after 一致。 */
  rawAfter: string
  /** 匹配条件；unsuccessful/any 在解析时已展开，ready/idle 保留为业务信号条件。 */
  on: readonly JobDoneCondition[]
  /** 该工作区 watchdog 的 runtime 目录，用来读 ledger。 */
  runtimeDir: string
}

/** self-wake 没有静态配置；下一次唤醒由运行中的 Worker 写入 TriggerState.wake。 */
export interface SelfWakeTrigger {
  kind: 'self-wake'
}

/** 定时唤醒：at 是 ISO 时间。 */
export interface SelfWakeDelayPlan {
  mode: 'delay'
  at: string
  reason: string
}

/** 等上游 Worker 下一次符合 on 的运行完成。 */
export interface SelfWakeWorkerPlan {
  mode: 'worker'
  after: string
  on: WorkerDoneOn
  workerDir: string
  /** 设置唤醒时看到的上游最新 runId；空字符串表示当时还没有运行记录。 */
  baseline: string
  baselineTs: string | null
  setAt: string
  expiresAt: string
  reason: string
}

export type SelfWakePlan = SelfWakeDelayPlan | SelfWakeWorkerPlan

export type Trigger = CronTrigger | FileChangeTrigger | WorkerDoneTrigger | JobDoneTrigger | SelfWakeTrigger

/** 兼容 Watchdog 侧的旧名字；新代码用 Trigger。 */
export type WatchdogTrigger = Trigger

/** self-wake 事件的唤醒来源，用来拼进下一次运行的任务消息。 */
export type SelfWakeSignal =
  | {
      mode: 'delay'
      /** 计划里的唤醒时间（ISO）。 */
      scheduledAt: string
    }
  | {
      mode: 'worker'
      /** 等待的上游 Worker 名。 */
      after: string
      /** 匹配到的上游运行结果。 */
      outcome: WorkerOutcome
    }

/** 上游 job 完成时带给下游 Worker 的信息。 */
export interface JobDoneSignal {
  /** 上游 job 名。 */
  name: string
  /** 上游运行的 runId。 */
  runId: string
  /** 上游运行的退出结果。 */
  outcome: JobOutcome
  /** 脚本声明的业务信号；没声明时为 null。 */
  signal: JobSignal | null
}

/** 一次可执行事件；stream + version 用来跨宿主重启去重。 */
export interface TriggerSignal {
  kind: TriggerKind
  /** 事件流：cron 表达式 / 监听路径 / worker 名。 */
  stream: string
  /** 版本：本地分钟 / 文件指纹 / 上游 runId。 */
  version: string
  at: Date
  detail: string
  path?: string
  upstreamRunId?: string
  /** self-wake 计划里的唤醒原因原文；空字符串表示未填写。 */
  reason?: string
  /** self-wake 的唤醒来源。 */
  selfWake?: SelfWakeSignal
  /** job-done 的上游 job 完成信息。 */
  job?: JobDoneSignal
}

/** 每个目标持久化的触发器状态。 */
export interface TriggerState {
  /** 触发器配置指纹；变了就重置，避免旧版本被当成已处理。 */
  signature: string
  /** 已经消费掉的版本。 */
  delivered: string | null
  /** 消费时间；worker-done 的补跑窗口会用到。 */
  deliveredAt: string | null
  /** 观察到但还没到执行条件的变化（file-change 的 settle 窗口）。 */
  pending: { version: string; since: string } | null
  /** self-wake 的待唤醒计划；其它 trigger 没有这个字段。 */
  wake?: SelfWakePlan | null | undefined
}

/** 一次 observe 的结果；stateChanged 表示 driver 写了 pending 等状态，需要落盘。 */
export interface TriggerObservation {
  signal: TriggerSignal | null
  stateChanged: boolean
}

export interface TriggerDriver {
  readonly kind: TriggerKind
  /**
   * 事件被观察到时是否立即写 delivered。
   * cron 为 true：时间点不等人；事件型为 false，启动成功后再写。
   */
  readonly consumeOnObserve: boolean
  /** 配置指纹。 */
  signature(trigger: Trigger): string
  /** 第一次看到目标/配置变化时建立基线；返回是否改了 state。 */
  prime(trigger: Trigger, state: TriggerState, now: Date): boolean
  /**
   * 观察当前时刻有没有新事件。
   * 事件型 driver 可以写 state.pending；调度器看到 stateChanged 会落盘。
   */
  observe(trigger: Trigger, state: TriggerState, now: Date): TriggerObservation
  /** 下一次需要唤醒的时间；没有则 null。 */
  nextWake(trigger: Trigger, state: TriggerState, now: Date): Date | null
  /** 人类可读的触发说明。 */
  describe(trigger: Trigger): string
}
