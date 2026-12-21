/**
 * 脚本任务的 Remote contribution（命名空间 lemonWatchdog）。
 *
 * 与 lemonMemory 一样手写 src-json descriptor：视图通过
 * `ctx.remote.lemonWatchdog` 读取状态、触发运行、看日志、新建任务。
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

const NAMESPACE = 'lemonWatchdog'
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
    codec: jsonCodec(`${PACKAGE}:watchdog:${name}`),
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

export const LEMON_WATCHDOG_DESCRIPTORS: readonly InvocationDescriptor[] = [
    descriptor('status', []),
    descriptor('jobs', []),
    descriptor('check', []),
    descriptor('run', [parameter('name'), parameter('workspace')]),
    descriptor('stop', [parameter('name'), parameter('workspace')]),
    descriptor('logs', [parameter('name'), parameter('workspace'), parameter('lines')]),
    descriptor('setEnabled', [parameter('name'), parameter('workspace'), parameter('enabled')]),
    descriptor('createJob', [parameter('input')]),
    descriptor('deleteJob', [parameter('name'), parameter('workspace')]),
    descriptor('history', [parameter('workspace'), parameter('from'), parameter('to')]),
  ]

export const LEMON_WATCHDOG_CONTRIBUTION: TypertRemoteContribution = {
  package: PACKAGE,
  descriptors: LEMON_WATCHDOG_DESCRIPTORS,
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceMap {
    lemonWatchdog: {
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
  }
}
