/**
 * 脚本任务 Remote 的客户端包装：解包 RemoteResult，组件只拿数据或错误。
 */

import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type {
  WatchdogCheckReport,
  WatchdogCreateInput,
  WatchdogCreateResult,
  WatchdogDeleteResult,
  WatchdogHistoryResult,
  WatchdogJobRow,
  WatchdogLogsResult,
  WatchdogRunResult,
  WatchdogStopResult,
  WatchdogStatus,
} from '../../shared/watchdog.ts'
import { unwrapRemote } from './lemon-memory-remote.ts'

export interface WatchdogRemote {
  status(): Promise<RemoteResult<WatchdogStatus>>
  jobs(): Promise<RemoteResult<WatchdogJobRow[]>>
  check(): Promise<RemoteResult<WatchdogCheckReport>>
  run(name: string, workspace: string): Promise<RemoteResult<WatchdogRunResult>>
  stop(name: string, workspace: string): Promise<RemoteResult<WatchdogStopResult>>
  logs(name: string, workspace: string, lines: number): Promise<RemoteResult<WatchdogLogsResult>>
  setEnabled(name: string, workspace: string, enabled: boolean): Promise<RemoteResult<WatchdogJobRow>>
  createJob(input: WatchdogCreateInput): Promise<RemoteResult<WatchdogCreateResult>>
  deleteJob(name: string, workspace: string): Promise<RemoteResult<WatchdogDeleteResult>>
  history(workspace: string, from: string, to: string): Promise<RemoteResult<WatchdogHistoryResult>>
}

export interface WatchdogClient {
  status(): Promise<WatchdogStatus>
  jobs(): Promise<WatchdogJobRow[]>
  check(): Promise<WatchdogCheckReport>
  run(name: string, workspace: string): Promise<WatchdogRunResult>
  stop(name: string, workspace: string): Promise<WatchdogStopResult>
  logs(name: string, workspace: string, lines?: number): Promise<WatchdogLogsResult>
  setEnabled(name: string, workspace: string, enabled: boolean): Promise<WatchdogJobRow>
  createJob(input: WatchdogCreateInput): Promise<WatchdogCreateResult>
  deleteJob(name: string, workspace: string): Promise<WatchdogDeleteResult>
  history(workspace: string, from: string, to: string): Promise<WatchdogHistoryResult>
}

/** 服务不可用时的统一提示（未启用 watchdog 或宿主未重启）。 */
const UNAVAILABLE = '脚本任务服务不可用：确认插件已重启，并且配置里 watchdog.enabled 是打开的。'

export function createWatchdogClient(
  getRemote: () => WatchdogRemote | undefined,
): WatchdogClient {
  const remote = (): WatchdogRemote => {
    const current = getRemote()
    if (current === undefined) throw new Error(UNAVAILABLE)
    return current
  }
  return {
    status: () => unwrapRemote(remote().status()),
    jobs: () => unwrapRemote(remote().jobs()),
    check: () => unwrapRemote(remote().check()),
    run: (name, workspace) => unwrapRemote(remote().run(name, workspace)),
    stop: (name, workspace) => unwrapRemote(remote().stop(name, workspace)),
    logs: (name, workspace, lines = 60) => unwrapRemote(remote().logs(name, workspace, lines)),
    setEnabled: (name, workspace, enabled) =>
      unwrapRemote(remote().setEnabled(name, workspace, enabled)),
    createJob: (input) => unwrapRemote(remote().createJob(input)),
    deleteJob: (name, workspace) => unwrapRemote(remote().deleteJob(name, workspace)),
    history: (workspace, from, to) => unwrapRemote(remote().history(workspace, from, to)),
  }
}
