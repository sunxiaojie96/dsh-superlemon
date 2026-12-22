/** 工具档位 → 实际注册的 Agent 工具。 */

import type { MemoryToolMode } from '../../shared/settings.ts'

const READ_TOOLS = [
  'lemon_memory_list',
  'lemon_memory_search',
  'lemon_memory_get',
  'lemon_open_loops_focus',
] as const

const WRITE_TOOLS = [
  'lemon_memory_record',
  'lemon_memory_create',
  'lemon_memory_update',
  'lemon_memory_expire',
  'lemon_open_loops_create',
  'lemon_open_loops_update',
  'lemon_open_loops_review',
  'lemon_open_loops_move',
] as const

const FULL_TOOLS = [
  'lemon_memory_remove',
  'lemon_open_loops_remove',
  'lemon_open_loops_close',
] as const

const MODE_TOOLS: Record<MemoryToolMode, readonly string[]> = {
  off: [],
  read: READ_TOOLS,
  write: [...READ_TOOLS, ...WRITE_TOOLS],
  full: [...READ_TOOLS, ...WRITE_TOOLS, ...FULL_TOOLS],
}

/** 某档位下应该注册的工具名集合。 */
export function toolNamesForMode(mode: MemoryToolMode): ReadonlySet<string> {
  return new Set(MODE_TOOLS[mode])
}
