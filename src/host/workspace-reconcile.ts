/** 周期性对账全局工作区启用表：目录消失或 DSH 移除注册的工作区自动关闭。 */

import type { Context } from '@deepseek-ai/cordis'

import {
  createWorkspaceRegistrationObserver,
  disableMissingWorkspacesSync,
  type RegisteredWorkspaceSnapshot,
} from './workspace-activation.ts'
import { isWorkerSpacePath } from './workspaces.ts'
import {
  workspaceDirectoryOf,
  type WorkspaceRegistryLike,
} from './workspace-directory.ts'

export const WORKSPACE_RECONCILE_INTERVAL_MS = 5_000

/** 把注册表记录展开为按目录对账的快照；同一目录的别名各保留一项。 */
export function workspaceRegistrationSnapshots(
  registry: WorkspaceRegistryLike,
  memoryDir: string,
): RegisteredWorkspaceSnapshot[] {
  const snapshots: RegisteredWorkspaceSnapshot[] = []
  for (const record of registry.list()) {
    const path = workspaceDirectoryOf(record, registry.environments)
    if (path !== undefined && !isWorkerSpacePath(path, memoryDir)) {
      snapshots.push({ id: record.id, path })
    }
  }
  return snapshots
}

export function registerWorkspaceActivationReconcile(
  ctx: Context,
  memoryDir: string,
  intervalMs: number = WORKSPACE_RECONCILE_INTERVAL_MS,
): void {
  const observer = createWorkspaceRegistrationObserver(memoryDir)
  const tick = (): void => {
    disableMissingWorkspacesSync()
    try {
      const registry = ctx.get('workspaceRegistry') as WorkspaceRegistryLike | undefined
      if (registry === undefined) return
      // 同一目录的多个工作区别名都保留为快照：只删一个别名不会关闭共享空间。
      observer.observe(workspaceRegistrationSnapshots(registry, memoryDir))
    } catch {
      // 工作区服务尚未就绪或正在刷新；下一轮再对账。
    }
  }
  ctx.effect(() => {
    tick()
    const timer = setInterval(tick, intervalMs)
    timer.unref?.()
    return () => clearInterval(timer)
  })
}
