import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'

import type { DshAgent, DshToolDefinition } from '../src/host/agent/contracts.ts'
import { isMemoryActiveForAgent, memoryRootForAgent } from '../src/host/agent/workspace.ts'
import { LemonMemoryService } from '../src/host/lemon-memory-service.ts'
import { markLemonWorker } from '../src/host/worker/marker.ts'
import { appendRunRecord } from '../src/host/worker/runs.ts'
import { WorkerService } from '../src/host/worker/service.ts'
import { registerWorkerTools } from '../src/host/worker/tools.ts'
import {
  getWorkspaceActivationSync,
  setWorkspaceActivationSync,
} from '../src/host/workspace-activation.ts'
import {
  listWorkspaceSpaces,
  resolveSessionWorkspace,
  type WorkspaceRecordLike,
  type WorkspaceRegistryLike,
} from '../src/host/workspace-directory.ts'
import { workspaceRegistrationSnapshots } from '../src/host/workspace-reconcile.ts'

function tempDir(t: TestContext, prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }))
  return dir
}

function isolateHome(t: TestContext): void {
  const previous = process.env.LEMON_WATCHDOG_HOME
  const home = tempDir(t, 'lemon-directory-home-')
  process.env.LEMON_WATCHDOG_HOME = home
  t.after(() => {
    if (previous === undefined) delete process.env.LEMON_WATCHDOG_HOME
    else process.env.LEMON_WATCHDOG_HOME = previous
  })
}

test('工作区目录：0.4 环境主目录、旧 path 与符号链接归并为同一空间，会话归属按目录解析', (t) => {
  const root = tempDir(t, 'lemon-directory-pure-')
  const alpha = join(root, 'alpha')
  const beta = join(root, 'beta')
  const link = join(root, 'alpha-link')
  const workerSpace = join(alpha, '.lemon', 'workers', 'bot', 'workspace')
  mkdirSync(alpha, { recursive: true })
  mkdirSync(beta, { recursive: true })
  mkdirSync(workerSpace, { recursive: true })
  symlinkSync(alpha, link, 'dir')

  const records: WorkspaceRecordLike[] = [
    { id: 'a-primary', title: 'Alpha', defaultEnvironmentId: 'env-a' },
    { id: 'legacy-path', path: alpha },
    { id: 'linked', title: '链接目录', defaultEnvironmentId: 'env-link' },
    { id: 'a-alias', title: 'Alpha 别名', defaultEnvironmentId: 'env-a' },
    { id: 'b-primary', title: 'Beta', defaultEnvironmentId: 'env-b' },
    { id: 'worker-space', title: 'Worker', defaultEnvironmentId: 'env-worker' },
    { id: 'broken', title: '不可用', defaultEnvironmentId: 'missing' },
  ]
  const directories = new Map([
    ['env-a', alpha],
    ['env-link', link],
    ['env-b', beta],
    ['env-worker', workerSpace],
  ])
  const owners: Record<string, string> = {
    's-alias': 'a-alias',
    's-broken': 'broken',
    's-worker': 'worker-space',
  }
  const registry: WorkspaceRegistryLike = {
    list: () => records,
    environments: {
      mainDirectory: (id) => {
        const path = directories.get(id)
        if (path === undefined) throw new Error(`缺少环境 ${id}`)
        return path
      },
    },
    resolveBySession: (id) => records.find((record) => record.id === owners[id]),
  }

  const spaces = listWorkspaceSpaces(registry)
  assert.deepEqual(
    spaces.map((space) => ({ path: space.path, id: space.id, ids: space.workspaceIds })),
    [
      {
        path: alpha,
        id: 'a-primary',
        ids: ['a-primary', 'legacy-path', 'linked', 'a-alias'],
      },
      { path: beta, id: 'b-primary', ids: ['b-primary'] },
      { path: workerSpace, id: 'worker-space', ids: ['worker-space'] },
    ],
  )
  assert.equal(spaces[0]?.title, 'Alpha')

  const snapshots = workspaceRegistrationSnapshots(registry, '.lemon')
  assert.deepEqual(
    snapshots.map((item) => [item.id, item.path]),
    [
      ['a-primary', alpha],
      ['legacy-path', alpha],
      ['linked', alpha],
      ['a-alias', alpha],
      ['b-primary', beta],
    ],
  )

  assert.deepEqual(resolveSessionWorkspace(registry, 's-alias'), {
    status: 'resolved',
    sessionId: 's-alias',
    workspaceId: 'a-alias',
    path: alpha,
  })
  assert.deepEqual(resolveSessionWorkspace(registry, 's-unknown'), { status: 'unowned' })
  assert.deepEqual(resolveSessionWorkspace({ list: () => records }, 's-alias'), {
    status: 'unsupported',
  })
  const broken = resolveSessionWorkspace(registry, 's-broken')
  assert.equal(broken.status, 'unavailable')
  if (broken.status === 'unavailable') {
    assert.equal(broken.workspaceId, 'broken')
    assert.match(broken.reason, /不可用/)
  }
  const failed = resolveSessionWorkspace({
    ...registry,
    resolveBySession: () => {
      throw new Error('registry unavailable')
    },
  }, 's-alias')
  assert.equal(failed.status, 'unavailable')
})

test('Agent 归属：会话成员所在的目录决定记忆库，目录不可用时不用 cwd 猜测，Worker 仍用定义工作区', async (t) => {
  isolateHome(t)
  const root = tempDir(t, 'lemon-directory-agent-')
  const ownerA = join(root, 'owner-a')
  const cwdB = join(root, 'cwd-b')
  const workerC = join(root, 'worker-c')
  for (const dir of [ownerA, cwdB, workerC]) {
    mkdirSync(join(dir, '.lemon', 'memory', 'user'), { recursive: true })
    setWorkspaceActivationSync(dir, true, '.lemon')
  }
  const records: WorkspaceRecordLike[] = [
    { id: 'a', title: 'A', defaultEnvironmentId: 'env-a' },
    { id: 'b', title: 'B', defaultEnvironmentId: 'env-b' },
    { id: 'broken', title: 'Broken', defaultEnvironmentId: 'missing' },
  ]
  const directories = new Map([['env-a', ownerA], ['env-b', cwdB]])
  const owners: Record<string, string> = { session: 'a' }
  const registry: WorkspaceRegistryLike = {
    list: () => records,
    environments: {
      mainDirectory: (id) => {
        const path = directories.get(id)
        if (path === undefined) throw new Error(`缺少环境 ${id}`)
        return path
      },
    },
    resolveBySession: (id) => records.find((record) => record.id === owners[id]),
  }
  const agent = {
    session: { header: { id: 'session', cwd: cwdB } },
  } as unknown as DshAgent

  // cwd 在 B，但会话属于 A：所有读写都落到 A 的记忆库。
  assert.equal(await memoryRootForAgent(agent, '.lemon', registry), join(ownerA, '.lemon', 'memory'))
  assert.equal(isMemoryActiveForAgent(agent, '.lemon', registry), true)

  owners.session = 'b'
  assert.equal(await memoryRootForAgent(agent, '.lemon', registry), join(cwdB, '.lemon', 'memory'))

  // 有归属但主目录不可解析：严格停用，不能退回仍有记忆库的 cwd。
  owners.session = 'broken'
  assert.equal(await memoryRootForAgent(agent, '.lemon', registry), null)
  assert.equal(isMemoryActiveForAgent(agent, '.lemon', registry), false)

  // 确实没有归属时保留旧 cwd 规则。
  delete owners.session
  assert.equal(await memoryRootForAgent(agent, '.lemon', registry), join(cwdB, '.lemon', 'memory'))
  assert.equal(await memoryRootForAgent(agent, '.lemon'), join(cwdB, '.lemon', 'memory'))

  // Lemon Worker 的记忆范围由定义所属工作区覆盖，与它承载会话的归属目录无关。
  owners.session = 'a'
  markLemonWorker(agent, 'digest', 'read', workerC)
  assert.equal(await memoryRootForAgent(agent, '.lemon', registry), join(workerC, '.lemon', 'memory'))
  assert.equal(isMemoryActiveForAgent(agent, '.lemon', registry), true)
})

test('记忆服务：同目录别名共享一个选项、启停状态与面板会话归属，Worker 自治空间不混入', async (t) => {
  isolateHome(t)
  const root = tempDir(t, 'lemon-directory-service-')
  const alpha = join(root, 'alpha')
  const beta = join(root, 'beta')
  const workerSpace = join(alpha, '.lemon', 'workers', 'bot', 'workspace')
  for (const dir of [alpha, beta, workerSpace]) {
    mkdirSync(join(dir, '.lemon', 'memory', 'user'), { recursive: true })
  }
  const records: WorkspaceRecordLike[] = [
    { id: 'primary', title: 'Alpha', defaultEnvironmentId: 'env-a' },
    { id: 'alias', title: 'Alpha 别名', defaultEnvironmentId: 'env-a' },
    { id: 'broken', title: 'Broken', defaultEnvironmentId: 'missing' },
    { id: 'other', title: 'Beta', defaultEnvironmentId: 'env-b' },
    { id: 'worker-space', title: 'Worker', defaultEnvironmentId: 'env-worker' },
  ]
  const directories = new Map([['env-a', alpha], ['env-b', beta], ['env-worker', workerSpace]])
  const owners: Record<string, string> = {
    's-primary': 'primary',
    's-alias': 'alias',
    's-broken': 'broken',
    's-worker': 'worker-space',
  }
  const registry: WorkspaceRegistryLike = {
    list: () => records,
    get: (id) => records.find((record) => record.id === id),
    environments: {
      mainDirectory: (id) => {
        const path = directories.get(id)
        if (path === undefined) throw new Error(`缺少环境 ${id}`)
        return path
      },
    },
    resolveBySession: (id) => records.find((record) => record.id === owners[id]),
  }
  const ctx = {
    reflect: { provide: () => () => {} },
    get: (name: string) => (name === 'workspaceRegistry' ? registry : undefined),
  } as unknown as Context
  const service = new LemonMemoryService(ctx, '.lemon', 'full')

  const initial = await service.status()
  assert.equal(initial.ok, true)
  assert.deepEqual(
    initial.workspaces.map((item) => item.workspace.id),
    ['primary', 'other'],
  )
  const alias = await service.status('alias')
  assert.equal(alias.ok, true)
  assert.equal(alias.workspace?.id, 'primary')
  assert.equal(alias.workspace?.root, alpha)

  const off = await service.setWorkspaceActivation('alias', false)
  assert.equal(off.workspaceId, 'alias')
  assert.equal(off.activation.path, alpha)
  assert.equal(off.activation.enabled, false)
  assert.equal(getWorkspaceActivationSync(alpha, '.lemon').state, 'disabled')
  const shared = await service.status('alias')
  assert.equal(shared.ok, false)
  assert.equal(shared.workspace?.id, 'primary')
  assert.equal(shared.activation, 'disabled')
  assert.equal((await service.status('other')).ok, true)

  await service.setWorkspaceActivation('primary', true)
  const back = await service.status('alias')
  assert.equal(back.ok, true)
  assert.equal(back.workspace?.id, 'primary')
  assert.equal(back.memoryRoot, join(alpha, '.lemon', 'memory'))

  const fromAlias = await service.workspaceForSession('s-alias')
  assert.equal(fromAlias.status, 'resolved')
  assert.equal(fromAlias.workspace?.id, 'primary')
  assert.equal(fromAlias.workspace?.root, alpha)
  assert.equal(fromAlias.workspaceId, 'alias')
  assert.deepEqual(await service.workspaceForSession('s-unknown'), {
    status: 'unowned',
    workspace: null,
  })
  const broken = await service.workspaceForSession('s-broken')
  assert.equal(broken.status, 'unavailable')
  assert.equal(broken.workspace, null)
  assert.equal(broken.workspaceId, 'broken')
  const worker = await service.workspaceForSession('s-worker')
  assert.equal(worker.status, 'unavailable')
  assert.equal(worker.workspace, null)
  assert.equal(existsSync(join(beta, '.lemon', 'memory')), true)
})

test('Worker 删除：0.4 同一目录的全部工作区别名一起清理，旧注册表仍走路径回退', async (t) => {
  const ws = tempDir(t, 'lemon-directory-worker-')
  const deleted: string[] = []
  const registry = {
    list: () => [],
    findByMainDirectory: async (path: string) =>
      path === join(ws, '.lemon', 'workers', 'digest', 'workspace')
        ? [{ id: 'w-digest-a' }, { id: 'w-digest-b' }]
        : [],
    delete: async (id: string) => {
      deleted.push(id)
      return true
    },
  }
  const service = new WorkerService({} as Context, {
    workspaces: () => [ws],
    memoryDir: '.lemon',
    config: { enabled: true },
    workspaceRegistry: () => registry,
  })
  service.create({ name: 'digest', space: 'autonomous' })
  const result = await service.remove('digest')
  assert.equal(result.workspaceDeleted, true)
  assert.deepEqual(deleted, ['w-digest-a', 'w-digest-b'])
})

test('Worker 交付物：按会话归属目录选 Worker，不跟随会话 cwd', async (t) => {
  isolateHome(t)
  const root = tempDir(t, 'lemon-directory-deliverables-')
  const owned = join(root, 'owned')
  const cwd = join(root, 'cwd')
  mkdirSync(join(owned, '.lemon', 'memory', 'user'), { recursive: true })
  mkdirSync(join(cwd, '.lemon', 'memory', 'user'), { recursive: true })
  setWorkspaceActivationSync(owned, true)
  setWorkspaceActivationSync(cwd, true)
  const records = [
    { id: 'owned', title: 'Owned', defaultEnvironmentId: 'env-owned' },
    { id: 'cwd', title: 'Cwd', defaultEnvironmentId: 'env-cwd' },
  ]
  const directories = new Map([['env-owned', owned], ['env-cwd', cwd]])
  const registry: WorkspaceRegistryLike = {
    list: () => records,
    resolveBySession: (id) => id === 'session-owned' ? records[0] : undefined,
    environments: {
      mainDirectory: (id) => {
        const path = directories.get(id)
        if (path === undefined) throw new Error(`缺少环境 ${id}`)
        return path
      },
    },
  }
  const service = new WorkerService({} as Context, {
    workspaces: () => [owned, cwd],
    memoryDir: '.lemon',
    config: { enabled: true },
    workspaceRegistry: () => registry,
  })
  const ownedWorker = service.create({ name: 'owned-task', workspace: owned, space: 'project' })
  const cwdWorker = service.create({ name: 'cwd-task', workspace: cwd, space: 'project' })
  const run = (name: string, text: string) => ({
    v: 1 as const,
    runId: `run-${name}`,
    ts: '2026-12-28T00:00:00.000Z',
    trigger: 'manual' as const,
    outcome: 'success' as const,
    durationMs: 10,
    sessionId: `session-${name}`,
    text,
    reply: '',
    reported: true,
    note: '',
    usage: null,
    model: null,
    truncated: false,
  })
  appendRunRecord(ownedWorker.directory, run('owned', '归属目录的运行'))
  appendRunRecord(cwdWorker.directory, run('cwd', 'cwd 目录的运行'))

  const registered: DshToolDefinition[] = []
  const ctx = {
    get: (name: string) => name === 'workspaceRegistry' ? registry : undefined,
    inject: (_services: string[], callback: (child: unknown) => void) => {
      callback({
        tools: {
          register: (tool: DshToolDefinition) => {
            registered.push(tool)
            return () => {}
          },
        },
        effect: (fn: () => () => void) => {
          fn()
        },
      })
    },
  } as unknown as Context
  registerWorkerTools(ctx, service, '.lemon')
  const tool = registered.find((candidate) => candidate.name === 'lemon_work_worker_deliverables')
  assert.ok(tool !== undefined)
  const agent = {
    session: { header: { id: 'session-owned', cwd } },
  } as unknown as DshAgent
  const output = await tool.execute({}, { agent, signal: new AbortController().signal })
  assert.match(String(output), /归属目录的运行/)
  assert.doesNotMatch(String(output), /cwd 目录的运行/)
})
