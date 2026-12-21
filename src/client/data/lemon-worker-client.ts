/**
 * Worker Remote 的客户端包装：解包 RemoteResult，组件只拿数据或错误。
 */

import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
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
import { unwrapRemote } from './lemon-memory-remote.ts'

export interface WorkerRemote {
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

export interface WorkerClient {
  status(): Promise<WorkerStatus>
  presets(): Promise<WorkerAgentPresetOption[]>
  jobs(): Promise<WorkerRow[]>
  check(): Promise<WorkerCheckReport>
  run(name: string, workspace: string, task?: string): Promise<WorkerRunResult>
  stop(name: string, workspace: string): Promise<WorkerStopResult>
  runs(name: string, workspace: string, limit?: number): Promise<WorkerRunsResult>
  process(name: string, workspace: string, runId: string): Promise<WorkerProcessResult>
  definition(name: string, workspace: string): Promise<WorkerDefinitionResult>
  avatar(name: string, workspace: string): Promise<WorkerAvatarResult>
  uploadAvatar(name: string, workspace: string, dataUrl: string): Promise<WorkerRow>
  resetAvatar(name: string, workspace: string): Promise<WorkerRow>
  update(name: string, workspace: string, patch: WorkerConfigPatch): Promise<WorkerRow>
  remove(name: string, workspace: string): Promise<WorkerDeleteResult>
}

/** 服务不可用时的统一提示（未启用 worker 或宿主未重启）。 */
const UNAVAILABLE = 'Worker 服务不可用：确认插件已重启，并且配置里 worker.enabled 是打开的。'

export function createWorkerClient(
  getRemote: () => WorkerRemote | undefined,
): WorkerClient {
  const remote = (): WorkerRemote => {
    const current = getRemote()
    if (current === undefined) throw new Error(UNAVAILABLE)
    return current
  }
  return {
    status: () => unwrapRemote(remote().status()),
    presets: () => unwrapRemote(remote().presets()),
    jobs: () => unwrapRemote(remote().jobs()),
    check: () => unwrapRemote(remote().check()),
    run: (name, workspace, task = '') => unwrapRemote(remote().run(name, workspace, task)),
    stop: (name, workspace) => unwrapRemote(remote().stop(name, workspace)),
    runs: (name, workspace, limit = 20) => unwrapRemote(remote().runs(name, workspace, limit)),
    process: (name, workspace, runId) => unwrapRemote(remote().process(name, workspace, runId)),
    definition: (name, workspace) => unwrapRemote(remote().definition(name, workspace)),
    avatar: (name, workspace) => unwrapRemote(remote().avatar(name, workspace)),
    uploadAvatar: (name, workspace, dataUrl) => unwrapRemote(remote().uploadAvatar(name, workspace, dataUrl)),
    resetAvatar: (name, workspace) => unwrapRemote(remote().resetAvatar(name, workspace)),
    update: (name, workspace, patch) => unwrapRemote(remote().update(name, workspace, patch)),
    // 本地方法可以叫 remove；wire 方法必须是 removeWorker，避开网关保留名。
    remove: (name, workspace) => unwrapRemote(remote().removeWorker(name, workspace)),
  }
}
