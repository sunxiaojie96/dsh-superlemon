/** 从 agent 的 session cwd 找到当前项目的记忆库。 */

import { DEFAULT_MEMORY_DIR, findMemoryRoot, hasMemorySync } from '../memory/layout.ts'
import type { DshAgent } from './contracts.ts'

export { findMemoryRoot, hasMemorySync }

export async function memoryRootForAgent(
  agent: DshAgent | undefined,
  memoryDir: string = DEFAULT_MEMORY_DIR,
): Promise<string | null> {
  return findMemoryRoot(agent?.session.header.cwd, memoryDir)
}
