/**
 * daemon 与客户端的集成测试：进程内起一个 daemon，按真实 socket 说话。
 *
 * 覆盖：连上后能看到工作区和任务、手动运行与日志、第二个宿主不是 leader、
 * 第一个断开后领导权交接、最后一个宿主断开后按 idle 退出、连不上时的错误信息、
 * 同 socket 第二个 daemon 让路、有宿主时 idle 不误杀、离线不当 leader、
 * daemon 级配置只认第一个宿主、LineDecoder 只限制单行大小。
 */

import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { WatchdogDaemon, askDaemonPid } from '../src/host/watchdog/daemon/server.ts'
import { WatchdogClient } from '../src/host/watchdog/client.ts'
import {
  LineDecoder,
  MAX_LINE_BYTES,
  runtimePaths,
  type WatchdogRuntimePaths,
} from '../src/host/watchdog/protocol.ts'
import type { WatchdogPluginConfig } from '../src/host/watchdog/daemon/scheduler.ts'

const CONFIG: WatchdogPluginConfig = { enabled: true, maxConcurrent: 2, minAvailableMb: 0 }

function tempDir(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  })
  return dir
}

function tempPaths(t: TestContext): WatchdogRuntimePaths {
  const home = tempDir(t, 'lemon-daemon-home-')
  return runtimePaths({ LEMON_WATCHDOG_HOME: home, DSH_PROFILE: 'test' } as NodeJS.ProcessEnv)
}

function tempWorkspace(t: TestContext): string {
  const dir = tempDir(t, 'lemon-daemon-ws-')
  const jobs = join(dir, '.lemon', 'jobs', 'demo')
  mkdirSync(jobs, { recursive: true })
  writeFileSync(
    join(jobs, 'job.yml'),
    ['description: demo', 'command: /bin/echo hi', 'schedule: "* * * * *"'].join('\n'),
  )
  return dir
}

function makeDaemon(paths: WatchdogRuntimePaths): WatchdogDaemon {
  return new WatchdogDaemon({
    socket: paths.socket,
    log: paths.log,
    memoryDir: '.lemon',
    config: CONFIG,
    // 测试里进程不能真的退出，否则会把 node:test 的进程一起杀掉。
    exit: () => {},
  })
}

function makeClient(paths: WatchdogRuntimePaths, workspace: string): WatchdogClient {
  return new WatchdogClient({
    workspaces: () => [workspace],
    memoryDir: '.lemon',
    config: CONFIG,
    spawn: false,
    paths,
  })
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('等待条件超时')
}

test('daemon：连上后能列任务、手动运行、读日志', async (t) => {
  const paths = tempPaths(t)
  const workspace = tempWorkspace(t)
  const daemon = makeDaemon(paths)
  t.after(() => void daemon.shutdown('test'))
  assert.equal(await daemon.listen(), 'started')
  daemon.start()

  const client = makeClient(paths, workspace)
  t.after(() => client.stop())
  await client.ensure()

  const status = await client.status()
  assert.equal(status.daemon?.connected, true)
  assert.equal(status.daemon?.leader, true)
  assert.equal(status.daemon?.note, null)
  assert.equal(status.workspaces.length, 1)

  const jobs = await client.list()
  assert.deepEqual(jobs.map((job) => job.name), ['demo'])

  const run = await client.runManual('demo')
  assert.match(run.runId, /^demo-/)
  await waitFor(async () => (await client.logs('demo')).includes('hi'))
})

test('daemon：第二个宿主不是 leader，第一个断开后由它接任', async (t) => {
  const paths = tempPaths(t)
  const workspace = tempWorkspace(t)
  const daemon = makeDaemon(paths)
  t.after(() => void daemon.shutdown('test'))
  assert.equal(await daemon.listen(), 'started')
  daemon.start()

  const first = makeClient(paths, workspace)
  const second = makeClient(paths, workspace)
  t.after(() => second.stop())
  await first.ensure()
  await second.ensure()

  assert.equal(first.isSchedulerLeader(), true)
  assert.equal(second.isSchedulerLeader(), false)

  first.stop()
  await waitFor(() => second.isSchedulerLeader())
  const status = await second.status()
  assert.equal(status.daemon?.leader, true)
  assert.equal(status.daemon?.clients, 1)
})

test('daemon：最后一个宿主断开后按 idle 退出并删掉 socket', async (t) => {
  const paths = tempPaths(t)
  const exits: number[] = []
  const daemon = new WatchdogDaemon({
    socket: paths.socket,
    log: paths.log,
    idleMs: 120,
    memoryDir: '.lemon',
    config: CONFIG,
    exit: (code) => exits.push(code),
  })
  assert.equal(await daemon.listen(), 'started')
  daemon.start()
  assert.equal(existsSync(paths.socket), true)
  daemon.scheduleIdleStop()

  await waitFor(() => exits.length > 0)
  assert.deepEqual(exits, [0])
  assert.equal(existsSync(paths.socket), false)
})

test('客户端：daemon 没起来时如实报错，不悄悄本地跑', async (t) => {
  const paths = tempPaths(t)
  const workspace = tempWorkspace(t)
  const client = makeClient(paths, workspace)
  t.after(() => client.stop())
  await client.ensure()
  await assert.rejects(() => client.status(), /后台调度进程没有运行/)
  await assert.rejects(() => client.list(), /后台调度进程没有运行/)
})

test('客户端：daemon 中途退出后请求失败，重连到新 daemon 能恢复', async (t) => {
  const paths = tempPaths(t)
  const workspace = tempWorkspace(t)
  const firstDaemon = makeDaemon(paths)
  assert.equal(await firstDaemon.listen(), 'started')
  firstDaemon.start()

  const client = makeClient(paths, workspace)
  t.after(() => client.stop())
  await client.ensure()
  assert.equal((await client.status()).workspaces.length, 1)

  await firstDaemon.shutdown('restart')
  await assert.rejects(() => client.list(), /断开了|没有运行|EPIPE/)
  // 等客户端的 close 事件处理完，再拉第二个 daemon。
  await new Promise((resolve) => setTimeout(resolve, 30))

  const secondDaemon = makeDaemon(paths)
  t.after(() => void secondDaemon.shutdown('test'))
  assert.equal(await secondDaemon.listen(), 'started')
  secondDaemon.start()
  await client.ensure()
  await waitFor(async () => (await client.list()).length === 1)
})

test('daemon：新插件发现空闲旧 daemon 时自动替换', async (t) => {
  const paths = tempPaths(t)
  const workspace = tempWorkspace(t)
  const exits: number[] = []
  const daemon = new WatchdogDaemon({
    socket: paths.socket,
    log: paths.log,
    memoryDir: '.lemon',
    config: CONFIG,
    exit: (code) => exits.push(code),
  })
  assert.equal(await daemon.listen(), 'started')
  daemon.start()

  const client = new WatchdogClient({
    workspaces: () => [workspace],
    memoryDir: '.lemon',
    config: CONFIG,
    spawn: false,
    paths,
    build: 'next-build',
  })
  t.after(() => client.stop())
  await client.ensure()
  await waitFor(() => exits.length > 0)
  assert.deepEqual(exits, [0])
  assert.equal(existsSync(paths.socket), false)
})

test('daemon：有任务运行时延后替换旧 daemon', async (t) => {
  const paths = tempPaths(t)
  const workspace = tempWorkspace(t)
  const exits: number[] = []
  const daemon = new WatchdogDaemon({
    socket: paths.socket,
    log: paths.log,
    drainMs: 10,
    memoryDir: '.lemon',
    config: CONFIG,
    run: () => ({
      child: { pid: 12345 } as unknown as import('node:child_process').ChildProcess,
      promise: new Promise<never>(() => {}),
    }),
    exit: (code) => exits.push(code),
  })
  assert.equal(await daemon.listen(), 'started')
  daemon.start()

  const first = makeClient(paths, workspace)
  t.after(() => first.stop())
  await first.ensure()
  await first.runManual('demo')

  const second = new WatchdogClient({
    workspaces: () => [workspace],
    memoryDir: '.lemon',
    config: CONFIG,
    spawn: false,
    paths,
    build: 'next-build',
  })
  t.after(() => second.stop())
  await second.ensure()
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.deepEqual(exits, [])
  t.after(() => void daemon.shutdown('test'))
})

test('协议：socket 和日志名优先用 LEMON_WATCHDOG_PROFILE', () => {
  const paths = runtimePaths({
    LEMON_WATCHDOG_HOME: '/tmp/lemon-profile-home',
    LEMON_WATCHDOG_PROFILE: 'desk',
    DSH_PROFILE: 'web',
  } as NodeJS.ProcessEnv)
  assert.ok(paths.socket.endsWith('desk.sock'), paths.socket)
  assert.ok(paths.log.endsWith('desk.log'), paths.log)
})

test('daemon：同一 socket 起第二个实例会直接让路，不删活的 daemon', async (t) => {
  const paths = tempPaths(t)
  const first = makeDaemon(paths)
  t.after(() => void first.shutdown('test'))
  assert.equal(await first.listen(), 'started')
  first.start()

  const second = makeDaemon(paths)
  t.after(() => void second.shutdown('test'))
  assert.equal(await second.listen(), 'already-running')
  assert.equal(await askDaemonPid(paths.socket), process.pid)
  assert.equal(existsSync(paths.socket), true)
})

test('daemon：有宿主连着时 idle 计时不退出，断开后才退出', async (t) => {
  const paths = tempPaths(t)
  const exits: number[] = []
  const daemon = new WatchdogDaemon({
    socket: paths.socket,
    log: paths.log,
    idleMs: 100,
    memoryDir: '.lemon',
    config: CONFIG,
    exit: (code) => exits.push(code),
  })
  assert.equal(await daemon.listen(), 'started')
  daemon.start()

  const client = makeClient(paths, tempWorkspace(t))
  t.after(() => client.stop())
  await client.ensure()

  daemon.scheduleIdleStop()
  await new Promise((resolve) => setTimeout(resolve, 350))
  assert.deepEqual(exits, [], '还有宿主连着时不能退出')

  client.stop()
  await waitFor(() => exits.length > 0)
  assert.deepEqual(exits, [0])
})

test('客户端：连不上时不冒充 leader，worker 定时调度应停摆', async (t) => {
  const paths = tempPaths(t)
  const client = makeClient(paths, tempWorkspace(t))
  t.after(() => client.stop())
  // ensure 本身不抛：它只是尝试连一下；真正的错误在具体请求上。
  await client.ensure()
  await assert.rejects(() => client.status(), /后台调度进程没有运行/)
  assert.equal(client.isSchedulerLeader(), false)
})

test('daemon：daemon 级配置只认第一个连上的宿主', async (t) => {
  const paths = tempPaths(t)
  const workspace = tempWorkspace(t)
  const daemon = makeDaemon(paths)
  t.after(() => void daemon.shutdown('test'))
  assert.equal(await daemon.listen(), 'started')
  daemon.start()

  const first = makeClient(paths, workspace)
  t.after(() => first.stop())
  await first.ensure()

  const second = new WatchdogClient({
    workspaces: () => [workspace],
    memoryDir: '.other',
    config: CONFIG,
    spawn: false,
    paths,
  })
  t.after(() => second.stop())
  await second.ensure()

  // 如果后连的宿主能改 memoryDir，.other 下面没有任务，列表会变空。
  assert.deepEqual((await first.list()).map((job) => job.name), ['demo'])
})

test('协议：LineDecoder 只限制单行大小，不限制一次收到的总量', () => {
  const decoder = new LineDecoder()
  assert.deepEqual(decoder.push('a\nb\n'), ['a', 'b'])
  const many = ('x'.repeat(1024) + '\n').repeat(5000)
  assert.equal(decoder.push(many).length, 5000)
  assert.throws(() => new LineDecoder().push('y'.repeat(MAX_LINE_BYTES + 1)), /单行消息超过/)
})

test('客户端：第一次请求会自己等 daemon 连上，不立刻报错', async (t) => {
  const paths = tempPaths(t)
  const workspace = tempWorkspace(t)
  const daemon = makeDaemon(paths)
  t.after(() => void daemon.shutdown('test'))
  assert.equal(await daemon.listen(), 'started')
  daemon.start()

  // 不调 ensure()，直接拉列表：过去这里会立刻抛“没有连上”，面板要等 5 秒轮询。
  const client = makeClient(paths, workspace)
  t.after(() => client.stop())
  assert.deepEqual((await client.list()).map((job) => job.name), ['demo'])
})

test('客户端：hello 时工作区还没就绪，会在 1 秒内补推', async (t) => {
  const paths = tempPaths(t)
  const workspace = tempWorkspace(t)
  const daemon = makeDaemon(paths)
  t.after(() => void daemon.shutdown('test'))
  assert.equal(await daemon.listen(), 'started')
  daemon.start()

  let ready = false
  const client = new WatchdogClient({
    workspaces: () => (ready ? [workspace] : []),
    memoryDir: '.lemon',
    config: CONFIG,
    spawn: false,
    paths,
  })
  t.after(() => client.stop())
  await client.ensure()
  assert.deepEqual(await client.list(), [])

  ready = true
  await waitFor(async () => (await client.list()).length === 1, 3_000)
})
