/** 从 agent 的 session cwd 找到当前项目的记忆库。 */

import { DEFAULT_MEMORY_DIR, findMemoryRoot, hasMemorySync } from '../memory/layout.ts'
import type { DshAgent } from './contracts.ts'
import {
  canonicalWorkspacePath,
  isMemoryActiveSync,
  isWorkspaceEnabledSync,
  workspaceRootForPath,
} from '../workspace-activation.ts'
import { isLemonWorker, lemonWorkerWorkspace } from '../worker/marker.ts'

export { findMemoryRoot, hasMemorySync }

export async function memoryRootForAgent(
  agent: DshAgent | undefined,
  memoryDir: string = DEFAULT_MEMORY_DIR,
): Promise<string | null> {
  return findMemoryRoot(agent?.session.header.cwd, memoryDir)
}

/** Agent 所属工作区的规范化路径；Worker 用定义所在工作区，其余会话看 cwd。 */
export function workspacePathForAgent(
  agent: DshAgent | undefined,
  memoryDir: string = DEFAULT_MEMORY_DIR,
): string | null {
  const cwd = agent?.session.header.cwd
  if (cwd === undefined || cwd.trim() === '') return null
  if (isLemonWorker(agent)) {
    const workspace = lemonWorkerWorkspace(agent)
    if (workspace !== undefined) return canonicalWorkspacePath(workspace)
  }
  return workspaceRootForPath(cwd, memoryDir)
}

/** 工具、自动化只要求“已启用”；记忆库目录缺失会由工具报可修复的错误。 */
export function isWorkspaceEnabledForAgent(
  agent: DshAgent | undefined,
  memoryDir: string = DEFAULT_MEMORY_DIR,
): boolean {
  const workspace = workspacePathForAgent(agent, memoryDir)
  return workspace !== null && isWorkspaceEnabledSync(workspace, memoryDir)
}

/** 提示词和自动注入还要求记忆库实际存在。 */
export function isMemoryActiveForAgent(
  agent: DshAgent | undefined,
  memoryDir: string = DEFAULT_MEMORY_DIR,
): boolean {
  const workspace = workspacePathForAgent(agent, memoryDir)
  return workspace !== null && isMemoryActiveSync(workspace, memoryDir)
}
