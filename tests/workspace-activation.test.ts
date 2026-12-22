import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'

import {
  createWorkspaceRegistrationObserver,
  disableMissingWorkspacesSync,
  getWorkspaceActivationSync,
  isMemoryActiveSync,
  setWorkspaceActivationSync,
  workspaceSettingsPath,
} from '../src/host/workspace-activation.ts'
import {
  registerWorkspaceToolGate,
  LEMON_TOOL_PREFIXES,
  isLemonToolName,
} from '../src/host/agent/tool-activation.ts'
import { isMemoryActiveForAgent } from '../src/host/agent/workspace.ts'
import type { DshAgent } from '../src/host/agent/contracts.ts'
import { LemonMemoryService } from '../src/host/lemon-memory-service.ts'
import { WorkerService } from '../src/host/worker/service.ts'
import { WatchdogClient, type WatchdogClientOptions } from '../src/host/watchdog/client.ts'
import { WatchdogScheduler } from '../src/host/watchdog/daemon/scheduler.ts'
import { watchdogDirs } from '../src/host/watchdog/jobs.ts'
import { emptyJobState, emptyState, readState, writeState } from '../src/host/watchdog/state.ts'
import type { WatchdogJobRow, WatchdogRunResult } from '../src/shared/watchdog.ts'
import type { ScriptResult } from '../src/host/watchdog/runner.ts'

function isolateSettings(t: TestContext): string {
  const previous = process.env.LEMON_WATCHDOG_HOME
  const home = mkdtempSync(join(tmpdir(), 'lemon-activation-home-'))
  process.env.LEMON_WATCHDOG_HOME = home
  t.after(() => {
    if (previous === undefined) delete process.env.LEMON_WATCHDOG_HOME
    else process.env.LEMON_WATCHDOG_HOME = previous
    rmSync(home, { recursive: true, force: true })
  })
  return home
}

function tempDir(t: TestContext, prefix: string): string {
  // 激活记录使用规范化路径（macOS 的临时目录会解析到 /private）。
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }))
  return dir
}

test('工作区启用：新目录默认未启用，启用建库、停用保留数据，明确停用不会被旧数据迁移覆盖', (t) => {
  isolateSettings(t)
  const workspace = tempDir(t, 'lemon-activation-ws-')
  const memoryRoot = join(workspace, '.lemon', 'memory')

  assert.deepEqual(getWorkspaceActivationSync(workspace, '.lemon'), {
    path: workspace,
    state: 'unconfigured',
    enabled: false,
  })
  assert.equal(existsSync(memoryRoot), false)
  assert.equal(isMemoryActiveSync(workspace, '.lemon'), false)

  const enabled = setWorkspaceActivationSync(workspace, true, '.lemon')
  assert.equal(enabled.state, 'enabled')
  assert.equal(enabled.enabled, true)
  assert.equal(existsSync(memoryRoot), true)
  assert.equal(isMemoryActiveSync(workspace, '.lemon'), true)
  assert.deepEqual(JSON.parse(readFileSync(workspaceSettingsPath(), 'utf8')), {
    version: 1,
    workspaces: { [workspace]: { enabled: true } },
  })

  const marker = join(memoryRoot, 'marker.md')
  writeFileSync(marker, 'keep me')
  const disabled = setWorkspaceActivationSync(workspace, false, '.lemon')
  assert.equal(disabled.state, 'disabled')
  assert.equal(disabled.enabled, false)
  assert.equal(getWorkspaceActivationSync(workspace, '.lemon').state, 'disabled')
  assert.equal(readFileSync(marker, 'utf8'), 'keep me')
  assert.equal(isMemoryActiveSync(workspace, '.lemon'), false)

  // 即使停用后留下了完整数据，下次读取也不能把它当成旧版本自动重新开启。
  setWorkspaceActivationSync(workspace, true, '.lemon')
  const stored = JSON.parse(readFileSync(workspaceSettingsPath(), 'utf8')) as {
    workspaces: Record<string, { enabled: boolean }>
  }
  stored.workspaces[workspace] = { enabled: false }
  writeFileSync(workspaceSettingsPath(), JSON.stringify(stored))
  assert.equal(getWorkspaceActivationSync(workspace, '.lemon').state, 'disabled')
})

test('工作区启用：旧版本已有数据的工作区自动登记为已启用，缺失目录和损坏设置给出可诊断状态', (t) => {
  isolateSettings(t)
  const legacy = tempDir(t, 'lemon-activation-legacy-')
  mkdirSync(join(legacy, '.lemon', 'memory', 'knowledge'), { recursive: true })
  mkdirSync(join(legacy, '.lemon', 'jobs'), { recursive: true })
  assert.equal(getWorkspaceActivationSync(legacy, '.lemon').enabled, true)
  assert.deepEqual(JSON.parse(readFileSync(workspaceSettingsPath(), 'utf8')).workspaces[legacy], {
    enabled: true,
  })

  const missing = join(tempDir(t, 'lemon-activation-missing-'), 'gone')
  const missingState = getWorkspaceActivationSync(missing, '.lemon')
  assert.equal(missingState.state, 'missing')
  assert.equal(missingState.enabled, false)

  writeFileSync(workspaceSettingsPath(), '{ bad json')
  const broken = getWorkspaceActivationSync(legacy, '.lemon')
  assert.equal(broken.state, 'error')
  assert.equal(broken.enabled, false)
  assert.match(broken.diagnostic ?? '', /JSON/)
  // 损坏的设置不能被一次读取覆盖；明确切换前先留备份。
  assert.equal(readFileSync(workspaceSettingsPath(), 'utf8'), '{ bad json')
  assert.equal(setWorkspaceActivationSync(legacy, false, '.lemon').state, 'disabled')
})

test('工作区删除：目录消失后自动持久化停用，数据原样保留，目录恢复也默认关闭', (t) => {
  isolateSettings(t)
  const workspace = tempDir(t, 'lemon-activation-removed-')
  const moved = `${workspace}-moved`
  t.after(() => rmSync(moved, { recursive: true, force: true }))
  assert.equal(setWorkspaceActivationSync(workspace, true, '.lemon').enabled, true)
  const marker = join(workspace, '.lemon', 'memory', 'marker.md')
  writeFileSync(marker, 'keep me')

  renameSync(workspace, moved)
  const missing = getWorkspaceActivationSync(workspace, '.lemon')
  assert.equal(missing.state, 'missing')
  assert.equal(missing.enabled, false)
  const stored = JSON.parse(readFileSync(workspaceSettingsPath(), 'utf8')) as {
    workspaces: Record<string, { enabled: boolean }>
  }
  assert.deepEqual(stored.workspaces[workspace], { enabled: false })

  renameSync(moved, workspace)
  assert.equal(getWorkspaceActivationSync(workspace, '.lemon').state, 'disabled')
  assert.equal(readFileSync(marker, 'utf8'), 'keep me')
  assert.equal(existsSync(join(workspace, '.lemon', 'memory', 'user')), false)
  assert.equal(setWorkspaceActivationSync(workspace, true, '.lemon').enabled, true)
})

test('工作区删除：批量对账只关闭目录缺失的启用记录，不影响仍在磁盘上的工作区', (t) => {
  isolateSettings(t)
  const existing = tempDir(t, 'lemon-activation-existing-')
  const missingParent = tempDir(t, 'lemon-activation-missing-batch-')
  const missing = join(missingParent, 'gone')
  mkdirSync(missing)
  setWorkspaceActivationSync(existing, true, '.lemon')
  setWorkspaceActivationSync(missing, true, '.lemon')
  rmSync(missing, { recursive: true })

  assert.deepEqual(disableMissingWorkspacesSync(), [missing])
  assert.equal(getWorkspaceActivationSync(existing, '.lemon').enabled, true)
  const stored = JSON.parse(readFileSync(workspaceSettingsPath(), 'utf8')) as {
    workspaces: Record<string, { enabled: boolean }>
  }
  assert.deepEqual(stored.workspaces[missing], { enabled: false })
  assert.deepEqual(disableMissingWorkspacesSync(), [])
})

test('工作区注册移除：连续确认后自动停用，短暂刷新或同路径仍有其它注册时不误关', (t) => {
  isolateSettings(t)
  const first = tempDir(t, 'lemon-activation-observer-a-')
  const second = tempDir(t, 'lemon-activation-observer-b-')
  for (const path of [first, second]) {
    assert.equal(setWorkspaceActivationSync(path, true, '.lemon').enabled, true)
  }
  const marker = join(first, '.lemon', 'memory', 'marker.md')
  writeFileSync(marker, 'keep me')
  const observer = createWorkspaceRegistrationObserver('.lemon')
  const both = [{ id: 'a', path: first }, { id: 'b', path: second }]
  assert.deepEqual(observer.observe(both), [])
  assert.deepEqual(observer.observe(both), [])
  assert.equal(getWorkspaceActivationSync(first, '.lemon').enabled, true)

  // 列表刷新时短暂看不到 a，随后恢复：不关闭；同路径换成另一个注册 id 也不关闭。
  assert.deepEqual(observer.observe([{ id: 'b', path: second }]), [])
  assert.deepEqual(observer.observe([{ id: 'b', path: second }, { id: 'a-new', path: first }]), [])
  assert.equal(getWorkspaceActivationSync(first, '.lemon').enabled, true)

  const withoutFirst = [{ id: 'b', path: second }]
  assert.deepEqual(observer.observe(withoutFirst), [])
  assert.equal(getWorkspaceActivationSync(first, '.lemon').enabled, true)
  assert.deepEqual(observer.observe(withoutFirst), [first])
  assert.equal(getWorkspaceActivationSync(first, '.lemon').state, 'disabled')
  assert.equal(getWorkspaceActivationSync(second, '.lemon').enabled, true)
  assert.equal(readFileSync(marker, 'utf8'), 'keep me')
  assert.deepEqual(observer.observe(withoutFirst), [])
})

test('记忆服务：按工作区返回启用状态，切换后立即生效，默认选择跳过停用工作区', async (t) => {
  isolateSettings(t)
  const fresh = tempDir(t, 'lemon-activation-fresh-')
  const legacy = tempDir(t, 'lemon-activation-legacy-')
  mkdirSync(join(legacy, '.lemon', 'memory', 'user'), { recursive: true })
  const ctx = {
    reflect: { provide: () => () => {} },
    get: (name: string) =>
      name === 'workspaceRegistry'
        ? {
            list: () => [
              { id: 'fresh', title: '新项目', path: fresh },
              { id: 'legacy', title: '旧项目', path: legacy },
            ],
          }
        : undefined,
  } as unknown as Context
  const service = new LemonMemoryService(ctx, '.lemon', 'full')

  const options = await service.workspaces()
  assert.equal(options.find((item) => item.workspace.id === 'fresh')?.activation, 'unconfigured')
  assert.equal(options.find((item) => item.workspace.id === 'fresh')?.memoryRoot, null)
  assert.equal(options.find((item) => item.workspace.id === 'legacy')?.activation, 'enabled')

  const freshStatus = await service.status('fresh')
  assert.equal(freshStatus.ok, false)
  assert.equal(freshStatus.activation, 'unconfigured')
  assert.equal(freshStatus.memoryRoot, null)
  assert.match(freshStatus.diagnostic ?? '', /尚未启用/)

  const defaultStatus = await service.status()
  assert.equal(defaultStatus.workspace?.id, 'legacy')
  assert.equal(defaultStatus.ok, true)

  const turnedOn = await service.setWorkspaceActivation('fresh', true)
  assert.equal(turnedOn.activation.enabled, true)
  assert.equal(existsSync(join(fresh, '.lemon', 'memory')), true)
  const freshReady = await service.status('fresh')
  assert.equal(freshReady.ok, true)
  assert.equal(freshReady.activation, 'enabled')
  assert.equal(freshReady.memoryRoot, join(fresh, '.lemon', 'memory'))

  const turnedOff = await service.setWorkspaceActivation('fresh', false)
  assert.equal(turnedOff.activation.enabled, false)
  assert.equal((await service.status('fresh')).activation, 'disabled')
  await assert.rejects(() => service.setWorkspaceActivation('missing', true), /WORKSPACE_NOT_FOUND/)

  await service.setWorkspaceActivation('legacy', false)
  const none = await service.status()
  assert.equal(none.ok, false)
  assert.equal(none.memoryRoot, null)
  assert.equal(none.workspaces.every((item) => item.memoryRoot === null), true)
})

test('Agent 上下文：未启用工作区不激活记忆提示，启用后空库才生效，停用立即失效', (t) => {
  isolateSettings(t)
  const workspace = tempDir(t, 'lemon-activation-agent-')
  const home = process.env.LEMON_WATCHDOG_HOME
  assert.ok(home !== undefined)
  const agent = { session: { header: { cwd: workspace } } } as unknown as DshAgent
  assert.equal(isMemoryActiveForAgent(agent, '.lemon'), false)
  setWorkspaceActivationSync(workspace, true, '.lemon')
  assert.equal(isMemoryActiveForAgent(agent, '.lemon'), true)
  setWorkspaceActivationSync(workspace, false, '.lemon')
  assert.equal(isMemoryActiveForAgent(agent, '.lemon'), false)
  assert.equal(isMemoryActiveForAgent(undefined, '.lemon'), false)
})

test('Agent 工具：停用工作区的 Lemon 工具被隐藏并拒绝执行，启用后恢复、再次停用立即隐藏', (t) => {
  isolateSettings(t)
  const workspace = tempDir(t, 'lemon-activation-tools-')
  type Guard = (execution: { name: string; agent?: DshAgent }) => string | undefined
  type RestrictFilter = { deny: readonly string[] }
  const guards: Guard[] = []
  const effects: (() => void)[] = []
  const restrictions: RestrictFilter[] = []
  let disposed = 0
  const agent = {
    session: { header: { cwd: workspace } },
    ctx: {
      tools: {
        restrict(filter: RestrictFilter) {
          restrictions.push(filter)
          return () => {
            disposed += 1
          }
        },
      },
    },
  } as unknown as DshAgent
  const child = {
    agents: { list: () => [agent] },
    on: () => () => {},
    effect: (callback: () => (() => void)) => effects.push(callback()),
    logger: { warn: () => {} },
  }
  const ctx = {
    tools: {
      guard(callback: Guard) {
        guards.push(callback)
        return () => {}
      },
    },
    effect: (callback: () => (() => void)) => effects.push(callback()),
    inject: (_names: string[], callback: (child: unknown) => void) => callback(child),
    logger: { warn: () => {} },
  } as unknown as Context
  const dispose = registerWorkspaceToolGate(ctx, '.lemon')
  assert.equal(guards.length, 1)
  assert.equal(restrictions.length, 1)
  assert.deepEqual(restrictions[0]?.deny, [...LEMON_TOOL_PREFIXES])
  assert.equal(isLemonToolName('lemon_memory_search'), true)
  assert.equal(isLemonToolName('bash'), false)
  assert.match(guards[0]?.({ name: 'lemon_memory_search', agent }) ?? '', /尚未在当前工作区启用/)
  assert.equal(guards[0]?.({ name: 'bash', agent }), undefined)

  setWorkspaceActivationSync(workspace, true, '.lemon')
  assert.equal(disposed, 1)
  assert.equal(guards[0]?.({ name: 'lemon_memory_search', agent }), undefined)

  setWorkspaceActivationSync(workspace, false, '.lemon')
  assert.equal(restrictions.length, 2)
  assert.match(guards[0]?.({ name: 'lemon_work_job_list', agent }) ?? '', /已在当前工作区停用/)
  for (const cleanup of effects.reverse()) cleanup()
})

test('Worker 服务：停用后列表和诊断不包含其 Worker，读写被拒绝且运行实例被取消，启用后恢复', async (t) => {
  isolateSettings(t)
  const workspace = tempDir(t, 'lemon-activation-worker-')
  mkdirSync(join(workspace, '.lemon', 'memory', 'user'), { recursive: true })
  writeFileSync(workspaceSettingsPath(), JSON.stringify({
    version: 1,
    workspaces: { [workspace]: { enabled: true } },
  }))
  let allowed = true
  const service = new WorkerService({} as Context, {
    workspaces: () => (allowed ? [workspace] : []),
    memoryDir: '.lemon',
    config: { enabled: true },
    isWorkspaceEnabled: () => allowed,
  })
  service.create({ name: 'digest', schedule: '' })
  assert.equal(service.list().length, 1)
  assert.equal(service.check().total, 1)

  allowed = false
  const internals = service as unknown as { cancelers: Map<string, AbortController> }
  const controller = new AbortController()
  internals.cancelers.set(`${workspace}\u0000digest`, controller)
  assert.equal(service.cancelWorkspace(workspace), 1)
  assert.equal(controller.signal.aborted, true)
  assert.equal(controller.signal.reason, '所属工作区已停用')
  internals.cancelers.clear()
  assert.equal(service.list().length, 0)
  assert.equal(service.check().total, 0)
  assert.equal(service.status().running.length, 0)
  await assert.rejects(() => service.run('digest', workspace), /WORKSPACE_DISABLED/)
  await assert.rejects(() => service.stopRun('digest', workspace), /WORKSPACE_DISABLED/)
  assert.throws(() => service.runs('digest', workspace), /WORKSPACE_DISABLED/)
  assert.throws(() => service.definition('digest', workspace), /WORKSPACE_DISABLED/)
  assert.throws(() => service.wake('digest', workspace), /WORKSPACE_DISABLED/)
  assert.equal(existsSync(join(workspace, '.lemon', 'workers', 'digest', 'worker.yml')), true)

  allowed = true
  service.reload()
  assert.equal(service.list().length, 1)
})

test('Watchdog 客户端：列表只返回已启用工作区，显式操作停用工作区在发请求前被拒绝', async (t) => {
  isolateSettings(t)
  const enabled = tempDir(t, 'lemon-activation-job-a-')
  const disabled = tempDir(t, 'lemon-activation-job-b-')
  const calls: { method: string; params: unknown }[] = []
  const row = (workspace: string, name: string): WatchdogJobRow =>
    ({ workspace, name, enabled: true, problems: [] }) as unknown as WatchdogJobRow
  type ClientUnderTest = Pick<WatchdogClient,
    'list' | 'runManual' | 'stopJob' | 'logsDetail' | 'setJobEnabled' | 'deleteJob' | 'createJob' | 'isWorkspaceAllowed'> & {
    options: WatchdogClientOptions
    request: (method: string, params?: unknown) => Promise<unknown>
    allowsWorkspace: (workspace: string) => boolean
  }
  const client = Object.create(WatchdogClient.prototype) as ClientUnderTest
  client.options = {
    workspaces: () => [enabled],
    memoryDir: '.lemon',
    config: { enabled: true, maxConcurrent: 2, minAvailableMb: 0 },
    allowWorkspace: (workspace) => workspace === enabled,
  }
  client.request = async (method, params) => {
    calls.push({ method, params })
    if (method === 'jobs.list') return [row(enabled, 'tick'), row(disabled, 'private')]
    if (method === 'job.run') return { runId: 'run-1', log: 'x' } satisfies WatchdogRunResult
    return {}
  }

  assert.equal(client.isWorkspaceAllowed(enabled), true)
  assert.equal(client.isWorkspaceAllowed(disabled), false)
  assert.deepEqual((await client.list()).map((item) => item.name), ['tick'])
  await assert.rejects(() => client.runManual('private', disabled), /WORKSPACE_DISABLED/)
  await assert.rejects(() => client.stopJob('private', disabled), /WORKSPACE_DISABLED/)
  await assert.rejects(() => client.logsDetail('private', disabled), /WORKSPACE_DISABLED/)
  await assert.rejects(() => client.setJobEnabled('private', disabled, true), /WORKSPACE_DISABLED/)
  await assert.rejects(() => client.deleteJob('private', disabled), /WORKSPACE_DISABLED/)
  await assert.rejects(
    () => client.createJob({ name: 'private', workspace: disabled } as never),
    /WORKSPACE_DISABLED/,
  )
  assert.deepEqual(calls.map((item) => item.method), ['jobs.list'])
  assert.deepEqual(await client.runManual('tick', enabled), { runId: 'run-1', log: 'x' })
  assert.equal(calls.at(-1)?.method, 'job.run')
})

test('Watchdog 调度：工作区停用后取消在跑任务，等进程收尾后按 interrupted 落盘并移除列表', async (t) => {
  isolateSettings(t)
  const workspace = tempDir(t, 'lemon-activation-scheduler-')
  writeFileSync(join(workspaceSettingsPath()), JSON.stringify({
    version: 1,
    workspaces: { [workspace]: { enabled: true } },
  }))
  mkdirSync(join(workspace, '.lemon', 'jobs', 'tick'), { recursive: true })
  writeFileSync(
    join(workspace, '.lemon', 'jobs', 'tick', 'job.yml'),
    ['command: /bin/echo tick', 'schedule: "0 9 * * *"'].join('\n'),
  )
  const listed = [workspace]
  let finish: ((result: ScriptResult) => void) | undefined
  const service = new WatchdogScheduler({
    workspaces: () => listed,
    memoryDir: '.lemon',
    config: { enabled: true, maxConcurrent: 2, minAvailableMb: 0 },
    now: () => new Date(2026, 11, 6, 12, 0, 0),
    availableMb: () => 4096,
    run: () => {
      const promise = new Promise<ScriptResult>((resolve) => {
        finish = resolve
      })
      return { child: { pid: undefined } as unknown as ChildProcess, promise }
    },
  })
  t.after(() => service.stop())
  service.start()
  const result = service.runManual('tick')
  assert.equal(service.status().running.length, 1)
  assert.ok(finish !== undefined)

  service.cancelWorkspace(workspace)
  listed.length = 0
  service.reload()
  // 被停用后立即从列表消失，但进程还没退出前仍算在跑，不能提前报成已结束。
  assert.equal(service.list().length, 0)
  assert.equal(service.status().running.length, 1)

  finish({ outcome: 'success', exitCode: 0, signal: null, durationMs: 20, note: null })
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(service.status().running.length, 0)
  const runtime = watchdogDirs(workspace).runtime
  const state = readState(runtime)
  assert.equal(state.jobs.tick?.active, null)
  assert.equal(state.jobs.tick?.lastOutcome, 'interrupted')
  assert.equal(state.jobs.tick?.lastNote, '所属工作区已停用')
  assert.equal(result.runId.length > 0, true)
})
