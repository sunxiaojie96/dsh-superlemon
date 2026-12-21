/**
 * Worker 的 Remote 命名空间：把调度器包装成 Client 可调用的服务。
 *
 * 只读状态 + 运行记录 + 动作（手动运行、编辑配置、删除）；Worker 的
 * 创建仍然交给模型调 lemon_work_worker_create。
 */

import type { Context } from '@deepseek-ai/cordis'
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

import { markRemoteMethods } from '../typert/mark-remote.ts'
import type { WorkerService } from './service.ts'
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

export class WorkerRemoteService extends TypertRemoteService {
  private readonly worker: WorkerService

  constructor(ctx: Context, worker: WorkerService) {
    super(ctx, 'lemonWorker', { namespace: 'lemonWorker' })
    this.worker = worker
  }

  async status(): Promise<WorkerStatus> {
    return this.worker.status()
  }

  async presets(): Promise<WorkerAgentPresetOption[]> {
    return this.worker.presets()
  }

  async jobs(): Promise<WorkerRow[]> {
    return [...this.worker.list()]
  }

  async check(): Promise<WorkerCheckReport> {
    return this.worker.check()
  }

  async run(name: string, workspace: string, task: string): Promise<WorkerRunResult> {
    return this.worker.run(name, workspace, task)
  }

  async stop(name: string, workspace: string): Promise<WorkerStopResult> {
    return await this.worker.stopRun(name, workspace)
  }

  async runs(name: string, workspace: string, limit: number): Promise<WorkerRunsResult> {
    // SRC 方法参数不能带默认值（Typert 只接受纯标识符参数），兜底放在方法体里。
    const count = Number.isFinite(limit) ? Math.min(100, Math.max(1, Math.trunc(limit))) : 20
    return this.worker.runs(name, workspace, count)
  }

  async process(name: string, workspace: string, runId: string): Promise<WorkerProcessResult> {
    return this.worker.process(name, workspace, runId)
  }

  async definition(name: string, workspace: string): Promise<WorkerDefinitionResult> {
    return this.worker.definition(name, workspace)
  }

  async avatar(name: string, workspace: string): Promise<WorkerAvatarResult> {
    return this.worker.avatar(name, workspace)
  }

  async uploadAvatar(name: string, workspace: string, dataUrl: string): Promise<WorkerRow> {
    return this.worker.uploadAvatar(name, workspace, dataUrl)
  }

  async resetAvatar(name: string, workspace: string): Promise<WorkerRow> {
    return this.worker.resetAvatar(name, workspace)
  }

  async update(name: string, workspace: string, patch: WorkerConfigPatch): Promise<WorkerRow> {
    return this.worker.update(name, patch, workspace)
  }

  // 不能叫 remove：RemoteNamespaceService.prototype.remove 是网关保留方法，
  // 同名 descriptor 会让 $mount 拒绝整个 dsh-superlemon contribution。
  async removeWorker(name: string, workspace: string): Promise<WorkerDeleteResult> {
    return this.worker.remove(name, workspace)
  }
}

markRemoteMethods(WorkerRemoteService.prototype, [
  'status',
  'presets',
  'jobs',
  'check',
  'run',
  'stop',
  'runs',
  'process',
  'definition',
  'avatar',
  'uploadAvatar',
  'resetAvatar',
  'update',
  'removeWorker',
])
