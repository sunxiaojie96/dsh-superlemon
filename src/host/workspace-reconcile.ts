/** 周期性对账全局工作区启用表：目录消失或 DSH 移除注册的工作区自动关闭。 */

import type { Context } from '@deepseek-ai/cordis'

import {
  createWorkspaceRegistrationObserver,
  disableMissingWorkspacesSync,
  type RegisteredWorkspaceSnapshot,
} from './workspace-activation.ts'
import { isWorkerSpacePath } from './workspaces.ts'

interface WorkspaceRegistryFace {
  list(): readonly RegisteredWorkspaceSnapshot[]
}

export const WORKSPACE_RECONCILE_INTERVAL_MS = 5_000

export function registerWorkspaceActivationReconcile(
  ctx: Context,
  memoryDir: string,
  intervalMs: number = WORKSPACE_RECONCILE_INTERVAL_MS,
): void {
  const observer = createWorkspaceRegistrationObserver(memoryDir)
  const tick = (): void => {
    disableMissingWorkspacesSync()
    try {
      const registry = ctx.get('workspaceRegistry') as WorkspaceRegistryFace | undefined
      if (registry === undefined) return
      observer.observe(
        registry.list().filter((item) => !isWorkerSpacePath(item.path, memoryDir)),
      )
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
