/**
 * 脚本任务的 Remote 命名空间：把调度器包装成 Client 可调用的服务。
 *
 * 视图只读状态和执行动作；任务定义的创建/删除走 Service（与工具同一份实现），
 * 字段级修改仍然交给模型改文件。
 */

import type { Context } from '@deepseek-ai/cordis'
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

import { markRemoteMethods } from '../typert/mark-remote.ts'
import { readLedger } from './ledger.ts'
import { watchdogDirs } from './paths.ts'
import type { WatchdogControl } from './client.ts'
import type {
  WatchdogCheckReport,
  WatchdogCreateInput,
  WatchdogCreateResult,
  WatchdogDeleteResult,
  WatchdogHistoryResult,
  WatchdogJobRow,
  WatchdogLogsResult,
  WatchdogRunResult,
  WatchdogStatus,
  WatchdogStopResult,
} from '../../shared/watchdog.ts'

export class WatchdogRemoteService extends TypertRemoteService {
  private readonly watchdog: WatchdogControl

  constructor(ctx: Context, watchdog: WatchdogControl) {
    super(ctx, 'lemonWatchdog', { namespace: 'lemonWatchdog' })
    this.watchdog = watchdog
  }

  async status(): Promise<WatchdogStatus> {
    const status = await this.watchdog.status()
    // 停用工作区即使刚取消还在收尾，也不在任务面板里露出来。
    return {
      ...status,
      workspaces: status.workspaces.filter((item) => this.watchdog.isWorkspaceAllowed(item.workspace)),
      running: status.running.filter((item) => this.watchdog.isWorkspaceAllowed(item.workspace)),
    }
  }

  async jobs(): Promise<WatchdogJobRow[]> {
    return [...(await this.watchdog.list())]
  }

  async check(): Promise<WatchdogCheckReport> {
    return await this.watchdog.check()
  }

  async run(name: string, workspace: string): Promise<WatchdogRunResult> {
    return await this.watchdog.runManual(name, workspace)
  }

  async stop(name: string, workspace: string): Promise<WatchdogStopResult> {
    return await this.watchdog.stopJob(name, workspace)
  }

  async setEnabled(name: string, workspace: string, enabled: boolean): Promise<WatchdogJobRow> {
    return await this.watchdog.setJobEnabled(name, workspace, enabled)
  }

  async logs(name: string, workspace: string, lines: number): Promise<WatchdogLogsResult> {
    // SRC 方法参数不能带默认值（Typert 只接受纯标识符参数），兜底放在方法体里。
    const count = Number.isFinite(lines) ? Math.min(500, Math.max(1, Math.trunc(lines))) : 50
    return await this.watchdog.logsDetail(name, workspace, count)
  }

  async createJob(input: WatchdogCreateInput): Promise<WatchdogCreateResult> {
    return await this.watchdog.createJob(input)
  }

  async deleteJob(name: string, workspace: string): Promise<WatchdogDeleteResult> {
    return await this.watchdog.deleteJob(name, workspace)
  }

  async history(workspace: string, from: string, to: string): Promise<WatchdogHistoryResult> {
    if (!this.watchdog.isWorkspaceAllowed(workspace)) {
      throw new Error('WORKSPACE_DISABLED: 当前工作区未启用 Super Lemon，不能读取其中的脚本任务历史')
    }
    const end = Number.isFinite(Date.parse(to)) ? Date.parse(to) : Date.now()
    const start = Number.isFinite(Date.parse(from)) ? Date.parse(from) : end - 30 * 86_400_000
    const dirs = watchdogDirs(workspace)
    const entries = readLedger(dirs.runtime, start, end)
    return {
      runs: entries,
      oldest: entries.at(0)?.ts ?? null,
      total: entries.length,
    }
  }
}

markRemoteMethods(WatchdogRemoteService.prototype, [
  'status',
  'jobs',
  'check',
  'run',
  'stop',
  'logs',
  'setEnabled',
  'createJob',
  'deleteJob',
  'history',
])
