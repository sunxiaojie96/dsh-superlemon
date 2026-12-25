import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { CronError, nextCronTime, parseCron } from '../src/host/watchdog/cron.ts'
import { loadWorkspaceJobs, loadWorkspaceJobsDetailed, tokenizeCommand, watchdogDirs } from '../src/host/watchdog/jobs.ts'
import { runScript, type RunScriptOptions, type ScriptResult } from '../src/host/watchdog/runner.ts'
import { WatchdogScheduler, type WatchdogPluginConfig } from '../src/host/watchdog/daemon/scheduler.ts'
import { pruneLedger, pruneLogs } from '../src/host/watchdog/ledger.ts'
import { readState, writeState, stateFile, emptyState, emptyJobState } from '../src/host/watchdog/state.ts'
import { appendRunRecord } from '../src/host/worker/runs.ts'

function tempWorkspace(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'lemon-watchdog-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  })
  return dir
}

function writeJob(workspace: string, name: string, yaml: string): void {
  const dir = join(workspace, '.lemon', 'jobs', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'job.yml'), yaml)
}

function writeWorkerRun(
  workspace: string,
  worker: string,
  runId: string,
  ts: string,
  outcome: 'success' | 'failure' = 'success',
): void {
  const dir = join(workspace, '.lemon', 'workers', worker)
  mkdirSync(dir, { recursive: true })
  appendRunRecord(dir, {
    v: 1,
    runId,
    ts,
    trigger: 'cron',
    outcome,
    durationMs: 1000,
    sessionId: `session-${runId}`,
    text: outcome,
    reply: outcome,
    note: '',
    usage: null,
    model: null,
    truncated: false,
  })
}

interface RecordingRunner {
  calls: RunScriptOptions[]
  run: (options: RunScriptOptions) => { child: ChildProcess; promise: Promise<ScriptResult> }
  completeLast: (result: ScriptResult) => void
}

function recordingRunner(): RecordingRunner {
  const calls: RunScriptOptions[] = []
  const resolvers: ((result: ScriptResult) => void)[] = []
  return {
    calls,
    run(options) {
      calls.push(options)
      const promise = new Promise<ScriptResult>((resolve) => {
        resolvers.push(resolve)
      })
      const pid = 10_000 + calls.length
      return { child: { pid } as unknown as ChildProcess, promise }
    },
    completeLast(result) {
      resolvers.shift()?.(result)
    },
  }
}

function makeService(
  workspace: string,
  overrides: Partial<WatchdogPluginConfig> = {},
): {
  service: WatchdogScheduler
  runner: RecordingRunner
  clock: { now: Date }
} {
  const runner = recordingRunner()
  const clock = { now: new Date(2026, 11, 6, 12, 0, 0) }
  const service = new WatchdogScheduler({
    workspaces: () => [workspace],
    memoryDir: '.lemon',
    config: { enabled: true, maxConcurrent: 2, minAvailableMb: 0, ...overrides },
    now: () => new Date(clock.now.getTime()),
    availableMb: () => 4096,
    run: runner.run,
  })
  return { service, runner, clock }
}

const successResult: ScriptResult = {
  outcome: 'success',
  exitCode: 0,
  signal: null,
  durationMs: 5,
  note: null,
}

function tick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

test('cron：解析、下一次触发和非法表达式', () => {
  const schedule = parseCron('*/15 9-17 * * 1-5')
  const at = nextCronTime(schedule, new Date(2026, 11, 7, 9, 0, 0))
  assert.equal(at.getHours(), 9)
  assert.equal(at.getMinutes(), 15)

  const everyMinute = nextCronTime(parseCron('* * * * *'), new Date(2026, 11, 6, 14, 34, 30))
  assert.equal(everyMinute.getHours(), 14)
  assert.equal(everyMinute.getMinutes(), 35)
  assert.equal(everyMinute.getSeconds(), 0)

  const daily = nextCronTime(parseCron('30 9 * * *'), new Date(2026, 11, 6, 12, 0, 0))
  assert.equal(daily.getDate(), 7)
  assert.equal(daily.getHours(), 9)
  assert.equal(daily.getMinutes(), 30)

  const weekend = parseCron('0 0 * * 1-5')
  const monday = nextCronTime(weekend, new Date(2026, 11, 5, 12, 0, 0))
  assert.equal(monday.getDay(), 1)
  assert.equal(monday.getDate(), 7)

  // 日与星期都受限时取“或”：12 月 7 日是周一，优先于 1 月 1 日。
  const orSchedule = parseCron('0 0 1 * 1')
  const orNext = nextCronTime(orSchedule, new Date(2026, 11, 6, 12, 0, 0))
  assert.equal(orNext.getTime(), new Date(2026, 11, 7, 0, 0, 0, 0).getTime())

  assert.throws(() => parseCron('* * *'), CronError)
  assert.throws(() => parseCron('60 * * * *'), CronError)
  assert.throws(() => parseCron('*/0 * * * *'), CronError)
  assert.throws(() => parseCron('* * 0 * *'), CronError)
})

test('job 定义：tokenize、加载校验和问题可见', (t) => {
  const workspace = tempWorkspace(t)
  writeJob(
    workspace,
    'demo',
    [
      'description: 演示任务',
      'command: /bin/echo "hello world"',
      'schedule: "*/5 * * * *"',
      'timeout_minutes: 3',
      'enabled: true',
      'alert_on_failure: false',
    ].join('\n'),
  )
  const jobs = loadWorkspaceJobs(workspace)
  assert.equal(jobs.length, 1)
  const job = jobs[0]
  assert.ok(job !== undefined)
  assert.equal(job.name, 'demo')
  assert.deepEqual(job.argv, ['/bin/echo', 'hello world'])
  assert.equal(job.timeoutMinutes, 3)
  assert.equal(job.alertOnFailure, false)
  assert.deepEqual(job.problems, [])
  assert.equal(job.trigger.kind, 'cron')
  assert.deepEqual(
    watchdogDirs(workspace),
    {
      jobs: join(workspace, '.lemon', 'jobs'),
      runtime: join(workspace, '.lemon', 'runtime', 'jobs'),
    },
  )
})

test('job 定义：坏 schedule、缺命令、不存在的命令都能报出来', (t) => {
  const workspace = tempWorkspace(t)
  writeJob(workspace, 'bad-schedule', ['command: /bin/echo ok', 'schedule: "not a cron"'].join('\n'))
  writeJob(workspace, 'bad-command', ['schedule: "* * * * *"'].join('\n'))
  writeJob(workspace, 'missing-binary', ['command: /definitely/not/here', 'schedule: "* * * * *"'].join('\n'))
  const jobs = loadWorkspaceJobs(workspace)
  assert.equal(jobs.length, 3)
  const byName = (name: string): readonly string[] => jobs.find((job) => job.name === name)?.problems ?? []
  assert.ok(byName('bad-schedule').some((problem) => problem.includes('schedule 无效')))
  assert.ok(byName('bad-command').some((problem) => problem.includes('command 必填')))
  assert.ok(byName('missing-binary').some((problem) => problem.includes('命令不存在')))
})

test('job 定义：读取任务目录失败不会伪装成空列表，恢复后自动重试', (t) => {
  const workspace = tempWorkspace(t)
  const jobsPath = join(workspace, '.lemon', 'jobs')
  mkdirSync(join(workspace, '.lemon'), { recursive: true })
  writeFileSync(jobsPath, 'not a directory')

  const failed = loadWorkspaceJobsDetailed(workspace)
  assert.equal(failed.jobs.length, 0)
  assert.ok(failed.error?.includes('无法读取脚本任务目录') === true)

  const { service } = makeService(workspace)
  assert.equal(service.list().length, 0)
  assert.ok(service.status().workspaces[0]?.error?.includes('无法读取脚本任务目录') === true)

  // 恢复目录并写入任务：不依赖目录 mtime 变化，错误状态本身会触发重试。
  rmSync(jobsPath, { force: true })
  writeJob(workspace, 'recovered', ['command: /bin/echo ok', 'schedule: "* * * * *"'].join('\n'))
  assert.deepEqual(service.list().map((row) => row.name), ['recovered'])
  assert.equal(service.status().workspaces[0]?.error, null)
})

test('trigger：默认 cron，file-change 解析 watch，worker-done 解析 worker_done', (t) => {
  const workspace = tempWorkspace(t)
  writeJob(workspace, 'default', ['command: /bin/echo ok', 'schedule: "* * * * *"'].join('\n'))
  writeJob(
    workspace,
    'file',
    [
      'command: /bin/echo ok',
      'trigger: file-change',
      'schedule: "* * * * *"',
      'watch:',
      '  path: inbox',
      '  recursive: true',
      '  patterns: ["*.csv"]',
      '  ignore: ["*.tmp"]',
      '  settle_seconds: 30',
    ].join('\n'),
  )
  writeJob(workspace, 'file-missing', ['command: /bin/echo ok', 'trigger: file-change'].join('\n'))
  writeJob(
    workspace,
    'worker',
    [
      'command: /bin/echo ok',
      'trigger: worker-done',
      'worker_done:',
      '  after: producer',
      '  on: failure',
    ].join('\n'),
  )
  writeJob(workspace, 'worker-missing', ['command: /bin/echo ok', 'trigger: worker-done'].join('\n'))
  writeJob(
    workspace,
    'job-after',
    [
      'command: /bin/echo ok',
      'trigger: job-done',
      'job_done:',
      '  after: producer-job',
      '  on: [failure, timeout]',
    ].join('\n'),
  )
  writeJob(
    workspace,
    'job-self',
    ['command: /bin/echo ok', 'trigger: job-done', 'job_done:', '  after: job-self'].join('\n'),
  )
  writeJob(workspace, 'bad', ['command: /bin/echo ok', 'trigger: nope', 'schedule: "* * * * *"'].join('\n'))
  const jobs = loadWorkspaceJobs(workspace)
  const byName = (name: string) => jobs.find((job) => job.name === name)
  assert.equal(byName('default')?.trigger.kind, 'cron')
  assert.equal(byName('file')?.trigger.kind, 'file-change')
  const file = byName('file')?.trigger
  if (file !== undefined && file.kind === 'file-change') {
    assert.equal(file.watch.rawPath, 'inbox')
    assert.equal(file.watch.recursive, true)
    assert.deepEqual(file.watch.patterns, ['*.csv'])
    assert.deepEqual(file.watch.ignore, ['*.tmp'])
    assert.equal(file.watch.settleSeconds, 30)
  }
  assert.ok(byName('file-missing')?.problems.some((problem) => problem.includes('watch')))
  const worker = byName('worker')?.trigger
  assert.equal(worker?.kind, 'worker-done')
  if (worker !== undefined && worker.kind === 'worker-done') {
    assert.equal(worker.after, 'producer')
    assert.equal(worker.rawAfter, 'producer')
    assert.equal(worker.on, 'failure')
    assert.equal(worker.workerDir, join(workspace, '.lemon', 'workers', 'producer'))
  }
  assert.ok(byName('worker-missing')?.problems.some((problem) => problem.includes('after')))
  const jobAfter = byName('job-after')?.trigger
  assert.equal(jobAfter?.kind, 'job-done')
  if (jobAfter !== undefined && jobAfter.kind === 'job-done') {
    assert.equal(jobAfter.after, 'producer-job')
    assert.deepEqual(jobAfter.on, ['failure', 'timeout'])
  }
  assert.ok(byName('job-self')?.problems.some((problem) => problem.includes('不能指向任务自己')))
  assert.ok(byName('bad')?.problems.some((problem) => problem.includes('trigger 只能是')))
})

test('state：旧 lastMinute 迁移成 trigger.delivered，不会在同一分钟补跑', async (t) => {
  const workspace = tempWorkspace(t)
  writeJob(workspace, 'tick', ['command: /bin/echo tick', 'schedule: "* * * * *"'].join('\n'))
  const runtime = join(workspace, '.lemon', 'runtime', 'jobs')
  mkdirSync(runtime, { recursive: true })
  writeFileSync(
    stateFile(runtime),
    `${JSON.stringify({
      schema: 1,
      jobs: { tick: { ...emptyJobState(), lastMinute: '2026-12-06T12:01' } },
    })}\n`,
  )

  const { service, runner, clock } = makeService(workspace)
  t.after(() => service.stop())
  service.start()
  clock.now = new Date(2026, 11, 6, 12, 1, 30)
  await service.dispatch()
  assert.equal(runner.calls.length, 0)
  clock.now = new Date(2026, 11, 6, 12, 2, 0, 500)
  await service.dispatch()
  assert.equal(runner.calls.length, 1)
})

test('宿主重启恢复：pid 被复用且超过运行窗口时按中断处理', async (t) => {
  const workspace = tempWorkspace(t)
  writeJob(workspace, 'tick', ['command: /bin/echo tick', 'schedule: "0 9 * * *"'].join('\n'))
  const runtime = join(workspace, '.lemon', 'runtime', 'jobs')
  mkdirSync(join(runtime, 'logs', 'tick'), { recursive: true })
  const log = join(runtime, 'logs', 'tick', '2026-12-06.log')
  writeFileSync(log, '')

  const state = emptyState()
  state.jobs.tick = {
    ...emptyJobState(),
    trigger: {
      signature: 'cron:0 9 * * *',
      delivered: '2026-12-06T09:00',
      deliveredAt: null,
      pending: null,
    },
    // pid 用测试进程自己：它活着，但 startedAt 早已超过 timeoutMs + 宽限，
    // 说明这个 pid 是被复用的，不能一直占着运行中。
    active: {
      runId: 'old-run',
      pid: process.pid,
      startedAt: new Date(2026, 11, 6, 12, 0, 0).toISOString(),
      log,
      timeoutMs: 60_000,
    },
  }
  writeState(runtime, state)

  const { service, clock } = makeService(workspace)
  t.after(() => service.stop())
  service.start()
  clock.now = new Date(2026, 11, 6, 12, 2, 30)
  await service.dispatch()

  const row = service.list().find((item) => item.name === 'tick')
  assert.equal(row?.lastOutcome, 'interrupted')
  assert.equal(service.status().running.length, 0)
})

test('启动：cron 当前分钟已经到点时不补跑', async (t) => {
  const workspace = tempWorkspace(t)
  writeJob(workspace, 'tick', ['command: /bin/echo tick', 'schedule: "* * * * *"'].join('\n'))
  const runtime = join(workspace, '.lemon', 'runtime', 'jobs')
  mkdirSync(runtime, { recursive: true })
  const state = emptyState()
  state.jobs.tick = {
    ...emptyJobState(),
    trigger: {
      signature: 'cron:* * * * *',
      delivered: '2026-12-06T12:00',
      deliveredAt: null,
      pending: null,
    },
  }
  writeState(runtime, state)

  const { service, runner, clock } = makeService(workspace)
  t.after(() => service.stop())
  clock.now = new Date(2026, 11, 6, 12, 1, 30)
  service.reload()
  await service.dispatch()
  assert.equal(runner.calls.length, 0)
  clock.now = new Date(2026, 11, 6, 12, 2, 0, 500)
  await service.dispatch()
  assert.equal(runner.calls.length, 1)
})

test('宿主重启恢复：pid 被复用且超过运行窗口时按中断处理', async (t) => {
  const workspace = tempWorkspace(t)
  writeJob(workspace, 'tick', ['command: /bin/echo tick', 'schedule: "0 9 * * *"'].join('\n'))
  const runtime = join(workspace, '.lemon', 'runtime', 'jobs')
  mkdirSync(join(runtime, 'logs', 'tick'), { recursive: true })
  const log = join(runtime, 'logs', 'tick', '2026-12-06.log')
  writeFileSync(log, '')

  const state = emptyState()
  state.jobs.tick = {
    ...emptyJobState(),
    trigger: {
      signature: 'cron:0 9 * * *',
      delivered: '2026-12-06T09:00',
      deliveredAt: null,
      pending: null,
    },
    // pid 用测试进程自己：它活着，但 startedAt 早已超过 timeoutMs + 宽限，
    // 说明这个 pid 是被复用的，不能一直占着运行中。
    active: {
      runId: 'old-run',
      pid: process.pid,
      startedAt: new Date(2026, 11, 6, 12, 0, 0).toISOString(),
      log,
      timeoutMs: 60_000,
    },
  }
  writeState(runtime, state)

  const { service, clock } = makeService(workspace)
  t.after(() => service.stop())
  service.start()
  clock.now = new Date(2026, 11, 6, 12, 2, 30)
  await service.dispatch()

  const row = service.list().find((item) => item.name === 'tick')
  assert.equal(row?.lastOutcome, 'interrupted')
  assert.equal(service.status().running.length, 0)
})

test('重启：daemon 先启动、工作区后注册时补做对账', (t) => {
  const workspace = tempWorkspace(t)
  writeJob(workspace, 'tick', ['command: /bin/echo tick', 'schedule: "* * * * *"'].join('\n'))
  const runtime = join(workspace, '.lemon', 'runtime', 'jobs')
  mkdirSync(runtime, { recursive: true })
  const log = join(runtime, 'logs', 'old.log')
  const state = emptyState()
  state.jobs.tick = {
    ...emptyJobState(),
    active: {
      runId: 'old-run',
      pid: null,
      startedAt: new Date(2026, 11, 6, 12, 0, 0).toISOString(),
      log,
      timeoutMs: 60_000,
    },
  }
  writeState(runtime, state)

  const list: string[] = []
  const service = new WatchdogScheduler({
    workspaces: () => list,
    memoryDir: '.lemon',
    config: { enabled: true, maxConcurrent: 2, minAvailableMb: 0 },
    now: () => new Date(2026, 11, 6, 12, 2, 30),
    availableMb: () => 4096,
    run: recordingRunner().run,
  })
  t.after(() => service.stop())
  service.start()
  list.push(workspace)
  service.reload()

  const row = service.list().find((item) => item.name === 'tick')
  assert.equal(row?.lastOutcome, 'interrupted')
  assert.equal(service.status().running.length, 0)
})

test('runManual：daemon 刚启动、工作区还没注册时先 reload 再找任务', async (t) => {
  const workspace = tempWorkspace(t)
  writeJob(workspace, 'tick', ['command: /bin/echo tick', 'schedule: "0 9 * * *"'].join('\n'))
  const list: string[] = []
  const service = new WatchdogScheduler({
    workspaces: () => list,
    memoryDir: '.lemon',
    config: { enabled: true, maxConcurrent: 2, minAvailableMb: 0 },
    now: () => new Date(2026, 11, 6, 12, 0, 0),
    availableMb: () => 4096,
    run: recordingRunner().run,
  })
  t.after(() => service.stop())
  list.push(workspace)
  const result = service.runManual('tick')
  assert.ok(result.runId.startsWith('tick-'))
  await tick()
})

test('重启恢复：recovered 进程结束后会被下一次轮询判成 interrupted', async (t) => {
  const workspace = tempWorkspace(t)
  writeJob(workspace, 'tick', ['command: /bin/echo tick', 'schedule: "0 9 * * *"'].join('\n'))
  const runtime = join(workspace, '.lemon', 'runtime', 'jobs')
  mkdirSync(runtime, { recursive: true })
  const child = spawn('sleep', ['0.4'], { detached: true, stdio: 'ignore' })
  const state = emptyState()
  state.jobs.tick = {
    ...emptyJobState(),
    active: {
      runId: 'alive-run',
      pid: child.pid ?? null,
      startedAt: new Date().toISOString(),
      log: join(runtime, 'logs', 'alive.log'),
      timeoutMs: 60_000,
    },
  }
  writeState(runtime, state)

  const service = new WatchdogScheduler({
    workspaces: () => [workspace],
    memoryDir: '.lemon',
    config: { enabled: true, maxConcurrent: 2, minAvailableMb: 0 },
    now: () => new Date(),
    availableMb: () => 4096,
    run: recordingRunner().run,
  })
  t.after(() => {
    service.stop()
    child.kill()
  })
  service.start()
  assert.equal(service.status().running.length, 1)
  await new Promise((resolve) => setTimeout(resolve, 6_500))
  assert.equal(service.status().running.length, 0)
  const row = service.list().find((item) => item.name === 'tick')
  assert.equal(row?.lastOutcome, 'interrupted')
})

test('file-change：基线不补跑，稳定窗口后只跑一次，新变化再跑', async (t) => {
  const workspace = tempWorkspace(t)
  const inbox = join(workspace, 'inbox')
  mkdirSync(inbox, { recursive: true })
  writeJob(
    workspace,
    'pick',
    ['command: /bin/echo pick', 'trigger: file-change', 'watch:', '  path: inbox', '  settle_seconds: 30'].join('\n'),
  )
  const { service, runner, clock } = makeService(workspace)
  t.after(() => service.stop())
  writeFileSync(join(inbox, 'old.txt'), 'old')
  clock.now = new Date(2026, 11, 6, 12, 0, 5)
  service.start()

  // 启动时只建基线：目录里已有的文件不补跑。
  clock.now = new Date(2026, 11, 6, 12, 0, 6)
  await service.dispatch()
  assert.equal(runner.calls.length, 0)

  // 12:00:10 出现变化，30 秒稳定窗口内不跑。
  writeFileSync(join(inbox, 'new.txt'), 'one')
  clock.now = new Date(2026, 11, 6, 12, 0, 10)
  await service.dispatch()
  clock.now = new Date(2026, 11, 6, 12, 0, 39)
  await service.dispatch()
  assert.equal(runner.calls.length, 0)

  clock.now = new Date(2026, 11, 6, 12, 0, 40)
  await service.dispatch()
  assert.equal(runner.calls.length, 1)
  const first = runner.calls[0]
  assert.equal(first?.env?.LEMON_WATCHDOG_TRIGGER, 'file-change')
  assert.equal(first?.env?.LEMON_WATCHDOG_TRIGGER_KEY, inbox)
  assert.equal(first?.env?.LEMON_WATCHDOG_TRIGGER_PATH, inbox)

  runner.completeLast(successResult)
  await tick()
  clock.now = new Date(2026, 11, 6, 12, 0, 45)
  await service.dispatch()
  assert.equal(runner.calls.length, 1, '同一版本不能重复触发')

  // 新变化重新计时，到点后再跑一次。
  writeFileSync(join(inbox, 'new.txt'), 'two-two')
  clock.now = new Date(2026, 11, 6, 12, 0, 50)
  await service.dispatch()
  clock.now = new Date(2026, 11, 6, 12, 1, 25)
  await service.dispatch()
  assert.equal(runner.calls.length, 2)
  const row = service.list().find((item) => item.name === 'pick')
  assert.equal(row?.trigger, 'file-change')
  const state = readState(join(workspace, '.lemon', 'runtime', 'jobs'))
  assert.equal(state.jobs.pick?.lastTrigger, 'file-change')
})

test('file-change：patterns、ignore 和非递归不触发无关变化', async (t) => {
  const workspace = tempWorkspace(t)
  const inbox = join(workspace, 'inbox')
  mkdirSync(join(inbox, 'sub'), { recursive: true })
  writeJob(
    workspace,
    'scan',
    [
      'command: /bin/echo scan',
      'trigger: file-change',
      'watch:',
      '  path: inbox',
      '  recursive: false',
      '  patterns: ["*.csv"]',
      '  ignore: ["skip-*"]',
      '  settle_seconds: 0',
    ].join('\n'),
  )
  const { service, runner, clock } = makeService(workspace)
  t.after(() => service.stop())
  service.start()

  writeFileSync(join(inbox, 'a.csv'), 'a')
  clock.now = new Date(2026, 11, 6, 12, 0, 1)
  await service.dispatch()
  assert.equal(runner.calls.length, 1)
  runner.completeLast(successResult)
  await tick()

  writeFileSync(join(inbox, 'skip-a.csv'), 'skip')
  writeFileSync(join(inbox, 'sub', 'b.csv'), 'b')
  clock.now = new Date(2026, 11, 6, 12, 0, 2)
  await service.dispatch()
  assert.equal(runner.calls.length, 1, 'ignore 和非递归子目录都不能触发')

  writeFileSync(join(inbox, 'c.csv'), 'c')
  clock.now = new Date(2026, 11, 6, 12, 0, 3)
  await service.dispatch()
  assert.equal(runner.calls.length, 2)
})


test('file-change：待处理的变化跨重启保留，稳定后补跑一次', async (t) => {
  const workspace = tempWorkspace(t)
  const inbox = join(workspace, 'inbox')
  mkdirSync(inbox, { recursive: true })
  writeJob(
    workspace,
    'resume',
    ['command: /bin/echo resume', 'trigger: file-change', 'watch:', '  path: inbox', '  settle_seconds: 30'].join('\n'),
  )
  const first = makeService(workspace)
  t.after(() => first.service.stop())
  first.clock.now = new Date(2026, 11, 6, 12, 0, 0)
  first.service.start()
  writeFileSync(join(inbox, 'a.txt'), 'a')
  first.clock.now = new Date(2026, 11, 6, 12, 0, 10)
  await first.service.dispatch()
  assert.equal(first.runner.calls.length, 0)
  first.service.stop()

  const second = makeService(workspace)
  t.after(() => second.service.stop())
  second.clock.now = new Date(2026, 11, 6, 12, 0, 20)
  second.service.start()
  second.clock.now = new Date(2026, 11, 6, 12, 0, 40)
  await second.service.dispatch()
  assert.equal(second.runner.calls.length, 1)
  assert.equal(second.runner.calls[0]?.env?.LEMON_WATCHDOG_TRIGGER, 'file-change')
})

test('创建任务：file-change 生成 watch 配置，worker-done 生成 worker_done 配置', (t) => {
  const workspace = tempWorkspace(t)
  const { service } = makeService(workspace)
  t.after(() => service.stop())
  service.reload()

  const created = service.createJob({
    name: 'inbox',
    trigger: 'file-change',
    watch: { path: 'inbox', recursive: true, patterns: ['*.csv'], ignore: ['*.tmp'], settleSeconds: 30 },
  })
  assert.equal(created.trigger, 'file-change')
  assert.equal(created.nextRunAt, null)
  const yml = readFileSync(created.yml, 'utf8')
  assert.match(yml, /trigger: file-change/)
  assert.match(yml, /watch:/)
  assert.match(yml, /path: "inbox"/)
  assert.match(yml, /recursive: true/)
  assert.match(yml, /patterns: \["\*\.csv"\]/)
  assert.match(yml, /settle_seconds: 30/)
  assert.doesNotMatch(yml, /^schedule:/m)

  const row = service.list().find((item) => item.name === 'inbox')
  assert.ok(row !== undefined)
  assert.equal(row.trigger, 'file-change')
  assert.equal(row.schedule, '')
  assert.deepEqual(row.fileChange, {
    path: 'inbox',
    recursive: true,
    patterns: ['*.csv'],
    ignore: ['*.tmp'],
    settleSeconds: 30,
  })
  assert.deepEqual(row.problems, [])

  const createdWorker = service.createJob({
    name: 'after-producer',
    trigger: 'worker-done',
    workerDone: { after: 'producer', on: 'failure' },
  })
  assert.equal(createdWorker.trigger, 'worker-done')
  assert.equal(createdWorker.nextRunAt, null)
  const workerYml = readFileSync(createdWorker.yml, 'utf8')
  assert.match(workerYml, /trigger: worker-done/)
  assert.match(workerYml, /worker_done:/)
  assert.match(workerYml, /after: "producer"/)
  assert.match(workerYml, /on: failure/)
  assert.doesNotMatch(workerYml, /^schedule:/m)
  const workerRow = service.list().find((item) => item.name === 'after-producer')
  assert.ok(workerRow !== undefined)
  assert.equal(workerRow.trigger, 'worker-done')
  assert.deepEqual(workerRow.workerDone, { after: 'producer', on: 'failure' })

  const createdJob = service.createJob({
    name: 'after-job',
    trigger: 'job-done',
    jobDone: { after: 'producer-job', on: ['failure', 'timeout'] },
  })
  assert.equal(createdJob.trigger, 'job-done')
  assert.equal(createdJob.nextRunAt, null)
  const jobYml = readFileSync(createdJob.yml, 'utf8')
  assert.match(jobYml, /trigger: job-done/)
  assert.match(jobYml, /job_done:/)
  assert.match(jobYml, /after: "producer-job"/)
  assert.match(jobYml, /on: \[failure, timeout\]/)
  assert.doesNotMatch(jobYml, /^schedule:/m)
  const jobRow = service.list().find((item) => item.name === 'after-job')
  assert.ok(jobRow !== undefined)
  assert.equal(jobRow.trigger, 'job-done')
  assert.deepEqual(jobRow.jobDone, { after: 'producer-job', on: ['failure', 'timeout'] })

  assert.throws(
    () => service.createJob({ name: 'missing-after', trigger: 'worker-done' }),
    /workerDone\.after/,
  )
  assert.throws(
    () => service.createJob({ name: 'missing-job-after', trigger: 'job-done' }),
    /jobDone\.after/,
  )
  assert.throws(
    () => service.createJob({ name: 'self-after', trigger: 'job-done', jobDone: { after: 'self-after' } }),
    /不能指向任务自己/,
  )
  assert.throws(
    () => service.createJob({ name: 'no-watch', trigger: 'file-change' }),
    /watch\.path/,
  )
})

test('job-done：上游 job 完成后触发下游 job，按 on 过滤', async (t) => {
  const workspace = tempWorkspace(t)
  writeJob(workspace, 'producer', ['command: /bin/echo ok', 'schedule: "0 9 * * *"'].join('\n'))
  writeJob(
    workspace,
    'consumer-ok',
    ['command: /bin/echo got', 'trigger: job-done', 'job_done:', '  after: producer', '  on: success'].join('\n'),
  )
  writeJob(
    workspace,
    'consumer-fail',
    [
      'command: /bin/echo got',
      'trigger: job-done',
      'job_done:',
      '  after: producer',
      '  on: [failure, timeout]',
    ].join('\n'),
  )
  const { service, runner, clock } = makeService(workspace)
  t.after(() => service.stop())
  service.start()
  service.reload()
  // 先 dispatch 一次 prime 水位：启动前已有的台账不算新事件。
  await service.dispatch()

  service.runManual('producer')
  assert.equal(runner.calls.length, 1)
  runner.completeLast(successResult)
  await tick()
  await tick()

  clock.now = new Date(clock.now.getTime() + 6_000)
  await service.dispatch()
  assert.equal(runner.calls.length, 2)
  assert.equal(runner.calls[1]?.env.LEMON_WATCHDOG_JOB, 'consumer-ok')
  assert.equal(runner.calls[1]?.env.LEMON_WATCHDOG_TRIGGER, 'job-done')
  runner.completeLast(successResult)
  await tick()
  await tick()

  // 上游失败：只该触发 consumer-fail。
  service.runManual('producer')
  assert.equal(runner.calls.length, 3)
  runner.completeLast({ ...successResult, outcome: 'failure', exitCode: 1 })
  await tick()
  await tick()
  clock.now = new Date(clock.now.getTime() + 6_000)
  await service.dispatch()
  assert.equal(runner.calls.length, 4)
  assert.equal(runner.calls[3]?.env.LEMON_WATCHDOG_JOB, 'consumer-fail')
})

test('job-done：下游按 ready / idle 业务信号条件触发，并记录到状态与台账', async (t) => {
  const workspace = tempWorkspace(t)
  writeJob(workspace, 'producer', ['command: /bin/echo ok', 'schedule: "0 9 * * *"'].join('\n'))
  writeJob(
    workspace,
    'consumer-ready',
    ['command: /bin/echo ready', 'trigger: job-done', 'job_done:', '  after: producer', '  on: ready'].join('\n'),
  )
  writeJob(
    workspace,
    'consumer-idle',
    ['command: /bin/echo idle', 'trigger: job-done', 'job_done:', '  after: producer', '  on: idle'].join('\n'),
  )
  writeJob(
    workspace,
    'consumer-success',
    ['command: /bin/echo ok', 'trigger: job-done', 'job_done:', '  after: producer', '  on: success'].join('\n'),
  )
  const { service, runner, clock } = makeService(workspace)
  t.after(() => service.stop())
  service.start()
  service.reload()
  await service.dispatch()

  // 成功且 ready：只触发 ready 和 success 两个下游。
  service.runManual('producer')
  assert.equal(runner.calls.length, 1)
  const signalFile = runner.calls[0]?.env.LEMON_WATCHDOG_SIGNAL_FILE
  assert.ok(signalFile !== undefined && signalFile.endsWith('.signal'))
  writeFileSync(signalFile, 'ready')
  runner.completeLast({ ...successResult, jobSignal: 'ready' })
  await tick()
  await tick()
  assert.equal(existsSync(signalFile), false, '收尾后应清理本次运行的信号文件')
  const producerRow = service.list().find((item) => item.name === 'producer')
  assert.equal(producerRow?.lastOutcome, 'success')
  assert.equal(producerRow?.lastSignal, 'ready')
  const ledgerFile = join(workspace, '.lemon', 'runtime', 'jobs', 'ledger', 'jobs', '2026-12-06.jsonl')
  const ledger = readFileSync(ledgerFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)
  assert.equal(ledger.at(-1)?.jobSignal, 'ready')

  clock.now = new Date(clock.now.getTime() + 6_000)
  await service.dispatch()
  const firstWave = runner.calls.slice(1).map((call) => call.env.LEMON_WATCHDOG_JOB).sort()
  assert.deepEqual(firstWave, ['consumer-ready', 'consumer-success'])
  for (let index = 0; index < 2; index += 1) runner.completeLast(successResult)
  await tick()
  await tick()

  // 成功且 idle：只触发 idle 和 success 两个下游。
  service.runManual('producer')
  runner.completeLast({ ...successResult, jobSignal: 'idle' })
  await tick()
  await tick()
  assert.equal(service.list().find((item) => item.name === 'producer')?.lastSignal, 'idle')
  clock.now = new Date(clock.now.getTime() + 6_000)
  await service.dispatch()
  const secondWave = runner.calls.slice(4).map((call) => call.env.LEMON_WATCHDOG_JOB).sort()
  assert.deepEqual(secondWave, ['consumer-idle', 'consumer-success'])
  for (let index = 0; index < 2; index += 1) runner.completeLast(successResult)
  await tick()
  await tick()

  // 失败运行即使环境里写了 ready，也不携带信号，只按 failure 匹配。
  service.runManual('producer')
  const failedSignalFile = runner.calls[6]?.env.LEMON_WATCHDOG_SIGNAL_FILE
  assert.ok(failedSignalFile !== undefined)
  writeFileSync(failedSignalFile, 'ready')
  runner.completeLast({ ...successResult, outcome: 'failure', exitCode: 1, jobSignal: 'ready' })
  await tick()
  await tick()
  assert.equal(existsSync(failedSignalFile), false, '失败运行也要清理信号文件')
  const failedRow = service.list().find((item) => item.name === 'producer')
  assert.equal(failedRow?.lastOutcome, 'failure')
  assert.equal(failedRow?.lastSignal, null)
  clock.now = new Date(clock.now.getTime() + 6_000)
  await service.dispatch()
  assert.equal(runner.calls.length, 7, '失败运行不应触发 ready / idle / success 下游')
})

test('tokenize：引号、转义和空参数', () => {
  assert.deepEqual(tokenizeCommand('python3 run.py --name "a b"'), ['python3', 'run.py', '--name', 'a b'])
  assert.deepEqual(tokenizeCommand("sh -c 'echo hi'"), ['sh', '-c', 'echo hi'])
  assert.deepEqual(tokenizeCommand('a\\ b c'), ['a b', 'c'])
  assert.deepEqual(tokenizeCommand('printf ""'), ['printf', ''])
  assert.throws(() => tokenizeCommand('echo "unclosed'))
})

test('状态：往返、原子写和损坏文件', (t) => {
  const workspace = tempWorkspace(t)
  const dir = join(workspace, '.lemon', 'runtime', 'jobs')
  mkdirSync(dir, { recursive: true })
  const state = emptyState()
  state.jobs.demo = {
    lastRunAt: '2026-12-06T04:00:00.000Z',
    lastRunId: 'demo-1',
    lastTrigger: 'cron',
    lastLog: '/tmp/demo.log',
    trigger: {
      signature: 'cron:* * * * *',
      delivered: '2026-12-06T12:00',
      deliveredAt: null,
      pending: null,
    },
    lastOutcome: 'success',
    lastSignal: null,
    lastNote: null,
    lastDurationMs: 12,
    active: null,
  }
  writeState(dir, state)
  const loaded = readState(dir)
  assert.equal(loaded.jobs.demo?.lastRunId, 'demo-1')
  assert.equal(loaded.jobs.demo?.lastDurationMs, 12)

  writeFileSync(stateFile(dir), '{broken')
  const recovered = readState(dir)
  assert.deepEqual(recovered.jobs, {})
  assert.ok(readdirSync(dir).some((name) => name.startsWith('state.json.broken-')))
})

test('调度：cron 同分钟只跑一次，执行后写台账和状态', async (t) => {
  const workspace = tempWorkspace(t)
  writeJob(workspace, 'demo', ['command: /bin/echo hi', 'schedule: "* * * * *"'].join('\n'))
  const { service, runner, clock } = makeService(workspace)
  t.after(() => service.stop())

  service.reload()
  const rows = service.list()
  assert.equal(rows.length, 1)
  assert.equal(rows[0]?.nextRunAt, new Date(2026, 11, 6, 12, 1, 0).toISOString())

  clock.now = new Date(2026, 11, 6, 12, 1, 0, 500)
  await service.dispatch()
  assert.equal(runner.calls.length, 1)
  assert.equal(runner.calls[0]?.env.LEMON_WATCHDOG_JOB, 'demo')
  assert.equal(runner.calls[0]?.cwd, workspace)

  runner.completeLast(successResult)
  await tick()
  const runtime = join(workspace, '.lemon', 'runtime', 'jobs')
  const ledger = join(runtime, 'ledger', 'jobs', '2026-12-06.jsonl')
  assert.ok(existsSync(ledger))
  const entries = readFileSync(ledger, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { outcome: string; trigger: string })
  assert.equal(entries.length, 1)
  assert.equal(entries[0]?.outcome, 'success')
  assert.equal(entries[0]?.trigger, 'cron')

  await service.dispatch()
  assert.equal(runner.calls.length, 1, '同一分钟不能重复触发')

  clock.now = new Date(2026, 11, 6, 12, 2, 0, 500)
  await service.dispatch()
  assert.equal(runner.calls.length, 2, '下一分钟应该再触发一次')
  runner.completeLast(successResult)
  await tick()

  const manual = service.runManual('demo')
  assert.ok(manual.runId.startsWith('demo-'))
  runner.completeLast(successResult)
  await tick()
  const allEntries = readFileSync(ledger, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { trigger: string })
  assert.deepEqual(allEntries.map((entry) => entry.trigger), ['cron', 'cron', 'manual'])

  assert.match(service.logs('demo'), /trigger=cron/)
  assert.match(service.logs('demo'), /trigger=manual/)
  // 日志头部用本地可读时间，不再出现 ISO 的 T/Z 形式。
  assert.match(service.logs('demo'), /^===== \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} [+-]\d{2}:\d{2} /m)
  assert.doesNotMatch(service.logs('demo'), /^===== \d{4}-\d{2}-\d{2}T/m)
})

test('调度：并发上限和内存门限会跳过', async (t) => {
  const workspace = tempWorkspace(t)
  writeJob(workspace, 'a', ['command: /bin/echo a', 'schedule: "* * * * *"'].join('\n'))
  writeJob(workspace, 'b', ['command: /bin/echo b', 'schedule: "* * * * *"'].join('\n'))
  const { service, runner, clock } = makeService(workspace, { maxConcurrent: 1 })
  t.after(() => service.stop())
  service.reload()
  clock.now = new Date(2026, 11, 6, 12, 1, 0, 500)
  await service.dispatch()
  assert.equal(runner.calls.length, 1)
  assert.match(service.status().skipNote ?? '', /并发已满/)
  runner.completeLast(successResult)
  await tick()

  // 用独立工作区：同一个 state 文件里 cron 已经消费过 12:01，会让内存门限测试看不到候选。
  const gatedWorkspace = tempWorkspace(t)
  writeJob(gatedWorkspace, 'a', ['command: /bin/echo a', 'schedule: "* * * * *"'].join('\n'))
  writeJob(gatedWorkspace, 'b', ['command: /bin/echo b', 'schedule: "* * * * *"'].join('\n'))
  const gated = makeService(gatedWorkspace, { minAvailableMb: 6000 })
  t.after(() => gated.service.stop())
  gated.service.reload()
  gated.clock.now = new Date(2026, 11, 6, 12, 1, 0, 500)
  await gated.service.dispatch()
  assert.equal(gated.runner.calls.length, 0)
  assert.match(gated.service.status().skipNote ?? '', /可用内存不足/)
})

test('不再写 lock 文件：没有任务的工作区不留下任何东西', (t) => {
  const workspace = tempWorkspace(t)
  const { service } = makeService(workspace)
  t.after(() => service.stop())
  service.start()
  assert.equal(existsSync(join(workspace, '.lemon', 'runtime', 'jobs')), false)
  service.reload()
  assert.equal(existsSync(join(workspace, '.lemon', 'runtime', 'jobs', 'lock.json')), false)
})

test('宿主重启恢复：活着的旧进程按运行中处理，结束后标中断', async (t) => {
  const workspace = tempWorkspace(t)
  writeJob(workspace, 'tick', ['command: /bin/echo tick', 'schedule: "* * * * *"'].join('\n'))
  const runtime = join(workspace, '.lemon', 'runtime', 'jobs')
  mkdirSync(join(runtime, 'logs', 'tick'), { recursive: true })
  const log = join(runtime, 'logs', 'tick', '2026-12-06.log')
  writeFileSync(log, '')

  const dummy = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
  await new Promise<void>((resolve) => dummy.once('spawn', () => resolve()))
  t.after(() => dummy.kill('SIGKILL'))

  const state = emptyState()
  state.jobs.tick = {
    ...emptyJobState(),
    trigger: {
      signature: 'cron:* * * * *',
      delivered: '2026-12-06T12:01',
      deliveredAt: null,
      pending: null,
    },
    active: { runId: 'old-run', pid: dummy.pid ?? -1, startedAt: '2026-12-06T12:00:30.000Z', log, timeoutMs: null },
  }
  writeState(runtime, state)

  const { service, runner, clock } = makeService(workspace)
  t.after(() => service.stop())
  service.start()
  clock.now = new Date(2026, 11, 6, 12, 1, 30)
  await service.dispatch()

  // 宿主重启后旧进程还活着：这一分钟不能再拉起一次。
  assert.equal(runner.calls.length, 0)
  assert.equal(service.status().running.length, 1)
  assert.equal(service.list().find((row) => row.name === 'tick')?.running, true)

  dummy.kill('SIGKILL')
  await new Promise<void>((resolve) => dummy.once('close', () => resolve()))
  await service.dispatch()
  const interrupted = service.list().find((row) => row.name === 'tick')
  assert.equal(interrupted?.lastOutcome, 'interrupted')
  assert.equal(runner.calls.length, 0)
  assert.equal(service.status().running.length, 0)

  clock.now = new Date(2026, 11, 6, 12, 2, 0, 500)
  await service.dispatch()
  assert.equal(runner.calls.length, 1)
})

test('宿主重启恢复：pid 被复用且超过运行窗口时按中断处理', async (t) => {
  const workspace = tempWorkspace(t)
  writeJob(workspace, 'tick', ['command: /bin/echo tick', 'schedule: "0 9 * * *"'].join('\n'))
  const runtime = join(workspace, '.lemon', 'runtime', 'jobs')
  mkdirSync(join(runtime, 'logs', 'tick'), { recursive: true })
  const log = join(runtime, 'logs', 'tick', '2026-12-06.log')
  writeFileSync(log, '')

  const state = emptyState()
  state.jobs.tick = {
    ...emptyJobState(),
    trigger: {
      signature: 'cron:0 9 * * *',
      delivered: '2026-12-06T09:00',
      deliveredAt: null,
      pending: null,
    },
    // pid 用测试进程自己：它活着，但 startedAt 早已超过 timeoutMs + 宽限，
    // 说明这个 pid 是被复用的，不能一直占着运行中。
    active: {
      runId: 'old-run',
      pid: process.pid,
      startedAt: new Date(2026, 11, 6, 12, 0, 0).toISOString(),
      log,
      timeoutMs: 60_000,
    },
  }
  writeState(runtime, state)

  const { service, clock } = makeService(workspace)
  t.after(() => service.stop())
  service.start()
  clock.now = new Date(2026, 11, 6, 12, 2, 30)
  await service.dispatch()

  const row = service.list().find((item) => item.name === 'tick')
  assert.equal(row?.lastOutcome, 'interrupted')
  assert.equal(service.status().running.length, 0)
})

test('创建任务：生成目录和定义，可选模板脚本，失败回滚', (t) => {
  const workspace = tempWorkspace(t)
  const { service } = makeService(workspace)
  t.after(() => service.stop())
  service.reload()

  const created = service.createJob({ name: 'hello', schedule: '*/5 * * * *', description: '问候' })
  const dir = join(workspace, '.lemon', 'jobs', 'hello')
  assert.ok(existsSync(join(dir, 'job.yml')))
  assert.ok(existsSync(join(dir, 'run.sh')))
  const yml = readFileSync(join(dir, 'job.yml'), 'utf8')
  assert.match(yml, /\*\/5 \* \* \* \*/)
  assert.match(yml, /enabled: true/)
  assert.match(yml, /alert_on_failure: true/)
  assert.match(yml, /# cron 表达式/)
  assert.match(yml, /# 要执行的命令/)
  assert.match(yml, /# 超时分钟数/)
  assert.match(yml, /LEMON_WATCHDOG_TRIGGER.*cron \/ file-change \/ worker-done \/ job-done \/ manual/)
  const row = service.list().find((item) => item.name === 'hello')
  assert.ok(row !== undefined)
  assert.deepEqual(row.problems, [])
  assert.equal(row.timeoutMinutes, 10)
  assert.equal(row.nextRunAt, new Date(2026, 11, 6, 12, 5, 0).toISOString())
  assert.ok(created.nextRunAt !== null)

  const plain = service.createJob({ name: 'plain', schedule: '0 9 * * *', command: '/bin/echo hi', createScript: false })
  assert.equal(plain.script, null)
  assert.ok(!existsSync(join(workspace, '.lemon', 'jobs', 'plain', 'run.sh')))

  assert.throws(() => service.createJob({ name: 'hello', schedule: '* * * * *' }), /已经存在/)
  assert.throws(() => service.createJob({ name: 'bad/name', schedule: '* * * * *' }), /任务名/)
  assert.throws(() => service.createJob({ name: 'bad-cron', schedule: '61 * * * *' }), /schedule 无效/)
  assert.throws(() => service.createJob({ name: 'bad-cmd', schedule: '* * * * *', command: '/definitely/not/here' }), /命令不存在/)
  assert.ok(!existsSync(join(workspace, '.lemon', 'jobs', 'bad-cmd')), '失败时要回滚目录')
})

test('检查：定义有问题的任务会被列出来', (t) => {
  const workspace = tempWorkspace(t)
  writeJob(workspace, 'good', ['command: /bin/echo ok', 'schedule: "* * * * *"'].join('\n'))
  writeJob(workspace, 'bad', ['schedule: "nope"'].join('\n'))
  const { service } = makeService(workspace)
  t.after(() => service.stop())
  service.reload()
  const report = service.check()
  assert.equal(report.total, 2)
  assert.equal(report.ok, 1)
  assert.equal(report.problems.length, 1)
  assert.equal(report.problems[0]?.name, 'bad')
  assert.ok(report.problems[0]?.problems.some((problem) => problem.includes('schedule 无效')))
})

test('runner：真实执行、日志落盘和超时杀进程组', async (t) => {
  const dir = tempWorkspace(t)
  const log = join(dir, 'out.log')
  const ok = runScript({
    argv: [process.execPath, '-e', 'process.stdout.write("watchdog-ok")'],
    cwd: dir,
    env: process.env,
    logFile: log,
    timeoutMs: 5000,
  })
  const result = await ok.promise
  assert.equal(result.outcome, 'success')
  assert.equal(result.exitCode, 0)
  assert.match(readFileSync(log, 'utf8'), /watchdog-ok/)

  const slow = runScript({
    argv: [process.execPath, '-e', 'setTimeout(() => {}, 60000)'],
    cwd: dir,
    env: process.env,
    logFile: join(dir, 'slow.log'),
    timeoutMs: 200,
  })
  const timedOut = await slow.promise
  assert.equal(timedOut.outcome, 'timeout')
  assert.ok(timedOut.durationMs < 5000)
})

test('runner：脚本写入 LEMON_WATCHDOG_SIGNAL_FILE 的信号只在成功时产出 ready / idle，未知值忽略', async (t) => {
  const dir = tempWorkspace(t)
  const run = async (code: string): Promise<ScriptResult> => {
    const signalFile = join(dir, `signal-${Math.random().toString(36).slice(2)}.signal`)
    return runScript({
      argv: [process.execPath, '-e', code],
      cwd: dir,
      env: { ...process.env, LEMON_WATCHDOG_SIGNAL_FILE: signalFile },
      logFile: join(dir, `signal-${Math.random().toString(36).slice(2)}.log`),
      signalFile,
      timeoutMs: 5000,
    }).promise
  }
  const write = (value: string): string => `require('node:fs').writeFileSync(process.env.LEMON_WATCHDOG_SIGNAL_FILE, ${JSON.stringify(value)})`

  const ready = await run(write('ready'))
  assert.equal(ready.outcome, 'success')
  assert.equal(ready.jobSignal, 'ready')

  const idle = await run(write(' idle\n'))
  assert.equal(idle.outcome, 'success')
  assert.equal(idle.jobSignal, 'idle')

  const unknown = await run(write('later'))
  assert.equal(unknown.outcome, 'success')
  assert.equal(unknown.jobSignal, null)

  const missing = await run('process.exit(0)')
  assert.equal(missing.outcome, 'success')
  assert.equal(missing.jobSignal, null)

  const failed = await run(`${write('ready')}; process.exit(1)`)
  assert.equal(failed.outcome, 'failure')
  assert.equal(failed.jobSignal, null)
})

test('setJobEnabled：改写 job.yml 的 enabled 字段', (t) => {
  const workspace = tempWorkspace(t)
  writeJob(workspace, 'demo', [
    'description: demo',
    'command: /bin/sh -c "true"',
    'schedule: "*/5 * * * *"',
  ].join('\n'))
  const { service } = makeService(workspace)
  service.reload()
  const first = service.list()
  assert.equal(first.length, 1)
  assert.equal(first[0]?.enabled, true)

  const disabled = service.setJobEnabled('demo', workspace, false)
  assert.equal(disabled.enabled, false)
  assert.equal(disabled.runnable, false)
  const file = join(workspace, '.lemon', 'jobs', 'demo', 'job.yml')
  assert.match(readFileSync(file, 'utf8'), /^enabled: false$/m)
  assert.equal(service.list()[0]?.enabled, false)

  const enabled = service.setJobEnabled('demo', workspace, true)
  assert.equal(enabled.enabled, true)
  assert.match(readFileSync(file, 'utf8'), /^enabled: true$/m)
})

test('台账与日志：只保留最近 30 天', (t) => {
  const workspace = tempWorkspace(t)
  const { runtime: runtimeDir } = watchdogDirs(workspace)
  const ledgerDir = join(runtimeDir, 'ledger', 'jobs')
  mkdirSync(ledgerDir, { recursive: true })
  const oldLedger = join(ledgerDir, '2026-01-01.jsonl')
  const newLedger = join(ledgerDir, '2026-12-06.jsonl')
  writeFileSync(oldLedger, '{}\n')
  writeFileSync(newLedger, '{}\n')

  const oldLog = join(runtimeDir, 'logs', 'demo', '2026-01-01.log')
  mkdirSync(dirname(oldLog), { recursive: true })
  writeFileSync(oldLog, 'old\n')
  const newLog = join(runtimeDir, 'logs', 'demo', '2026-12-06.log')
  writeFileSync(newLog, 'new\n')
  const oldSignal = join(runtimeDir, 'logs', 'demo', '2026-01-01.log.demo.20260101T000000.abc.signal')
  writeFileSync(oldSignal, 'ready')
  const newSignal = join(runtimeDir, 'logs', 'demo', '2026-12-06.log.demo.20261206T000000.abc.signal')
  writeFileSync(newSignal, 'idle')

  const ancient = new Date(Date.now() - 40 * 86_400_000)
  utimesSync(oldLedger, ancient, ancient)
  utimesSync(oldLog, ancient, ancient)
  utimesSync(oldSignal, ancient, ancient)

  pruneLedger(runtimeDir, 30)
  pruneLogs(runtimeDir, 30)

  assert.equal(existsSync(oldLedger), false)
  assert.equal(existsSync(newLedger), true)
  assert.equal(existsSync(oldLog), false)
  assert.equal(existsSync(newLog), true)
  assert.equal(existsSync(oldSignal), false)
  assert.equal(existsSync(newSignal), true)
})

test('deleteJob：删除任务目录并刷新列表', (t) => {
  const workspace = tempWorkspace(t)
  writeJob(workspace, 'gone', 'description: x\ncommand: /bin/echo hi\nschedule: "*/5 * * * *"\n')
  const service = new WatchdogScheduler({
    workspaces: () => [workspace],
    memoryDir: '.lemon',
    config: { enabled: true, maxConcurrent: 2, minAvailableMb: 0 },
  })
  service.start()
  t.after(() => service.stop())
  assert.equal(service.list().length, 1)
  assert.throws(() => service.deleteJob('missing'), /没有名为 missing 的任务/)
  const result = service.deleteJob('gone')
  assert.equal(result.name, 'gone')
  assert.equal(existsSync(join(workspace, '.lemon', 'jobs', 'gone')), false)
  assert.equal(service.list().length, 0)
})

test('状态：任务目录删除后，重载时清理遗留条目，但保留可能还活着的进程', (t) => {
  const workspace = tempWorkspace(t)
  writeJob(workspace, 'keeper', ['command: /bin/echo hi', 'schedule: "*/5 * * * *"'].join('\n'))
  const runtime = join(workspace, '.lemon', 'runtime', 'jobs')
  const state = emptyState()
  state.jobs.keeper = emptyJobState()
  state.jobs.ghost = emptyJobState()
  state.jobs.alive = emptyJobState()
  state.jobs.alive.active = {
    runId: 'ghost-run',
    pid: process.pid,
    startedAt: new Date(2026, 11, 6, 12, 0, 0).toISOString(),
    log: '',
    timeoutMs: null,
  }
  writeState(runtime, state)

  const service = new WatchdogScheduler({
    workspaces: () => [workspace],
    memoryDir: '.lemon',
    config: { enabled: true, maxConcurrent: 2, minAvailableMb: 0 },
  })
  service.start()
  t.after(() => service.stop())

  const after = readState(runtime)
  assert.ok(after.jobs.keeper, '还在的任务不能丢状态')
  assert.equal(after.jobs.ghost, undefined, '任务目录没了就清掉遗留条目')
  assert.ok(after.jobs.alive, '进程可能还活着时先保留，避免重启后丢追踪')
})

test('停用的任务不计算下次运行时间', (t) => {
  const workspace = tempWorkspace(t)
  writeJob(workspace, 'off', 'description: x\ncommand: /bin/echo hi\nschedule: "*/5 * * * *"\nenabled: false\n')
  const service = new WatchdogScheduler({
    workspaces: () => [workspace],
    memoryDir: '.lemon',
    config: { enabled: true, maxConcurrent: 2, minAvailableMb: 0 },
  })
  service.start()
  t.after(() => service.stop())
  const row = service.list().find((candidate) => candidate.name === 'off')
  assert.equal(row?.enabled, false)
  assert.equal(row?.nextRunAt, null)
})

test('worker-done：首次建基线，新 success 触发且同一记录不重复', async (t) => {
  const workspace = tempWorkspace(t)
  writeJob(
    workspace,
    'after-producer',
    [
      'command: /bin/echo after',
      'trigger: worker-done',
      'worker_done:',
      '  after: producer',
      '  on: success',
    ].join('\n'),
  )
  writeWorkerRun(workspace, 'producer', 'old', new Date(2026, 11, 6, 12, 0, 0).toISOString())
  const { service, runner, clock } = makeService(workspace)
  t.after(() => service.stop())
  service.reload()

  await service.dispatch()
  assert.equal(runner.calls.length, 0, '首次只建基线，不补跑旧记录')

  writeWorkerRun(workspace, 'producer', 'new', new Date(2026, 11, 6, 12, 0, 10).toISOString())
  clock.now = new Date(2026, 11, 6, 12, 0, 15)
  await service.dispatch()
  assert.equal(runner.calls.length, 1)
  const call = runner.calls[0]
  assert.equal(call?.env?.LEMON_WATCHDOG_TRIGGER, 'worker-done')
  assert.equal(call?.env?.LEMON_WATCHDOG_TRIGGER_KEY, 'producer')
  assert.equal(call?.env?.LEMON_WATCHDOG_TRIGGER_VERSION, 'new')
  assert.ok(call?.env?.LEMON_WATCHDOG_TRIGGER_PATH?.endsWith('runs.jsonl'))

  runner.completeLast(successResult)
  await tick()
  await service.dispatch()
  assert.equal(runner.calls.length, 1, '同一条运行记录只触发一次')
})

test('worker-done：按 on 过滤结果，不关心的结果也消费掉', async (t) => {
  const workspace = tempWorkspace(t)
  writeJob(
    workspace,
    'after-producer',
    [
      'command: /bin/echo after',
      'trigger: worker-done',
      'worker_done:',
      '  after: producer',
      '  on: success',
    ].join('\n'),
  )
  writeWorkerRun(workspace, 'producer', 'base', new Date(2026, 11, 6, 12, 0, 0).toISOString())
  const { service, runner, clock } = makeService(workspace)
  t.after(() => service.stop())
  service.reload()
  await service.dispatch()

  writeWorkerRun(workspace, 'producer', 'failed', new Date(2026, 11, 6, 12, 0, 10).toISOString(), 'failure')
  clock.now = new Date(2026, 11, 6, 12, 0, 15)
  await service.dispatch()
  assert.equal(runner.calls.length, 0)

  writeWorkerRun(workspace, 'producer', 'ok', new Date(2026, 11, 6, 12, 0, 20).toISOString())
  clock.now = new Date(2026, 11, 6, 12, 0, 25)
  await service.dispatch()
  assert.equal(runner.calls.length, 1)
  assert.equal(runner.calls[0]?.env?.LEMON_WATCHDOG_TRIGGER_VERSION, 'ok')
})

test('目录迁移：旧 .lemon/watchdog 下的定义和运行态第一次访问时搬到新布局', (t) => {
  const workspace = tempWorkspace(t)
  const legacyJob = join(workspace, '.lemon', 'watchdog', 'jobs', 'old-job')
  mkdirSync(legacyJob, { recursive: true })
  writeFileSync(join(legacyJob, 'job.yml'), 'description: 旧任务\ncommand: /bin/echo old\nschedule: "0 9 * * *"\n')
  const legacyRuntime = join(workspace, '.lemon', 'runtime', 'watchdog')
  mkdirSync(legacyRuntime, { recursive: true })
  writeFileSync(join(legacyRuntime, 'state.json'), '{"schema":1,"jobs":{}}\n')

  const dirs = watchdogDirs(workspace)
  assert.equal(dirs.jobs, join(workspace, '.lemon', 'jobs'))
  assert.equal(dirs.runtime, join(workspace, '.lemon', 'runtime', 'jobs'))
  assert.ok(existsSync(join(dirs.jobs, 'old-job', 'job.yml')))
  assert.ok(existsSync(join(dirs.runtime, 'state.json')))
  assert.equal(existsSync(join(workspace, '.lemon', 'watchdog')), false)
  assert.deepEqual(loadWorkspaceJobs(workspace).map((job) => job.name), ['old-job'])
})

test('手动停止：运行中的任务落 interrupted，未运行时给错误', async (t) => {
  const workspace = tempWorkspace(t)
  writeJob(workspace, 'demo', ['command: /bin/echo demo', 'schedule: "* * * * *"'].join('\n'))
  const { service, runner } = makeService(workspace)
  t.after(() => service.stop())
  service.reload()

  assert.throws(() => service.stopJob('demo'), /没有在运行/)
  service.runManual('demo')
  const stopped = service.stopJob('demo')
  assert.ok(stopped.runId.startsWith('demo-'))
  runner.completeLast({ outcome: 'failure', exitCode: null, signal: 'SIGKILL', durationMs: 12, note: null })
  await tick()

  const state = readState(join(workspace, '.lemon', 'runtime', 'jobs'))
  assert.equal(state.jobs.demo?.lastOutcome, 'interrupted')
  assert.equal(state.jobs.demo?.lastNote, '用户手动停止')
  assert.equal(state.jobs.demo?.active ?? null, null)
})
