/** 把脚本任务（watchdog）挂到插件生命周期上：宿主侧只连后台调度进程。 */

import type { Context } from '@deepseek-ai/cordis'

import { WatchdogClient } from './client.ts'
import { registerWatchdogTools } from './tools.ts'
import { WatchdogRemoteService } from './remote.ts'
import type { WatchdogPluginConfig } from './daemon/scheduler.ts'
import { isWorkerSpacePath } from '../workspaces.ts'
import { isWorkspaceEnabledSync, onWorkspaceActivationChange } from '../workspace-activation.ts'

interface WorkspaceEntity {
  readonly path: string
}

interface WorkspaceRegistryFace {
  list(): readonly WorkspaceEntity[]
}

/**
 * 注册脚本任务。
 *
 * 返回客户端，让 Worker 模块能问“本宿主是不是调度 leader”；停用或注册失败时返回 null，
 * 调用方按“自己就是 leader”处理。
 */
interface ProfileFace {
  readonly name?: string
}

/** 宿主主进程的环境里没有 DSH_PROFILE（那是 shell 调用才有的），从 profileContext 拿。 */
function profileName(ctx: Context): string | undefined {
  try {
    const profile = ctx.get('profileContext') as ProfileFace | undefined
    return typeof profile?.name === 'string' ? profile.name : undefined
  } catch {
    return undefined
  }
}

export function registerWatchdog(
  ctx: Context,
  memoryDir: string,
  config: WatchdogPluginConfig,
): WatchdogClient | null {
  if (!config.enabled) return null

  const workspaces = (): string[] => {
    try {
      const registry = ctx.get('workspaceRegistry') as WorkspaceRegistryFace | undefined
      if (registry === undefined) return []
      return registry
        .list()
        .filter((item) => !isWorkerSpacePath(item.path, memoryDir))
        .filter((item) => isWorkspaceEnabledSync(item.path, memoryDir))
        .map((item) => item.path)
    } catch {
      // 工作区服务还没就绪时先不调度；下一轮检查会重试。
      return []
    }
  }

  const client = new WatchdogClient({
    workspaces,
    memoryDir,
    config,
    // 延迟取：profileContext 可能比插件初始化稍晚就绪。
    profile: () => profileName(ctx),
    allowWorkspace: (workspace) => isWorkspaceEnabledSync(workspace, memoryDir),
  })
  ctx.effect(() => {
    client.start()
    return () => {
      client.stop()
    }
  })
  // 设置变更由当前宿主写入时立即推送；其它宿主的改动最迟在下一轮 30 秒推送生效。
  ctx.effect(() => onWorkspaceActivationChange(() => client.refreshWorkspaces()))
  registerWatchdogTools(ctx, client)
  new WatchdogRemoteService(ctx, client)
  return client
}
