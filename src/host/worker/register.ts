/** 把 Worker 模块挂到插件生命周期上；它独立于脚本任务（watchdog）。 */

import type { Context } from '@deepseek-ai/cordis'

import type { WorkerPluginConfig } from './service.ts'
import { WorkerService } from './service.ts'
import { registerWorkerTools } from './tools.ts'
import { WorkerRemoteService } from './remote.ts'
import { isWorkerSpacePath } from '../workspaces.ts'
import { isWorkspaceEnabledSync, onWorkspaceActivationChange } from '../workspace-activation.ts'
import {
  listWorkspaceSpaces,
  type WorkspaceRegistryLike,
} from '../workspace-directory.ts'

interface WorkspaceRegistryFace extends WorkspaceRegistryLike {
  delete?(id: string): Promise<void>
  readonly archivedSessionIds?: readonly string[]
}

export interface WorkerRegisterOptions {
  /** 是否由当前宿主负责定时调度；由脚本任务客户端判定。 */
  isLeader?: (() => boolean) | undefined
}

export function registerWorkers(
  ctx: Context,
  memoryDir: string,
  config: WorkerPluginConfig,
  options: WorkerRegisterOptions = {},
): void {
  if (!config.enabled) return

  const registryFace = (): WorkspaceRegistryFace | undefined => {
    try {
      return ctx.get('workspaceRegistry') as WorkspaceRegistryFace | undefined
    } catch {
      // 工作区服务还没就绪。
      return undefined
    }
  }

  const workspaces = (): string[] => {
    try {
      const registry = registryFace()
      if (registry === undefined) return []
      return listWorkspaceSpaces(registry)
        .filter((space) => !isWorkerSpacePath(space.path, memoryDir))
        .filter((space) => isWorkspaceEnabledSync(space.path, memoryDir))
        .map((space) => space.path)
    } catch {
      // 工作区服务还没就绪时先不调度；下一轮检查会重试。
      return []
    }
  }

  const service = new WorkerService(ctx, {
    workspaces,
    memoryDir,
    config,
    workspaceRegistry: registryFace,
    isLeader: options.isLeader,
    isWorkspaceEnabled: (workspace) => isWorkspaceEnabledSync(workspace, memoryDir),
  })
  ctx.effect(() => {
    service.start()
    return () => {
      service.stop()
    }
  })
  ctx.effect(() => onWorkspaceActivationChange((changed) => {
    if (!isWorkspaceEnabledSync(changed, memoryDir)) service.cancelWorkspace(changed)
    else service.reload()
  }))
  registerWorkerTools(ctx, service, memoryDir)
  new WorkerRemoteService(ctx, service)
}
