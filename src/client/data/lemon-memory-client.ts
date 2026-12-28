/**
 * LemonMemory Remote 的客户端包装。
 *
 * Remote 返回的是 RemoteResult；这里统一解包成普通 Promise，
 * 组件和 hooks 只关心数据或错误，不关心 wire 形态。
 *
 * `withWorkspace(id)` 返回一个绑定了 workspaceId 的新 client；
 * 面板切换工作区时换 client，所有读写自动带上同一个 id。
 */

import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { LemonRetrievalRun } from '../../shared/retrieval.ts'
import type { LemonWorkspaceActivationResult } from '../../shared/workspace-activation.ts'
import type { DshModelCatalog } from '../../shared/model-catalog.ts'
import type {
  LemonMemoryEntryDetail,
  LemonMemoryRemoveResult,
  LemonMemoryCatalog,
  LemonMemoryStatus,
  LemonMemorySearchInput,
  LemonMemorySearchResult,
  LemonMemoryUpdatePatch,
  LemonMemoryWorkspaceOverview,
  LemonSessionWorkspaceResult,
  LemonOpenLoopRemoveInput,
  LemonOpenLoopUpdateInput,
  LemonRecordAppendInput,
  LemonRecordEditInput,
  LemonRecordEntryRemoveInput,
  LemonRecordMutation,
  LemonRecordRemoveInput,
  LemonUserUpdateInput,
  LemonTokenDebugResult,
} from '../../shared/memory.ts'
import { isRetrievalEnabled } from '../../shared/settings.ts'
import type {
  LemonMemoryContextSettings,
  LemonMemorySaveStaticResult,
  LemonMemorySettings,
  LemonMemoryStaticSettings,
} from '../../shared/settings.ts'
import { unwrapRemote } from './lemon-memory-remote.ts'
import { setTokenDebugVisible } from '../token-debug/visibility.ts'
import { setRetrievalCardVisible } from '../retrieval/visibility.ts'
import { setMemoryActivityVisible } from '../conversation/visibility.ts'

/** 所有检索专属界面都由「对话检索」总开关兜底；关闭时即使旧配置里子开关为 true 也不显示。 */
function syncContextVisibility(context: LemonMemoryContextSettings): void {
  const retrievalEnabled = isRetrievalEnabled(context)
  setTokenDebugVisible(retrievalEnabled && context.showTokenDebug === true)
  setRetrievalCardVisible(retrievalEnabled && context.retrieval?.showCard === true)
  setMemoryActivityVisible(context.showMemoryActivity !== false)
}

export interface LemonMemoryClient {
  /** 返回绑定到指定工作区的 client；undefined 表示用宿主默认选择。 */
  withWorkspace(workspaceId: string | undefined): LemonMemoryClient
  getSettings(): Promise<LemonMemorySettings>
  saveContext(context: LemonMemoryContextSettings): Promise<LemonMemoryContextSettings>
  saveStatic(input: LemonMemoryStaticSettings): Promise<LemonMemorySaveStaticResult>
  workspaces(): Promise<LemonMemoryWorkspaceOverview[]>
  workspaceForSession(sessionId: string): Promise<LemonSessionWorkspaceResult>
  status(): Promise<LemonMemoryStatus>
  setWorkspaceActivation(workspaceId: string, enabled: boolean): Promise<LemonWorkspaceActivationResult>
  tokenDebug(sessionId: string): Promise<LemonTokenDebugResult | null>
  retrievalStatus(): Promise<LemonRetrievalRun | null>
  retrievalRuns(): Promise<LemonRetrievalRun[]>
  modelCatalog(): Promise<DshModelCatalog>
  catalog(): Promise<LemonMemoryCatalog>
  searchEntries(input: LemonMemorySearchInput): Promise<LemonMemorySearchResult>
  read(path: string): Promise<LemonMemoryEntryDetail>
  update(path: string, version: string, patch: LemonMemoryUpdatePatch): Promise<LemonMemoryEntryDetail>
  removeEntry(path: string, version: string): Promise<LemonMemoryRemoveResult>
  editRecord(input: LemonRecordEditInput): Promise<LemonRecordMutation>
  appendRecord(input: LemonRecordAppendInput): Promise<LemonRecordMutation>
  removeRecordEntry(input: LemonRecordEntryRemoveInput): Promise<LemonRecordMutation>
  removeRecord(input: LemonRecordRemoveInput): Promise<LemonMemoryRemoveResult>
  removeOpenLoop(input: LemonOpenLoopRemoveInput): Promise<LemonMemoryRemoveResult>
  updateOpenLoop(input: LemonOpenLoopUpdateInput): Promise<LemonMemoryEntryDetail>
  updateUserCognition(input: LemonUserUpdateInput): Promise<LemonMemoryEntryDetail>
}

/** 只依赖读写方法，方便测试时替换成假实现。 */
export interface LemonMemoryRemote {
  getSettings(): Promise<RemoteResult<LemonMemorySettings>>
  saveContext(
    context: LemonMemoryContextSettings,
  ): Promise<RemoteResult<LemonMemoryContextSettings>>
  saveStatic(input: LemonMemoryStaticSettings): Promise<RemoteResult<LemonMemorySaveStaticResult>>
  workspaces(): Promise<RemoteResult<LemonMemoryWorkspaceOverview[]>>
  workspaceForSession(sessionId: string): Promise<RemoteResult<LemonSessionWorkspaceResult>>
  setWorkspaceActivation(
    workspaceId: string,
    enabled: boolean,
  ): Promise<RemoteResult<LemonWorkspaceActivationResult>>
  status(workspaceId?: string): Promise<RemoteResult<LemonMemoryStatus>>
  tokenDebug(sessionId: string): Promise<RemoteResult<LemonTokenDebugResult | null>>
  retrievalStatus(): Promise<RemoteResult<LemonRetrievalRun | null>>
  retrievalRuns(): Promise<RemoteResult<LemonRetrievalRun[]>>
  modelCatalog(): Promise<RemoteResult<DshModelCatalog>>
  catalog(workspaceId?: string): Promise<RemoteResult<LemonMemoryCatalog>>
  searchEntries(
    input: LemonMemorySearchInput,
    workspaceId?: string,
  ): Promise<RemoteResult<LemonMemorySearchResult>>
  read(
    path: string,
    workspaceId?: string,
  ): Promise<RemoteResult<LemonMemoryEntryDetail>>
  update(
    path: string,
    version: string,
    patch: LemonMemoryUpdatePatch,
    workspaceId?: string,
  ): Promise<RemoteResult<LemonMemoryEntryDetail>>
  removeEntry(
    path: string,
    version: string,
    workspaceId?: string,
  ): Promise<RemoteResult<LemonMemoryRemoveResult>>
  editRecord(input: LemonRecordEditInput, workspaceId?: string): Promise<RemoteResult<LemonRecordMutation>>
  appendRecord(
    input: LemonRecordAppendInput,
    workspaceId?: string,
  ): Promise<RemoteResult<LemonRecordMutation>>
  removeRecordEntry(
    input: LemonRecordEntryRemoveInput,
    workspaceId?: string,
  ): Promise<RemoteResult<LemonRecordMutation>>
  removeRecord(
    input: LemonRecordRemoveInput,
    workspaceId?: string,
  ): Promise<RemoteResult<LemonMemoryRemoveResult>>
  removeOpenLoop(
    input: LemonOpenLoopRemoveInput,
    workspaceId?: string,
  ): Promise<RemoteResult<LemonMemoryRemoveResult>>
  updateOpenLoop(
    input: LemonOpenLoopUpdateInput,
    workspaceId?: string,
  ): Promise<RemoteResult<LemonMemoryEntryDetail>>
  updateUserCognition(
    input: LemonUserUpdateInput,
    workspaceId?: string,
  ): Promise<RemoteResult<LemonMemoryEntryDetail>>
}

export function createLemonMemoryClient(
  getRemote: () => LemonMemoryRemote | undefined,
  getWorkspaceId: () => string | undefined = () => undefined,
): LemonMemoryClient {
  const requireRemote = (): LemonMemoryRemote => {
    const remote = getRemote()
    if (!remote) throw new Error('lemonMemory Remote 尚未挂载')
    return remote
  }

  return {
    withWorkspace: (workspaceId) => createLemonMemoryClient(getRemote, () => workspaceId),
    // 用 async 包一层
    getSettings: async () => {
      const settings = await unwrapRemote(requireRemote().getSettings())
      syncContextVisibility(settings.context)
      return settings
    },
    saveContext: async (context) => {
      const next = await unwrapRemote(requireRemote().saveContext(context))
      syncContextVisibility(next)
      return next
    },
    saveStatic: async (input) => unwrapRemote(requireRemote().saveStatic(input)),
    workspaces: async () => unwrapRemote(requireRemote().workspaces()),
    workspaceForSession: async (sessionId) =>
      unwrapRemote(requireRemote().workspaceForSession(sessionId)),
    setWorkspaceActivation: async (workspaceId, enabled) =>
      unwrapRemote(requireRemote().setWorkspaceActivation(workspaceId, enabled)),
    // 用 async 包一层：remote 未挂载时抛错会变成 rejected promise，而不是同步异常。
    status: async () => unwrapRemote(requireRemote().status(getWorkspaceId())),
    tokenDebug: async (sessionId) => unwrapRemote(requireRemote().tokenDebug(sessionId)),
    retrievalStatus: async () => unwrapRemote(requireRemote().retrievalStatus()),
    retrievalRuns: async () => unwrapRemote(requireRemote().retrievalRuns()),
    modelCatalog: async () => unwrapRemote(requireRemote().modelCatalog()),
    catalog: async () => unwrapRemote(requireRemote().catalog(getWorkspaceId())),
    searchEntries: async (input) =>
      unwrapRemote(requireRemote().searchEntries(input, getWorkspaceId())),
    read: async (path) => unwrapRemote(requireRemote().read(path, getWorkspaceId())),
    update: async (path, version, patch) =>
      unwrapRemote(requireRemote().update(path, version, patch, getWorkspaceId())),
    removeEntry: async (path, version) =>
      unwrapRemote(requireRemote().removeEntry(path, version, getWorkspaceId())),
    editRecord: async (input) =>
      unwrapRemote(requireRemote().editRecord(input, getWorkspaceId())),
    appendRecord: async (input) =>
      unwrapRemote(requireRemote().appendRecord(input, getWorkspaceId())),
    removeRecordEntry: async (input) =>
      unwrapRemote(requireRemote().removeRecordEntry(input, getWorkspaceId())),
    removeRecord: async (input) =>
      unwrapRemote(requireRemote().removeRecord(input, getWorkspaceId())),
    removeOpenLoop: async (input) =>
      unwrapRemote(requireRemote().removeOpenLoop(input, getWorkspaceId())),
    updateOpenLoop: async (input) =>
      unwrapRemote(requireRemote().updateOpenLoop(input, getWorkspaceId())),
    updateUserCognition: async (input) =>
      unwrapRemote(requireRemote().updateUserCognition(input, getWorkspaceId())),
  }
}
