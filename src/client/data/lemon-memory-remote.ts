/**
 * LemonMemory 的 Remote contribution。
 *
 * DSH 正常流程由 Typert 生成 descriptors；这里手写同一形状的
 * `src-json` descriptor，让 Client 侧可以直接使用
 * `ctx.remote.lemonMemory`，而不引入代码生成步骤。
 */

import type {} from '@deepseek-ai/dsh-api-gateway/client'
import type {
  InvocationDescriptor,
  InvocationParameterDescriptor,
  RemoteResult,
  TypertCodec,
  TypertRemoteContribution,
} from '@deepseek-ai/dsh-typert-protocol'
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
  LemonRecordAppendInput,
  LemonRecordCreateInput,
  LemonRecordEditInput,
  LemonRecordEntryRemoveInput,
  LemonRecordMutation,
  LemonRecordRemoveInput,
  LemonRecordSessionInput,
  LemonOpenLoopCreateInput,
  LemonOpenLoopMoveInput,
  LemonOpenLoopRemoveInput,
  LemonOpenLoopReviewInput,
  LemonOpenLoopUpdateInput,
  LemonUserConfirmInput,
  LemonUserCreateInput,
  LemonUserExpireInput,
  LemonUserSourceInput,
  LemonUserUpdateInput,
  LemonTokenDebugResult,
} from '../../shared/memory.ts'
import type { LemonRetrievalRun } from '../../shared/retrieval.ts'
import type { LemonWorkspaceActivationResult } from '../../shared/workspace-activation.ts'
import type { DshModelCatalog } from '../../shared/model-catalog.ts'
import type {
  LemonMemoryContextSettings,
  LemonMemorySaveStaticResult,
  LemonMemorySettings,
  LemonMemoryStaticSettings,
} from '../../shared/settings.ts'

const NAMESPACE = 'lemonMemory'
const PACKAGE = 'dsh-superlemon'

/**
 * 手写的 JSON identity codec。
 *
 * `$mount` 要求 Client 侧 descriptor 带 strict codec；这里不引入代码生成，
 * 用 identity schema 让 JSON 值原样通过，Host 侧仍走 SRC-json。
 */
function jsonCodec(typeSymbol: string): TypertCodec {
  return {
    mode: 'strict',
    typeSymbol,
    create: () => ({ parse: (value: unknown) => value }),
  }
}

function parameter(name: string, optional = false): InvocationParameterDescriptor {
  return {
    name,
    wire: name,
    source: 'json',
    codec: jsonCodec(`${PACKAGE}:${name}`),
    ...(optional ? { acceptsUndefined: true as const } : {}),
  }
}

function descriptor(
  method: string,
  parameters: readonly InvocationParameterDescriptor[],
): InvocationDescriptor {
  return {
    id: `${PACKAGE}:${NAMESPACE}:${method}`,
    service: NAMESPACE,
    namespace: NAMESPACE,
    method,
    invocation: { kind: 'direct' },
    parameters,
    result: jsonCodec(`${PACKAGE}:${method}:result`),
  }
}

export const LEMON_MEMORY_DESCRIPTORS: readonly InvocationDescriptor[] = [
    descriptor('getSettings', []),
    descriptor('saveContext', [parameter('context')]),
    descriptor('saveStatic', [parameter('input')]),
    descriptor('status', [parameter('workspaceId', true)]),
    descriptor('workspaces', []),
    descriptor('workspaceForSession', [parameter('sessionId')]),
    descriptor('setWorkspaceActivation', [parameter('workspaceId'), parameter('enabled')]),
    descriptor('tokenDebug', [parameter('sessionId')]),
    descriptor('retrievalStatus', []),
    descriptor('retrievalRuns', []),
    descriptor('modelCatalog', []),
    descriptor('catalog', [parameter('workspaceId', true)]),
    descriptor('searchEntries', [parameter('input'), parameter('workspaceId', true)]),
    descriptor('read', [parameter('path'), parameter('workspaceId', true)]),
    descriptor('update', [
      parameter('path'),
      parameter('version'),
      parameter('patch'),
      parameter('workspaceId', true),
    ]),
    descriptor('removeEntry', [
      parameter('path'),
      parameter('version'),
      parameter('workspaceId', true),
    ]),
    descriptor('createRecord', [parameter('input'), parameter('workspaceId', true)]),
    descriptor('appendRecord', [parameter('input'), parameter('workspaceId', true)]),
    descriptor('editRecord', [parameter('input'), parameter('workspaceId', true)]),
    descriptor('linkRecord', [parameter('input'), parameter('workspaceId', true)]),
    descriptor('unlinkRecord', [parameter('input'), parameter('workspaceId', true)]),
    descriptor('removeRecord', [parameter('input'), parameter('workspaceId', true)]),
    descriptor('removeRecordEntry', [parameter('input'), parameter('workspaceId', true)]),
    descriptor('createOpenLoop', [parameter('input'), parameter('workspaceId', true)]),
    descriptor('updateOpenLoop', [parameter('input'), parameter('workspaceId', true)]),
    descriptor('reviewOpenLoop', [parameter('input'), parameter('workspaceId', true)]),
    descriptor('removeOpenLoop', [parameter('input'), parameter('workspaceId', true)]),
    descriptor('moveOpenLoop', [parameter('input'), parameter('workspaceId', true)]),
    descriptor('createUserCognition', [parameter('input'), parameter('workspaceId', true)]),
    descriptor('updateUserCognition', [parameter('input'), parameter('workspaceId', true)]),
    descriptor('addUserSource', [parameter('input'), parameter('workspaceId', true)]),
    descriptor('confirmUserPattern', [parameter('input'), parameter('workspaceId', true)]),
    descriptor('expireUserCognition', [parameter('input'), parameter('workspaceId', true)]),
  ]

export const LEMON_MEMORY_CONTRIBUTION: TypertRemoteContribution = {
  package: PACKAGE,
  descriptors: LEMON_MEMORY_DESCRIPTORS,
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceMap {
    lemonMemory: {
      getSettings(): Promise<RemoteResult<LemonMemorySettings>>
      saveContext(context: LemonMemoryContextSettings): Promise<RemoteResult<LemonMemoryContextSettings>>
      saveStatic(input: LemonMemoryStaticSettings): Promise<RemoteResult<LemonMemorySaveStaticResult>>
      status(workspaceId?: string): Promise<RemoteResult<LemonMemoryStatus>>
      workspaces(): Promise<RemoteResult<LemonMemoryWorkspaceOverview[]>>
      workspaceForSession(sessionId: string): Promise<RemoteResult<LemonSessionWorkspaceResult>>
      setWorkspaceActivation(
        workspaceId: string,
        enabled: boolean,
      ): Promise<RemoteResult<LemonWorkspaceActivationResult>>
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
      createRecord(
        input: LemonRecordCreateInput,
        workspaceId?: string,
      ): Promise<RemoteResult<LemonRecordMutation>>
      appendRecord(
        input: LemonRecordAppendInput,
        workspaceId?: string,
      ): Promise<RemoteResult<LemonRecordMutation>>
      editRecord(
        input: LemonRecordEditInput,
        workspaceId?: string,
      ): Promise<RemoteResult<LemonRecordMutation>>
      linkRecord(
        input: LemonRecordSessionInput,
        workspaceId?: string,
      ): Promise<RemoteResult<LemonRecordMutation>>
      unlinkRecord(
        input: LemonRecordSessionInput,
        workspaceId?: string,
      ): Promise<RemoteResult<LemonRecordMutation>>
      removeRecord(
        input: LemonRecordRemoveInput,
        workspaceId?: string,
      ): Promise<RemoteResult<LemonMemoryRemoveResult>>
      removeRecordEntry(
        input: LemonRecordEntryRemoveInput,
        workspaceId?: string,
      ): Promise<RemoteResult<LemonRecordMutation>>
      createOpenLoop(
        input: LemonOpenLoopCreateInput,
        workspaceId?: string,
      ): Promise<RemoteResult<LemonMemoryEntryDetail>>
      updateOpenLoop(
        input: LemonOpenLoopUpdateInput,
        workspaceId?: string,
      ): Promise<RemoteResult<LemonMemoryEntryDetail>>
      reviewOpenLoop(
        input: LemonOpenLoopReviewInput,
        workspaceId?: string,
      ): Promise<RemoteResult<LemonMemoryEntryDetail>>
      removeOpenLoop(
        input: LemonOpenLoopRemoveInput,
        workspaceId?: string,
      ): Promise<RemoteResult<LemonMemoryRemoveResult>>
      moveOpenLoop(
        input: LemonOpenLoopMoveInput,
        workspaceId?: string,
      ): Promise<RemoteResult<LemonMemoryEntryDetail>>
      createUserCognition(
        input: LemonUserCreateInput,
        workspaceId?: string,
      ): Promise<RemoteResult<LemonMemoryEntryDetail>>
      updateUserCognition(
        input: LemonUserUpdateInput,
        workspaceId?: string,
      ): Promise<RemoteResult<LemonMemoryEntryDetail>>
      addUserSource(
        input: LemonUserSourceInput,
        workspaceId?: string,
      ): Promise<RemoteResult<LemonMemoryEntryDetail>>
      confirmUserPattern(
        input: LemonUserConfirmInput,
        workspaceId?: string,
      ): Promise<RemoteResult<LemonMemoryEntryDetail>>
      expireUserCognition(
        input: LemonUserExpireInput,
        workspaceId?: string,
      ): Promise<RemoteResult<LemonMemoryEntryDetail>>
    }
  }
}

/** 把 RemoteResult 解包成普通值；失败时抛出 RemoteError。 */
export async function unwrapRemote<T>(result: Promise<RemoteResult<T>>): Promise<T> {
  const settled = await result
  if (settled.ok) return settled.value
  throw settled.error
}
