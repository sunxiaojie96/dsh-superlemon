/** 从 agent 所属工作区目录找到当前项目的记忆库。 */

import { DEFAULT_MEMORY_DIR, findMemoryRoot, hasMemorySync } from '../memory/layout.ts'
import type { DshAgent } from './contracts.ts'
import {
  canonicalWorkspacePath,
  isMemoryActiveSync,
  isWorkspaceEnabledSync,
  workspaceRootForPath,
} from '../workspace-activation.ts'
import { isLemonWorker, lemonWorkerWorkspace } from '../worker/marker.ts'
import {
  resolveSessionWorkspace,
  type WorkspaceRegistryLike,
} from '../workspace-directory.ts'

export { findMemoryRoot, hasMemorySync }

export async function memoryRootForAgent(
  agent: DshAgent | undefined,
  memoryDir: string = DEFAULT_MEMORY_DIR,
  registry?: WorkspaceRegistryLike,
): Promise<string | null> {
  const workspace = workspacePathForAgent(agent, memoryDir, registry)
  if (workspace === null) return null
  return findMemoryRoot(workspace, memoryDir)
}

/**
 * Agent 所属空间的规范化目录。
 *
 * Worker 以定义所属工作区覆盖自主空间；普通 Agent 先按会话归属找主目录。
 * 旧注册表不支持会话归属、或会话确实不属于任何工作区时，才沿用 cwd 规则；
 * 会话有归属但目录不可用时返回 null，绝不退回 cwd 猜测。
 */
export function workspacePathForAgent(
  agent: DshAgent | undefined,
  memoryDir: string = DEFAULT_MEMORY_DIR,
  registry?: WorkspaceRegistryLike,
): string | null {
  if (isLemonWorker(agent)) {
    const workspace = lemonWorkerWorkspace(agent)
    if (workspace !== undefined) return canonicalWorkspacePath(workspace)
  }
  const cwd = agent?.session.header.cwd
  const resolution = resolveSessionWorkspace(registry, agent?.session.header.id)
  if (resolution.status === 'resolved') return resolution.path
  if (resolution.status === 'unavailable') return null
  if (cwd === undefined || cwd.trim() === '') return null
  return workspaceRootForPath(cwd, memoryDir)
}

/** 工具、自动化只要求“已启用”；记忆库目录缺失会由工具报可修复的错误。 */
export function isWorkspaceEnabledForAgent(
  agent: DshAgent | undefined,
  memoryDir: string = DEFAULT_MEMORY_DIR,
  registry?: WorkspaceRegistryLike,
): boolean {
  const workspace = workspacePathForAgent(agent, memoryDir, registry)
  return workspace !== null && isWorkspaceEnabledSync(workspace, memoryDir)
}

/** 提示词和自动注入还要求记忆库实际存在。 */
export function isMemoryActiveForAgent(
  agent: DshAgent | undefined,
  memoryDir: string = DEFAULT_MEMORY_DIR,
  registry?: WorkspaceRegistryLike,
): boolean {
  const workspace = workspacePathForAgent(agent, memoryDir, registry)
  return workspace !== null && isMemoryActiveSync(workspace, memoryDir)
}
