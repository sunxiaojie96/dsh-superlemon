/**
 * dsh-superlemon 的单一 Remote contribution。
 *
 * Typert 的 remotes registry 以 package 为注册粒度：同一个包只能注册一次，
 * 所以 lemonMemory 与 lemonWatchdog 两个命名空间的 descriptor 合并到同一份
 * contribution 里，由 `ctx.remote.$mount` 一次挂载。
 */

import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { LEMON_MEMORY_DESCRIPTORS } from './lemon-memory-remote.ts'
import { LEMON_WATCHDOG_DESCRIPTORS } from './lemon-watchdog-remote.ts'
import { LEMON_WORKER_DESCRIPTORS } from './lemon-worker-remote.ts'

export const LEMON_REMOTE_CONTRIBUTION: TypertRemoteContribution = {
  package: 'dsh-superlemon',
  descriptors: [...LEMON_MEMORY_DESCRIPTORS, ...LEMON_WATCHDOG_DESCRIPTORS, ...LEMON_WORKER_DESCRIPTORS],
}
