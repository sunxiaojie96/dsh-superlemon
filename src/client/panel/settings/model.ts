/** 设置页的纯校验逻辑。 */

import {
  CONTEXT_BUDGET_MAX,
  CONTEXT_BUDGET_MIN,
  CONTEXT_DEDUPE_WINDOW_MAX,
  CONTEXT_DEDUPE_WINDOW_MIN,
  MEMORY_TOOL_MODES,
  type LemonMemorySettings,
  type MemoryToolMode,
} from '../../../shared/settings.ts'

export function isToolMode(value: string): value is MemoryToolMode {
  return (MEMORY_TOOL_MODES as readonly string[]).includes(value)
}

export function isStaticDirty(current: LemonMemorySettings, saved: LemonMemorySettings): boolean {
  return current.toolsMode !== saved.toolsMode
}

export function isContextDirty(current: LemonMemorySettings, saved: LemonMemorySettings): boolean {
  return JSON.stringify(current.context) !== JSON.stringify(saved.context)
}

export function clampBudget(value: number): number {
  if (!Number.isFinite(value)) return 3000
  return Math.min(CONTEXT_BUDGET_MAX, Math.max(CONTEXT_BUDGET_MIN, Math.round(value)))
}

export function clampDedupeWindow(value: number): number {
  if (!Number.isFinite(value)) return 10
  return Math.min(CONTEXT_DEDUPE_WINDOW_MAX, Math.max(CONTEXT_DEDUPE_WINDOW_MIN, Math.round(value)))
}
