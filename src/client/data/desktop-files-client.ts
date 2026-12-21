/**
 * DSH 桌面文件打开能力的轻量客户端包装。
 *
 * 宿主 `@deepseek-ai/dsh-api-workspace-files` 通过 `remote.desktopFiles` 暴露：
 * canOpen / applications / open（默认打开、指定应用打开、reveal）。
 * 这里只声明用到的最小 Remote 接口，不把 DSH 内部包变成构建依赖。
 */

import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { unwrapRemote } from './lemon-memory-remote.ts'

export interface NativeFileApplication {
  id: string
  name: string
  default: boolean
  icon: string | null
}

export interface DesktopFilesOpenRequest {
  path: string
  action?: 'reveal'
  application?: string
}

export interface DesktopFilesRemote {
  canOpen(): Promise<RemoteResult<boolean>>
  applications(
    request: { path: string },
    signal?: AbortSignal,
  ): Promise<RemoteResult<readonly NativeFileApplication[]>>
  open(
    request: DesktopFilesOpenRequest,
    signal?: AbortSignal,
  ): Promise<RemoteResult<unknown>>
}

export interface DesktopFilesClient {
  /** 宿主是否提供桌面文件打开能力；服务不可用或查询失败都按不可用处理。 */
  canOpen(): Promise<boolean>
  /** 读取该文件关联到的可用应用列表（按文件类型）；失败会抛出错误。 */
  applications(path: string, signal?: AbortSignal): Promise<readonly NativeFileApplication[]>
  /** 用系统默认应用打开；传入 application 时用指定应用打开。 */
  open(path: string, application?: string): Promise<void>
  /** 在系统文件管理器中显示该文件。 */
  reveal(path: string): Promise<void>
}

const UNAVAILABLE = '桌面文件服务不可用：确认宿主已启用打开文件能力。'

export function createDesktopFilesClient(
  getRemote: () => DesktopFilesRemote | undefined,
): DesktopFilesClient {
  const remote = (): DesktopFilesRemote => {
    const current = getRemote()
    if (current === undefined) throw new Error(UNAVAILABLE)
    return current
  }
  return {
    canOpen: async () => {
      const current = getRemote()
      if (current === undefined) return false
      try {
        return await unwrapRemote(current.canOpen())
      } catch {
        return false
      }
    },
    applications: async (path, signal) => unwrapRemote(remote().applications({ path }, signal)),
    open: async (path, application) => {
      const request: DesktopFilesOpenRequest =
        application === undefined ? { path } : { path, application }
      await unwrapRemote(remote().open(request))
    },
    reveal: async (path) => {
      await unwrapRemote(remote().open({ path, action: 'reveal' }))
    },
  }
}
