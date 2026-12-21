/**
 * 标记由 watchdog 创建的 Worker agent，让记忆注入、工具限制等模块能识别它们。
 *
 * 用 WeakSet 而不是会话 id：Worker 的 agent 对象生命周期与一次运行一致，
 * 运行结束就被回收，不会长期占内存，也不会误判后来的会话。
 */

type WorkerMemoryMode = 'read' | 'readwrite' | 'off'

const WORKER_AGENTS = new WeakSet<object>()
const WORKER_NAMES = new WeakMap<object, string>()
const WORKER_MEMORY_MODES = new WeakMap<object, WorkerMemoryMode>()

export function markLemonWorker(agent: object, name?: string, memoryMode?: WorkerMemoryMode): void {
  WORKER_AGENTS.add(agent)
  if (name !== undefined && name !== '') WORKER_NAMES.set(agent, name)
  if (memoryMode !== undefined) WORKER_MEMORY_MODES.set(agent, memoryMode)
}

export function isLemonWorker(agent: object | undefined): boolean {
  return agent !== undefined && WORKER_AGENTS.has(agent)
}

/** Worker 的记忆档位；全局记忆提示词据此决定要不要给 Worker 注入。 */
export function lemonWorkerMemoryMode(agent: object | undefined): WorkerMemoryMode | undefined {
  if (agent === undefined) return undefined
  return WORKER_MEMORY_MODES.get(agent)
}

/** Worker 工具用它确认“调用者就是某个 Worker 自己”。 */
export function lemonWorkerName(agent: object | undefined): string | undefined {
  if (agent === undefined) return undefined
  return WORKER_NAMES.get(agent)
}
