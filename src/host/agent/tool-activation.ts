/**
 * 工作区级工具可见性与执行守卫。
 *
 * 注册是全局的（DSH 的 tools.restrict 只接受 agent 作用域），所以每个
 * agent 创建时按所属工作区动态挂上限制；真正执行前再由全局 guard
 * 独立检查一次，切换开关后不需要重启会话，也无法通过已发出的调用绕过。
 */

import type { Context } from '@deepseek-ai/cordis'

import type { DshAgent } from './contracts.ts'
import { DEFAULT_MEMORY_DIR } from '../memory/layout.ts'
import { getWorkspaceActivationSync, canonicalWorkspacePath, onWorkspaceActivationChange } from '../workspace-activation.ts'
import { isWorkspaceEnabledForAgent, workspacePathForAgent } from './workspace.ts'
import {
  workspaceRegistryFromContext,
  type WorkspaceRegistryLike,
} from '../workspace-directory.ts'

/** 本插件注册给模型的所有工具前缀。 */
export const LEMON_TOOL_PREFIXES = ['lemon_memory_', 'lemon_open_loops_', 'lemon_work_'] as const

export function isLemonToolName(name: string): boolean {
  return LEMON_TOOL_PREFIXES.some((prefix) => name.startsWith(prefix))
}

export function workspaceActivationDenial(
  agent: DshAgent | undefined,
  memoryDir: string,
  registry?: WorkspaceRegistryLike,
): string {
  const workspace = workspacePathForAgent(agent, memoryDir, registry)
  if (workspace === null) {
    return 'Super Lemon 无法确定当前工作区，工具已停用。请在已启用 Super Lemon 的工作区中打开会话。'
  }
  const activation = getWorkspaceActivationSync(workspace, memoryDir)
  if (activation.enabled) return 'Super Lemon 当前工作区不可用，请检查工作区设置。'
  switch (activation.state) {
    case 'disabled':
      return 'Super Lemon 已在当前工作区停用。请先在 Super Lemon 面板中启用，再使用记忆与自动化工具。'
    case 'error':
      return `Super Lemon 无法读取工作区启用设置：${activation.diagnostic ?? '设置文件异常'}。请联系用户检查设置。`
    default:
      return 'Super Lemon 尚未在当前工作区启用。请让用户在 Super Lemon 面板中启用后再使用记忆与自动化工具。'
  }
}

interface RestrictionTools {
  restrict(filter: { deny: readonly string[] }): () => void
  guard(guard: (execution: { name: string; agent?: DshAgent }) => string | undefined): () => void
}

interface RestrictableAgent extends DshAgent {
  ctx?: { tools?: RestrictionTools }
}

interface AgentRegistryFace {
  list(): readonly RestrictableAgent[]
}

interface ToolServiceFace extends RestrictionTools {}

export function registerWorkspaceToolGate(
  ctx: Context,
  memoryDir: string = DEFAULT_MEMORY_DIR,
): void {
  const service = (): { agents?: AgentRegistryFace; tools?: ToolServiceFace } => {
    try {
      return ctx as unknown as { agents?: AgentRegistryFace; tools?: ToolServiceFace }
    } catch {
      return {}
    }
  }

  try {
    const tools = service().tools
    if (tools === undefined) return
    ctx.effect(() => tools.guard((execution) => {
      if (!isLemonToolName(execution.name)) return undefined
      const registry = workspaceRegistryFromContext(ctx)
      if (isWorkspaceEnabledForAgent(execution.agent, memoryDir, registry)) return undefined
      return workspaceActivationDenial(execution.agent, memoryDir, registry)
    }))
  } catch (error) {
    ctx.logger?.warn?.('dsh-superlemon: 无法安装工作区工具守卫', error)
  }

  ctx.inject(['agents', 'tools'], (child) => {
    const agents = () => {
      try {
        return (child as unknown as { agents?: AgentRegistryFace }).agents
      } catch {
        return undefined
      }
    }
    const restrictions = new Map<RestrictableAgent, () => void>()

    const disposeRestriction = (agent: RestrictableAgent): void => {
      const dispose = restrictions.get(agent)
      if (dispose === undefined) return
      restrictions.delete(agent)
      try {
        dispose()
      } catch {
        // agent 作用域可能已销毁。
      }
    }

    const sync = (agent: RestrictableAgent): void => {
      if (isWorkspaceEnabledForAgent(agent, memoryDir, workspaceRegistryFromContext(ctx))) {
        disposeRestriction(agent)
        return
      }
      if (restrictions.has(agent)) return
      const tools = agent.ctx?.tools
      if (tools === undefined) return
      try {
        // deny 可提前命名尚未注册的工具；限制本身挂在 agent 作用域，卸载时随 agent 释放。
        restrictions.set(agent, tools.restrict({ deny: [...LEMON_TOOL_PREFIXES] }))
      } catch (error) {
        child.logger?.warn?.('dsh-superlemon: 无法隐藏未启用工作区的工具', error)
      }
    }

    const syncAll = (): void => {
      const registry = agents()
      if (registry === undefined) return
      for (const agent of registry.list()) sync(agent)
      for (const agent of [...restrictions.keys()]) {
        const stillLive = registry.list().includes(agent)
        if (!stillLive) disposeRestriction(agent)
      }
    }

    const bus = child as unknown as {
      on(event: 'agent/created', listener: (payload: { agent: RestrictableAgent }) => void): () => void
      on(event: 'agent/disposed', listener: (payload: { agent: RestrictableAgent }) => void): () => void
    }
    const offChange = onWorkspaceActivationChange(() => syncAll())

    child.effect(() => {
      syncAll()
      const offCreated = bus.on('agent/created', ({ agent }) => sync(agent))
      const offDisposed = bus.on('agent/disposed', ({ agent }) => disposeRestriction(agent))
      return () => {
        offCreated()
        offDisposed()
        offChange()
        for (const dispose of restrictions.values()) {
          try {
            dispose()
          } catch {
            // 忽略已释放的作用域。
          }
        }
        restrictions.clear()
      }
    })
  })
}

/** 面板/服务层可能把路径写成符号链接或相对形式，统一后再比较。 */
export function isSameWorkspace(left: string | undefined, right: string | undefined): boolean {
  if (left === undefined || right === undefined) return false
  return canonicalWorkspacePath(left) === canonicalWorkspacePath(right)
}
