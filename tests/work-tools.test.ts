import test from 'node:test'
import assert from 'node:assert/strict'

import { watchdogTools } from '../src/host/watchdog/tools.ts'
import type { WatchdogControl } from '../src/host/watchdog/client.ts'
import type { WatchdogDaemonView, WatchdogJobRow, WatchdogStatus } from '../src/shared/watchdog.ts'

const daemon: WatchdogDaemonView = {
  connected: false,
  pid: null,
  version: null,
  clients: null,
  leader: false,
  socket: '/tmp/lemon-watchdog.sock',
  log: '/tmp/lemon-watchdog.log',
  note: '正在启动',
}

const status: WatchdogStatus = {
  enabled: true,
  armed: true,
  lastDispatchAt: null,
  skipNote: '等待工作区',
  daemon,
  workspaces: [{ workspace: '/work', jobsDir: '/work/.lemon/jobs', error: '权限不足' }],
  running: [{ workspace: '/work', name: 'archive', runId: 'run-1', trigger: 'cron', startedAt: '2026-12-22T06:00:00.000Z', pid: 42 }],
}

function jobRow(name: string, overrides: Partial<WatchdogJobRow> = {}): WatchdogJobRow {
  return {
    workspace: '/work',
    name,
    description: '',
    trigger: 'cron',
    schedule: '0 * * * *',
    fileChange: null,
    workerDone: null,
    jobDone: null,
    command: 'echo ok',
    timeoutMinutes: 10,
    enabled: true,
    runnable: true,
    problems: [],
    nextRunAt: null,
    lastRunAt: null,
    lastOutcome: null,
    lastNote: null,
    lastLog: null,
    lastDurationMs: null,
    running: false,
    ...overrides,
  }
}

test('lemon_work_job_list 默认同时返回调度状态、运行中任务和任务的配置问题', async () => {
  const calls: string[] = []
  const rows = [
    jobRow('archive', { running: true }),
    jobRow('broken', { schedule: '61 * * * *', runnable: false, problems: ['cron 表达式无效'] }),
  ]
  const service = {
    list: async () => {
      calls.push('list')
      return rows
    },
    status: async () => {
      calls.push('status')
      return status
    },
    check: async () => {
      throw new Error('job_list 不应再单独请求 check')
    },
  } as unknown as WatchdogControl
  const listTool = watchdogTools(service).find((tool) => tool.name === 'lemon_work_job_list')
  assert.ok(listTool !== undefined)

  const output = String(await listTool.execute({}, {} as never))
  assert.match(output, /后台进程：未连接（正在启动）/)
  assert.match(output, /调度器：已启用，已启动/)
  assert.match(output, /任务：2 个（其中 1 个有配置问题）/)
  assert.match(output, /最近检查：还没检查过/)
  assert.match(output, /上次跳过：等待工作区/)
  assert.match(output, /- \/work（读取失败：权限不足）/)
  assert.match(output, /运行中：\n- archive（cron，run-1，pid=42，开始于 /)
  assert.match(output, /- archive（运行中）/)
  assert.match(output, /- broken（配置问题：cron 表达式无效）/)
  assert.deepEqual([...calls].sort(), ['list', 'status'])

  calls.length = 0
  const detail = String(await listTool.execute({ name: 'broken' }, {} as never))
  assert.match(detail, /^任务 broken/)
  assert.match(detail, /问题：\n- cron 表达式无效/)
  assert.deepEqual([...calls].sort(), ['list', 'status'])
})

test('没有任务时 lemon_work_job_list 仍返回调度状态', async () => {
  const service = {
    list: async () => [],
    status: async () => ({ ...status, workspaces: [], running: [] }),
  } as unknown as WatchdogControl
  const listTool = watchdogTools(service).find((tool) => tool.name === 'lemon_work_job_list')
  assert.ok(listTool !== undefined)
  const output = String(await listTool.execute({}, {} as never))
  assert.match(output, /^后台进程：未连接/)
  assert.match(output, /调度器：已启用，已启动/)
  assert.match(output, /任务：0 个/)
  assert.match(output, /还没有配置任何脚本任务/)
  assert.match(output, /工作区：还没有可调度的 DSH 工作区/)
  assert.match(output, /需要先在 DSH 中登记，并在 Super Lemon 中启用且目录存在/)
  assert.match(output, /仅从某个目录启动会话或该目录里已有记忆，不会自动把它登记为调度工作区/)
})

test('lemon_work_job_list 的 workspace 只筛选已启用工作区，未知或停用工作区明确报错', async () => {
  const workRow = jobRow('archive')
  const otherRow = jobRow('report', { workspace: '/other' })
  const scopedStatus: WatchdogStatus = {
    ...status,
    workspaces: [
      { workspace: '/work', jobsDir: '/work/.lemon/jobs', error: null },
      { workspace: '/other', jobsDir: '/other/.lemon/jobs', error: null },
    ],
    running: [{ workspace: '/other', name: 'report', runId: 'run-2', trigger: null, startedAt: '2026-12-22T06:00:00.000Z', pid: null }],
  }
  const service = {
    list: async () => [workRow, otherRow],
    status: async () => scopedStatus,
  } as unknown as WatchdogControl
  const listTool = watchdogTools(service).find((tool) => tool.name === 'lemon_work_job_list')
  assert.ok(listTool !== undefined)

  const output = String(await listTool.execute({ workspace: '/work' }, {} as never))
  assert.match(output, /任务：1 个/)
  assert.match(output, /^- \/work$/m)
  assert.doesNotMatch(output, /^- \/other$/m)
  assert.match(output, /运行中：无/)
  assert.match(output, /^- archive$/m)
  assert.doesNotMatch(output, /- report/)

  await assert.rejects(
    async () => listTool.execute({ workspace: '/disabled' }, {} as never),
    /没有找到已启用的工作区：\/disabled.*顶部的工作区菜单/,
  )
  await assert.rejects(
    async () => listTool.execute({ name: 'report', workspace: '/disabled' }, {} as never),
    /没有找到已启用的工作区：\/disabled/,
  )
})

test('后台调度进程不可用时 lemon_work_job_list 返回明确的未知状态和原因', async () => {
  const reason = '后台调度进程没有起来，查一下 /tmp/lemon-watchdog/runtime/desktop.log'
  const service = {
    list: async () => { throw new Error(reason) },
    status: async () => { throw new Error(reason) },
  } as unknown as WatchdogControl
  const listTool = watchdogTools(service).find((tool) => tool.name === 'lemon_work_job_list')
  assert.ok(listTool !== undefined)

  const output = String(await listTool.execute({}, {} as never))
  assert.match(output, /^后台进程：不可用/)
  assert.match(output, /调度器：状态未知/)
  assert.match(output, /任务：状态未知/)
  assert.match(output, /原因：.*desktop\.log/)
  assert.match(output, /定义未被修改/)
  assert.doesNotMatch(output, /任务：0 个/)

  await assert.rejects(
    async () => listTool.execute({ name: 'missing' }, {} as never),
    /无法读取脚本任务 missing：.*desktop\.log/,
  )
})
