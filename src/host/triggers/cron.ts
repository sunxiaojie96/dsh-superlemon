/**
 * cron 触发器：只在“当前这一分钟”里产一次信号。
 *
 * 时间型事件不等人，所以 consumeOnObserve 为 true：即使后面被并发/内存挡下，
 * 这个分钟也算消费掉了，不会在下一轮 tick 里重试。
 */

import { nextCronTime } from '../cron.ts'
import type { TriggerDriver, TriggerObservation, TriggerState, Trigger } from './types.ts'

export const cronDriver: TriggerDriver = {
  kind: 'cron',
  consumeOnObserve: true,

  signature(trigger: Trigger): string {
    return trigger.kind === 'cron' ? `cron:${trigger.schedule}` : 'cron'
  },

  prime(trigger: Trigger, state: TriggerState, now: Date): boolean {
    if (trigger.kind !== 'cron' || trigger.cron === null) return false
    if (state.delivered !== null) return false
    // 第一次看到目标（或 trigger 配置变了）时，把当前这一分钟当成基线：
    // 不在一个已经过了一半的分钟里补跑。
    state.delivered = minuteKey(now)
    state.deliveredAt = now.toISOString()
    return true
  },

  observe(trigger: Trigger, state: TriggerState, now: Date): TriggerObservation {
    if (trigger.kind !== 'cron' || trigger.cron === null) return { signal: null, stateChanged: false }
    const version = minuteKey(now)
    if (state.delivered === version) return { signal: null, stateChanged: false }
    const start = minuteStart(now)
    const end = start.getTime() + 60_000
    let first: Date
    try {
      // 严格晚于“上一毫秒”，得到的就是当前分钟里的第一个命中点。
      first = nextCronTime(trigger.cron, new Date(start.getTime() - 1))
    } catch {
      return { signal: null, stateChanged: false }
    }
    if (first.getTime() >= end) return { signal: null, stateChanged: false }
    return {
      signal: {
        kind: 'cron',
        stream: trigger.schedule,
        version,
        at: now,
        detail: `cron ${trigger.schedule}`,
      },
      stateChanged: false,
    }
  },

  nextWake(trigger: Trigger, _state: TriggerState, now: Date): Date | null {
    if (trigger.kind !== 'cron' || trigger.cron === null) return null
    try {
      return nextCronTime(trigger.cron, now)
    } catch {
      return null
    }
  },

  describe(trigger: Trigger): string {
    return trigger.kind === 'cron' ? `cron ${trigger.schedule}` : 'cron'
  },
}

/**
 * 当前分钟是否有已经到点的 cron 命中。
 * 用于服务启动/重载/配置变化时跳过当前分钟：错过的分钟不补跑。
 */
export function cronMinuteStarted(trigger: Trigger, now: Date): boolean {
  if (trigger.kind !== 'cron' || trigger.cron === null) return false
  try {
    const first = nextCronTime(trigger.cron, new Date(minuteStart(now).getTime() - 1))
    return first.getTime() <= now.getTime()
  } catch {
    return false
  }
}

/** 本地分钟 `YYYY-MM-DDTHH:MM`，和旧 state 的 lastMinute 格式保持一致。 */
export function minuteKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function minuteStart(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), date.getMinutes(), 0, 0)
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}
