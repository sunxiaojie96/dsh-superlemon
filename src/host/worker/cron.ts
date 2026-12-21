/**
 * 5 段 cron 表达式：解析与下一次触发时间。
 *
 * 解析和“下一次触发时间”交给 croner（Vixie 风格：日与星期同时受限时取“或”）。
 * 只借它的解析能力，不用它自己的定时器——调度仍由模块自己的分钟级 tick 驱动。
 */

import { Cron } from 'croner'

export class CronError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CronError'
  }
}

export interface CronSchedule {
  readonly expression: string
  /** croner 实例，创建时带 paused：只算时间，不会自己跑起来。 */
  readonly cron: Cron
}

/** 解析 5 段 cron；非法表达式抛 CronError。 */
export function parseCron(expression: string): CronSchedule {
  const pattern = expression.trim()
  if (pattern.split(/\s+/).length !== 5) {
    throw new CronError(`cron 必须是 5 段（分 时 日 月 周）：${expression}`)
  }
  try {
    return { expression: pattern, cron: new Cron(pattern, { paused: true }) }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new CronError(`cron 表达式不合法：${expression}（${reason}）`)
  }
}

/** 下一次触发时间；croner 保证严格晚于 after。 */
export function nextCronTime(schedule: CronSchedule, after: Date): Date {
  const next = schedule.cron.nextRun(after)
  if (next === null) {
    throw new CronError(`cron 找不到下一次触发时间（可能永远不会命中）：${schedule.expression}`)
  }
  return next
}
