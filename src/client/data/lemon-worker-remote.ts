/**
 * Worker 面板的 Remote contribution（命名空间 lemonWorker）。
 *
 * 手写 src-json descriptor，与 lemonMemory / lemonWatchdog 同一份
 * contribution 挂载；面板通过 `ctx.remote.lemonWorker` 读写真实 Worker。
 */

import type {} from '@deepseek-ai/dsh-api-gateway/client'
import type {
  InvocationDescriptor,
  InvocationParameterDescriptor,
  RemoteResult,
  TypertCodec,
} from '@deepseek-ai/dsh-typert-protocol'
import type {
  WorkerAgentPresetOption,
  WorkerAvatarResult,
  WorkerCheckReport,
  WorkerConfigPatch,
  WorkerDefinitionResult,
  WorkerDeleteResult,
  WorkerProcessResult,
  WorkerRow,
  WorkerRunResult,
  WorkerRunsResult,
  WorkerStatus,
  WorkerStopResult,
} from '../../shared/worker.ts'

const NAMESPACE = 'lemonWorker'
const PACKAGE = 'dsh-superlemon'

function jsonCodec(typeSymbol: string): TypertCodec {
  return {
    mode: 'strict',
    typeSymbol,
    create: () => ({ parse: (value: unknown) => value }),
  }
}

function parameter(name: string): InvocationParameterDescriptor {
  return {
    name,
    wire: name,
    source: 'json',
    codec: jsonCodec(`${PACKAGE}:worker:${name}`),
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
    result: jsonCodec(`${PACKAGE}:${NAMESPACE}:${method}:result`),
  }
}

export const LEMON_WORKER_DESCRIPTORS: readonly InvocationDescriptor[] = [
  descriptor('status', []),
  descriptor('presets', []),
  descriptor('jobs', []),
  descriptor('check', []),
  descriptor('run', [parameter('name'), parameter('workspace'), parameter('task')]),
  descriptor('stop', [parameter('name'), parameter('workspace')]),
  descriptor('runs', [parameter('name'), parameter('workspace'), parameter('limit')]),
  descriptor('process', [parameter('name'), parameter('workspace'), parameter('runId')]),
  descriptor('definition', [parameter('name'), parameter('workspace')]),
  descriptor('avatar', [parameter('name'), parameter('workspace')]),
  descriptor('uploadAvatar', [parameter('name'), parameter('workspace'), parameter('dataUrl')]),
  descriptor('resetAvatar', [parameter('name'), parameter('workspace')]),
  descriptor('update', [parameter('name'), parameter('workspace'), parameter('patch')]),
  // 不能叫 remove：RemoteNamespaceService.prototype.remove 是网关保留方法。
  descriptor('removeWorker', [parameter('name'), parameter('workspace')]),
]

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceMap {
    lemonWorker: {
      status(): Promise<RemoteResult<WorkerStatus>>
      presets(): Promise<RemoteResult<WorkerAgentPresetOption[]>>
      jobs(): Promise<RemoteResult<WorkerRow[]>>
      check(): Promise<RemoteResult<WorkerCheckReport>>
      run(name: string, workspace: string, task: string): Promise<RemoteResult<WorkerRunResult>>
      stop(name: string, workspace: string): Promise<RemoteResult<WorkerStopResult>>
      runs(name: string, workspace: string, limit: number): Promise<RemoteResult<WorkerRunsResult>>
      process(name: string, workspace: string, runId: string): Promise<RemoteResult<WorkerProcessResult>>
      definition(name: string, workspace: string): Promise<RemoteResult<WorkerDefinitionResult>>
      avatar(name: string, workspace: string): Promise<RemoteResult<WorkerAvatarResult>>
      uploadAvatar(name: string, workspace: string, dataUrl: string): Promise<RemoteResult<WorkerRow>>
      resetAvatar(name: string, workspace: string): Promise<RemoteResult<WorkerRow>>
      update(name: string, workspace: string, patch: WorkerConfigPatch): Promise<RemoteResult<WorkerRow>>
      removeWorker(name: string, workspace: string): Promise<RemoteResult<WorkerDeleteResult>>
    }
  }
}
