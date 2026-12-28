import { realpathSync } from 'node:fs'
import { basename, resolve } from 'node:path'

/**
 * DSH 0.4 起工作区只保存环境引用，不再直接带目录。这里把新旧注册表统一成
 * “目录是空间身份”的只读视图：旧测试和旧数据里的 path 仍可直接使用。
 * 不缓存结果，注册表变更、别名删除和目录缺失都能在下一次读取时反映出来。
 */
export interface WorkspaceRecordLike {
  id: string
  title?: string
  path?: string
  defaultEnvironmentId?: string
}

export interface WorkspaceEnvironmentStoreLike {
  mainDirectory(environmentId: string): string
}

export interface WorkspaceRegistryLike {
  list(): readonly WorkspaceRecordLike[]
  get?(id: string): WorkspaceRecordLike | undefined
  resolveByPath?(path: string): Promise<WorkspaceRecordLike | undefined> | WorkspaceRecordLike | undefined
  findByMainDirectory?(path: string): Promise<readonly WorkspaceRecordLike[]> | readonly WorkspaceRecordLike[]
  resolveBySession?(sessionId: string): WorkspaceRecordLike | undefined
  environments?: WorkspaceEnvironmentStoreLike
}

/** 同一目录可以对应多个工作区记录，但只形成一个记忆与自动化空间。 */
export interface WorkspaceDirectorySpace {
  /** 注册表中按顺序第一个工作区记录，只用于展示与面板选中项。 */
  id: string
  title: string
  /** 规范化目录，所有持久化状态、记忆目录和调度键都用它。 */
  path: string
  /** 指向该目录的全部工作区记录 id，顺序与注册表一致。 */
  workspaceIds: readonly string[]
}

export type SessionWorkspaceResolution =
  | { status: 'resolved'; sessionId: string; workspaceId: string; path: string }
  | { status: 'unowned' }
  | { status: 'unsupported' }
  | { status: 'unavailable'; sessionId: string; workspaceId: string; reason: string }

export function canonicalWorkspacePath(path: string): string {
  const absolute = resolve(path)
  try {
    return realpathSync(absolute)
  } catch {
    return absolute
  }
}

/** 从插件上下文读取工作区注册表；服务尚未挂载时返回 undefined。 */
export function workspaceRegistryFromContext(ctx: unknown): WorkspaceRegistryLike | undefined {
  try {
    const get = (ctx as { get?: (name: string) => unknown } | undefined)?.get
    if (typeof get !== 'function') return undefined
    const registry = get.call(ctx, 'workspaceRegistry') as Partial<WorkspaceRegistryLike> | undefined
    return registry !== undefined && registry !== null && typeof registry.list === 'function'
      ? registry as WorkspaceRegistryLike
      : undefined
  } catch {
    return undefined
  }
}

export function workspaceTitle(record: WorkspaceRecordLike, path: string): string {
  return record.title?.trim() || basename(path) || path
}

/**
 * 只解析指定工作区自己的主目录。存在记录但目录不可解析时返回 undefined，
 * 调用方必须按“空间不可用”处理，不能退回进程 cwd 或猜测相邻目录。
 */
export function workspaceDirectoryOf(
  record: WorkspaceRecordLike,
  environments?: WorkspaceEnvironmentStoreLike,
): string | undefined {
  if (typeof record.path === 'string' && record.path.length > 0) {
    return canonicalWorkspacePath(record.path)
  }
  if (typeof record.defaultEnvironmentId !== 'string' || record.defaultEnvironmentId.length === 0) {
    return undefined
  }
  const store = environments
  if (store === undefined || typeof store.mainDirectory !== 'function') return undefined
  try {
    const path = store.mainDirectory(record.defaultEnvironmentId)
    return typeof path === 'string' && path.length > 0 ? canonicalWorkspacePath(path) : undefined
  } catch {
    return undefined
  }
}

export function listWorkspaceSpaces(registry: WorkspaceRegistryLike | undefined): WorkspaceDirectorySpace[] {
  if (registry === undefined || typeof registry.list !== 'function') return []
  const byPath = new Map<string, { id: string; title: string; path: string; workspaceIds: string[] }>()
  for (const record of registry.list()) {
    if (record === null || typeof record !== 'object' || typeof record.id !== 'string') continue
    const path = workspaceDirectoryOf(record, registry.environments)
    if (path === undefined) continue
    const existing = byPath.get(path)
    if (existing !== undefined) {
      existing.workspaceIds.push(record.id)
      continue
    }
    byPath.set(path, {
      id: record.id,
      title: workspaceTitle(record, path),
      path,
      workspaceIds: [record.id],
    })
  }
  return [...byPath.values()]
}

export function findWorkspaceRecord(
  registry: WorkspaceRegistryLike | undefined,
  workspaceId: string,
): WorkspaceRecordLike | undefined {
  if (registry === undefined) return undefined
  if (typeof registry.get === 'function') {
    const record = registry.get(workspaceId)
    if (record !== undefined) return record
  }
  return registry.list().find((record) => record.id === workspaceId)
}

/**
 * 通过任一工作区别名找到共享目录，再返回该目录的代表信息。
 * 不存在的 id 与存在但无法解析目录的 id 都返回 undefined。
 */
export function findWorkspaceSpace(
  registry: WorkspaceRegistryLike | undefined,
  workspaceId: string,
): WorkspaceDirectorySpace | undefined {
  if (registry === undefined) return undefined
  const spaces = listWorkspaceSpaces(registry)
  return spaces.find((space) => space.workspaceIds.includes(workspaceId))
}

/**
 * 普通 Agent 的工作区归属只看它所属会话；cwd 只作为没有会话归属时的回退，
 * 不参与空间解析。旧注册表没有 resolveBySession 时明确标记 unsupported。
 */
export function resolveSessionWorkspace(
  registry: WorkspaceRegistryLike | undefined,
  sessionId: string | undefined,
): SessionWorkspaceResolution {
  if (registry === undefined || typeof registry.resolveBySession !== 'function') {
    return { status: 'unsupported' }
  }
  if (sessionId === undefined || sessionId.length === 0) return { status: 'unowned' }
  let owner: WorkspaceRecordLike | undefined
  try {
    owner = registry.resolveBySession(sessionId)
  } catch {
    return { status: 'unavailable', sessionId, workspaceId: '', reason: '会话工作区归属解析失败' }
  }
  if (owner === undefined) return { status: 'unowned' }
  const path = workspaceDirectoryOf(owner, registry.environments)
  if (path === undefined) {
    return {
      status: 'unavailable',
      sessionId,
      workspaceId: owner.id,
      reason: `工作区 ${owner.id} 的主目录不可用`,
    }
  }
  return { status: 'resolved', sessionId, workspaceId: owner.id, path }
}
