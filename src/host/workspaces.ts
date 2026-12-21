/** 工作区路径判断：Worker 的自治空间不是用户工作区。 */

import { basename, dirname } from 'node:path'

/**
 * 判断路径是否是 Worker 的自治空间：`<workspace>/<memoryDir>/workers/<name>/workspace`。
 *
 * `session_workspace: auto` 会把这种目录注册成真正的 DSH 工作区；如果插件
 * 把它当普通项目工作区，记忆服务会读到空记忆库、watchdog 会在里面加锁。
 */
export function isWorkerSpacePath(path: string, memoryDir: string): boolean {
  if (basename(path) !== 'workspace') return false
  const workerDir = dirname(path)
  if (basename(dirname(workerDir)) !== 'workers') return false
  return basename(dirname(dirname(workerDir))) === memoryDir
}
