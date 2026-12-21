/**
 * 通用触发调度器：只负责 trigger 的观察、消费和唤醒。
 *
 * 它不认识脚本任务、Worker、YAML，也不负责并发/内存/日志；这些由宿主通过
 * TriggerTarget 和两个回调（canStart/start）注入。这样脚本任务和 Worker 可以共用
 * 同一套 pending/去重/跨重启状态，而执行细节各自保留。
 */

import {
  commitTriggerState,
  emptyTriggerState,
  triggerDriver,
  triggerSignature,
} from './registry.ts'
import type { TriggerSignal, TriggerState, Trigger } from './types.ts'

/** 宿主为每个目标提供的状态读写；save 由 engine 在变更后调用，宿主可自行合并。 */
export interface TriggerStateStore {
  read(): TriggerState | null
  write(state: TriggerState | null): void
  save(): void
}

export interface TriggerTarget<T> {
  /** 宿主内的稳定标识；同一 workspace 内唯一。 */
  readonly id: string
  readonly workspace: string
  readonly trigger: Trigger
  readonly enabled: boolean
  readonly runnable: boolean
  readonly store: TriggerStateStore
  /** 宿主自定义数据，engine 原样传回回调。 */
  readonly data: T
}

export interface TriggerEngineOptions<T> {
  /** 执行前的策略检查；返回 false 时事件留在 pending，下一轮再试。 */
  canStart(target: TriggerTarget<T>, now: Date): boolean
  /**
   * 真正启动目标；返回 true 表示进程/任务已经起来，事件可以消费。
   * engine 会在 start 返回 true 后提交 consumeOnObserve=false 的事件。
   */
  start(target: TriggerTarget<T>, signal: TriggerSignal, now: Date): boolean
  /** 准备阶段（启动/重载/配置变化）的额外状态修正；返回是否改了 state。 */
  prepare?(target: TriggerTarget<T>, state: TriggerState, now: Date): boolean
  /**
   * 第一次看到目标时是否让 driver 建基线。默认 true（Watchdog 的“错过分钟不补跑”）。
   * Worker 的旧行为是启动后当前分钟到点就跑，所以传 false。
   */
  primeOnEnsure?(target: TriggerTarget<T>): boolean
  /** 被并发/运行中/内存等策略挡下时的通知；用于状态面板的 skipNote。 */
  onSkip?(target: TriggerTarget<T>, signal: TriggerSignal): void
}

export class TriggerEngine<T> {
  constructor(private readonly options: TriggerEngineOptions<T>) {}

  /**
   * 启动/重载时调用：建基线、清理停用目标、修正 cron 当前分钟。
   * 和 dispatch 分开，避免每个 tick 都跳过当前分钟。
   */
  prepare(targets: readonly TriggerTarget<T>[], now: Date): void {
    const dirty = new Set<TriggerStateStore>()
    for (const target of targets) {
      if (!target.enabled) {
        // 停用期间不探测；清掉触发状态，重新启用时按当前快照建基线，不补跑停用期间的变化。
        if (target.store.read() !== null) {
          target.store.write(null)
          dirty.add(target.store)
        }
        continue
      }
      // 定义还有问题（比如 file-change 缺 path）时不要建基线，避免误扫整个工作区；
      // 修好后第一次 dispatch 会重新 prime，仍然不会补跑旧变化。
      if (!target.runnable) continue
      const { state, changed } = this.ensureState(target, now)
      let mutated = changed
      if (this.options.prepare !== undefined) {
        mutated = this.options.prepare(target, state, now) || mutated
      }
      if (mutated) {
        target.store.write(state)
        dirty.add(target.store)
      }
    }
    this.flush(dirty)
  }

  /** 每个 tick 调用：观察、消费、启动。 */
  dispatch(targets: readonly TriggerTarget<T>[], now: Date): void {
    const dirty = new Set<TriggerStateStore>()
    for (const target of targets) {
      if (!target.enabled || !target.runnable) continue
      const { state, changed } = this.ensureState(target, now)
      const driver = triggerDriver(target.trigger)
      const observation = driver.observe(target.trigger, state, now)
      let mutated = changed || observation.stateChanged

      const signal = observation.signal
      if (signal === null) {
        if (mutated) {
          target.store.write(state)
          dirty.add(target.store)
        }
        continue
      }

      // cron 的时间点不等人：先消费掉，再走并发/运行中/内存检查。
      // 事件型触发器在启动成功后才消费。
      if (driver.consumeOnObserve) {
        commitTriggerState(state, signal, now)
        mutated = true
      }
      if (!this.options.canStart(target, now)) {
        this.options.onSkip?.(target, signal)
        if (mutated) {
          target.store.write(state)
          dirty.add(target.store)
        }
        continue
      }
      if (this.options.start(target, signal, now) && !driver.consumeOnObserve) {
        commitTriggerState(state, signal, now)
        mutated = true
      }
      if (mutated) {
        target.store.write(state)
        dirty.add(target.store)
      }
    }
    this.flush(dirty)
  }

  /** 下一次唤醒时间；没有可运行目标时返回 null。 */
  nextWake(targets: readonly TriggerTarget<T>[], now: Date): Date | null {
    let next: Date | null = null
    for (const target of targets) {
      if (!target.enabled || !target.runnable) continue
      const state =
        target.store.read() ?? emptyTriggerState(triggerSignature(target.trigger))
      const wake = triggerDriver(target.trigger).nextWake(target.trigger, state, now)
      if (wake !== null && (next === null || wake.getTime() < next.getTime())) next = wake
    }
    return next
  }

  private ensureState(
    target: TriggerTarget<T>,
    now: Date,
  ): { state: TriggerState; changed: boolean } {
    const signature = triggerSignature(target.trigger)
    let state = target.store.read()
    let changed = false
    if (state === null) {
      state = emptyTriggerState(signature)
      changed = true
    } else if (state.signature === '') {
      // 旧 state 只有 lastMinute：只对 cron 保留已消费水位；换成事件型触发时重置，
      // 否则一个 cron 分钟字符串会被当成文件指纹/runId 的已处理版本。
      if (target.trigger.kind === 'cron') {
        state.signature = signature
        changed = true
      } else {
        state = emptyTriggerState(signature)
        changed = true
      }
    } else if (state.signature !== signature) {
      state = emptyTriggerState(signature)
      changed = true
    }
    if (this.options.primeOnEnsure?.(target) !== false) {
      if (triggerDriver(target.trigger).prime(target.trigger, state, now)) changed = true
    }
    return { state, changed }
  }

  private flush(dirty: Set<TriggerStateStore>): void {
    for (const store of dirty) store.save()
  }
}
