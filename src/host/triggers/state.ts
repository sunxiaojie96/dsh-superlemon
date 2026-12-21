/**
 * 触发器状态的读取兼容：旧版本只存 lastMinute，读到时迁移成 trigger.delivered，
 * signature 留空；宿主看到空签名会认领当前配置，不会把旧版本丢掉。
 */

import type { SelfWakePlan, TriggerState } from './types.ts'

export function normalizeTriggerState(rawTrigger: unknown, legacyDelivered?: unknown): TriggerState | null {
  if (isRecord(rawTrigger)) {
    const pending = isRecord(rawTrigger.pending) &&
      typeof rawTrigger.pending.version === 'string' &&
      typeof rawTrigger.pending.since === 'string'
      ? { version: rawTrigger.pending.version, since: rawTrigger.pending.since }
      : null
    const wake = normalizeWake(rawTrigger.wake)
    return {
      signature: typeof rawTrigger.signature === 'string' ? rawTrigger.signature : '',
      delivered: typeof rawTrigger.delivered === 'string' ? rawTrigger.delivered : null,
      deliveredAt: typeof rawTrigger.deliveredAt === 'string' ? rawTrigger.deliveredAt : null,
      pending,
      ...(wake === null ? {} : { wake }),
    }
  }
  if (typeof legacyDelivered === 'string') {
    return { signature: '', delivered: legacyDelivered, deliveredAt: null, pending: null }
  }
  return null
}

function normalizeWake(value: unknown): SelfWakePlan | null {
  if (!isRecord(value)) return null
  if (value.mode === 'delay') {
    if (typeof value.at !== 'string' || typeof value.reason !== 'string') return null
    return { mode: 'delay', at: value.at, reason: value.reason }
  }
  if (value.mode === 'worker') {
    const on = value.on
    if (typeof value.after !== 'string') return null
    if (on !== 'success' && on !== 'failure' && on !== 'any') return null
    if (typeof value.workerDir !== 'string') return null
    if (typeof value.baseline !== 'string') return null
    if (value.baselineTs !== null && typeof value.baselineTs !== 'string') return null
    if (typeof value.setAt !== 'string' || typeof value.expiresAt !== 'string') return null
    if (typeof value.reason !== 'string') return null
    return {
      mode: 'worker',
      after: value.after,
      on,
      workerDir: value.workerDir,
      baseline: value.baseline,
      baselineTs: value.baselineTs,
      setAt: value.setAt,
      expiresAt: value.expiresAt,
      reason: value.reason,
    }
  }
  return null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
