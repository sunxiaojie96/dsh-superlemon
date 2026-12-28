import test from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'

import { isLemonWorker, markLemonWorker } from '../src/host/worker/marker.ts'
import { WorkerService } from '../src/host/worker/service.ts'
import { workerDoneDriver } from '../src/host/triggers/worker-done.ts'
import { commitTriggerState, emptyTriggerState } from '../src/host/triggers/registry.ts'
import type { WorkerDoneTrigger } from '../src/host/triggers/types.ts'
import type { TriggerTarget } from '../src/host/triggers/engine.ts'
import type { WorkerDefinition } from '../src/host/worker/workers.ts'
import {
  appendRunRecord,
  limitRunText,
  readRunRecords,
  RUN_TEXT_LIMIT,
  runsFile,
} from '../src/host/worker/runs.ts'
import { triggerDetailOf } from '../src/host/worker/trigger-detail.ts'
import type { WorkerDeliverable, WorkerReport, WorkerRunRecord } from '../src/shared/worker.ts'
import { applySessionTitle, workerReportTool, workerSessionTitle, workerTaskMessage } from '../src/host/worker/runner.ts'
import { formatWorkerDetail, formatWorkerList, formatWorkerRow, workerTools } from '../src/host/worker/tools.ts'
import { deliverablesBySession, recentDeliverables } from '../src/client/panel/worker/model/format.ts'
import {
  loadWorkspaceWorkers,
  renderTask,
  renderWorkerTask,
  workerMemoryPolicy,
  workerSystemPrompt,
  workerToolRestriction,
  workersDir,
  type WorkerWakeNotice,
} from '../src/host/worker/workers.ts'
import { WORKER_TASK_INPUT_LIMIT } from '../src/shared/worker.ts'

const CONFIG = { enabled: true }

function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lemon-worker-'))
  mkdirSync(join(dir, '.lemon', 'memory', 'user'), { recursive: true })
  return dir
}

function serviceFor(ws: string): WorkerService {
  return new WorkerService({} as Context, {
    workspaces: () => [ws],
    memoryDir: '.lemon',
    config: CONFIG,
  })
}

/** 状态文件里一个完整的 Worker 条目；测试只关心改动的字段。 */
function stateEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    lastRunAt: null,
    lastRunId: null,
    lastTrigger: null,
    lastSessionId: null,
    lastOutcome: null,
    lastNote: null,
    lastDurationMs: null,
    lastMinute: null,
    trigger: null,
    conversation: null,
    active: null,
    daily: { date: '', count: 0 },
    ...overrides,
  }
}

test('lemon_work_worker_create 生成 Worker.md / task.md / 带注释的 worker.yml，没有 notes.md', () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    const created = service.create({ name: 'digest', description: '每日整理', schedule: '', memory: 'read' })
    assert.equal(created.directory, join(workersDir(ws), 'digest'))
    assert.ok(existsSync(join(created.directory, 'Worker.md')))
    assert.ok(existsSync(join(created.directory, 'task.md')))
    assert.ok(existsSync(join(created.directory, 'skills')))
    assert.ok(existsSync(join(created.directory, 'workspace')))
    assert.equal(existsSync(join(created.directory, 'instructions.md')), false)
    assert.equal(existsSync(join(created.directory, 'notes.md')), false)

    const yml = readFileSync(join(created.directory, 'worker.yml'), 'utf8')
    assert.match(yml, /# Worker 配置/)
    assert.match(yml, /system_prompt_file: Worker\.md/)
    assert.match(yml, /task_file: task\.md/)
    assert.match(yml, /space: autonomous/)
    assert.match(yml, /memory: read/)
    assert.match(yml, /schedule: ""/)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('创建 Worker 时写入 conversation 配置，更新也能改回来', async () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    const created = service.create({
      name: 'chatty',
      description: '会话复用测试',
      schedule: '',
      conversation: { reuse: true, maxAgeHours: 12, maxRuns: 3, onFailure: 'fresh' },
    })
    let worker = loadWorkspaceWorkers(ws).find((item) => item.name === 'chatty')
    assert.ok(worker)
    assert.deepEqual(worker.conversation, { reuse: true, maxAgeHours: 12, maxRuns: 3, onFailure: 'fresh' })
    const yml = readFileSync(join(created.directory, 'worker.yml'), 'utf8')
    assert.match(yml, /conversation:/)
    assert.match(yml, /reuse: true/)
    assert.match(yml, /max_age_hours: 12/)
    assert.match(yml, /max_runs: 3/)
    assert.match(yml, /on_failure: fresh/)
    await service.update('chatty', { conversation: { reuse: false, maxAgeHours: null, maxRuns: null, onFailure: 'reuse' } }, ws)
    worker = loadWorkspaceWorkers(ws).find((item) => item.name === 'chatty')
    assert.ok(worker)
    assert.deepEqual(worker.conversation, { reuse: false, maxAgeHours: null, maxRuns: null, onFailure: 'reuse' })
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('创建的 Worker.md 区分 self-wake，task.md 说明默认任务', () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    const waker = service.create({ name: 'waker', description: '自己安排下一次', trigger: 'self-wake' })
    const wakerPrompt = readFileSync(join(waker.directory, 'Worker.md'), 'utf8')
    assert.match(wakerPrompt, /## 本轮结束后/)
    assert.match(wakerPrompt, /lemon_work_worker_wake/)
    assert.match(wakerPrompt, /不要再安排唤醒/)

    const plain = service.create({ name: 'plain', description: '普通任务', trigger: 'cron', schedule: '' })
    const plainPrompt = readFileSync(join(plain.directory, 'Worker.md'), 'utf8')
    assert.doesNotMatch(plainPrompt, /lemon_work_worker_wake/)
    assert.match(plainPrompt, /完成本轮就直接结束/)

    const task = readFileSync(join(waker.directory, 'task.md'), 'utf8')
    assert.match(task, /没有本次输入时执行/)
    assert.match(task, /工作目标/)

    // 生成模板只保留目的、结果标准和交付契约，不把记忆检索等做法写成必做步骤。
    assert.match(wakerPrompt, /为什么存在/)
    assert.match(wakerPrompt, /什么结果算对/)
    assert.match(wakerPrompt, /用户明确要求的做法和边界/)
    assert.doesNotMatch(wakerPrompt, /开始执行前先用 lemon_memory_search/)
    assert.doesNotMatch(wakerPrompt, /提取 2～4 个关键词/)
    assert.doesNotMatch(wakerPrompt, /写进 deliverables|在 deliverables 里填/)
    assert.doesNotMatch(task, /指派|先调用|deliverables/)
    assert.match(wakerPrompt, /只有上面的约定明确要求时才调用 lemon_work_worker_report/)
    assert.doesNotMatch(wakerPrompt, /结束时调用 lemon_work_worker_report|完成后调用 lemon_work_worker_report/)
    assert.doesNotMatch(task, /lemon_work_worker_report/)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('workerSystemPrompt 原样使用 Worker.md，不自动追加任务说明或交付物要求', () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    const created = service.create({ name: 'legacy', description: '老任务', schedule: '', memory: 'read' })
    const authored = '# legacy\n\n任务写在同目录的 task.md 里；开始前先读它。\n'
    writeFileSync(join(created.directory, 'Worker.md'), authored)
    const first = workerSystemPrompt(loadWorkspaceWorkers(ws)[0]!)
    assert.equal(first, authored.trimEnd())
    assert.doesNotMatch(first, /## 本次任务/)
    assert.doesNotMatch(first, /本次任务正文已经由宿主注入/)
    assert.doesNotMatch(first, /## 交付物/)
    assert.doesNotMatch(first, /deliverables/)
    assert.equal(readFileSync(join(created.directory, 'Worker.md'), 'utf8'), authored)

    const ownDeliverables = '# legacy\n\n交付物按任务约定写入报告。\n'
    writeFileSync(join(created.directory, 'Worker.md'), ownDeliverables)
    const second = workerSystemPrompt(loadWorkspaceWorkers(ws)[0]!)
    assert.equal(second, ownDeliverables.trimEnd())
    assert.doesNotMatch(second, /## 交付物/)
    assert.doesNotMatch(second, /deliverables/)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('新建 Worker 的默认提示词不预设 report 或交付物要求，需要时由 Worker.md 自己声明', () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    const created = service.create({ name: 'plain', description: '普通任务', schedule: '', memory: 'read' })
    const prompt = readFileSync(join(created.directory, 'Worker.md'), 'utf8')
    const task = readFileSync(join(created.directory, 'task.md'), 'utf8')
    assert.match(prompt, /本次任务正文已经由宿主注入/)
    assert.doesNotMatch(prompt, /## 交付物/)
    assert.doesNotMatch(prompt, /汇报时如果有产出或修改的文件/)
    assert.doesNotMatch(prompt, /写进 deliverables/)
    assert.doesNotMatch(prompt, /结束时调用 lemon_work_worker_report|完成后调用 lemon_work_worker_report/)
    assert.match(prompt, /没有这种约定时直接以最终回复结束/)
    assert.doesNotMatch(task, /deliverables/)
    assert.doesNotMatch(task, /lemon_work_worker_report/)
    const systemPrompt = workerSystemPrompt(loadWorkspaceWorkers(ws)[0]!)
    assert.equal(systemPrompt, prompt.trimEnd())
    assert.doesNotMatch(systemPrompt, /## 交付物/)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('report 工具说明区分按约定汇报与正常未报告结束', () => {
  const tool = workerReportTool(() => {}) as { description: string }
  assert.match(tool.description, /不是每次运行的硬性要求/)
  assert.match(tool.description, /未报告/)
  assert.doesNotMatch(tool.description, /都必须调用一次/)
})

test('worker.yml 解析默认值：memory 默认 readonly、project 空间不建 workspace', () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    service.create({ name: 'digest', space: 'project' })
    const worker = loadWorkspaceWorkers(ws)[0]
    assert.ok(worker !== undefined)
    assert.equal(worker.name, 'digest')
    assert.equal(worker.memoryMode, 'read')
    assert.equal(worker.space, 'project')
    assert.equal(worker.timeoutMinutes, 30)
    assert.equal(worker.sessionWorkspace, 'none')
    assert.equal(worker.sessionWorkspaceName, '')
    assert.deepEqual(worker.problems, [])
    const restriction = workerToolRestriction(worker)
    assert.ok(restriction?.deny?.includes('lemon_memory_record'))
    assert.ok(restriction?.deny?.includes('lemon_work_job_create'))
    assert.equal(restriction?.deny?.includes('lemon_memory_search'), false)
    assert.equal(restriction?.deny?.includes('lemon_memory_list'), false)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('tools.allow 覆盖默认工具策略；memory=off 把读取也一起挡掉', () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    service.create({ name: 'probe', memory: 'off' })
    const worker = loadWorkspaceWorkers(ws)[0]
    assert.ok(worker !== undefined)
    const off = workerToolRestriction(worker)
    assert.ok(off?.deny?.includes('lemon_memory_search'))
    assert.ok(off?.deny?.includes('lemon_memory_list'))

    writeFileSync(
      join(worker.directory, 'worker.yml'),
      [
        'enabled: true',
        'memory: read',
        'system_prompt_file: Worker.md',
        'task_file: task.md',
        'tools:',
        '  allow: [read, bash]',
        '',
      ].join('\n'),
    )
    const updated = loadWorkspaceWorkers(ws)[0]
    assert.ok(updated !== undefined)
    assert.deepEqual(workerToolRestriction(updated), { allow: ['read', 'bash'] })

    // 运行时自带的汇报/卡点/唤醒工具不是 inherited 工具，不能交给 DSH 的 allow
    // 校验；它们由 runner 注册在 agent 自己的作用域，始终可见。全局交付物工具保留。
    writeFileSync(
      join(worker.directory, 'worker.yml'),
      [
        'enabled: true',
        'memory: read',
        'system_prompt_file: Worker.md',
        'task_file: task.md',
        'tools:',
        '  allow: [read, lemon_work_worker_deliverables, lemon_work_worker_report, lemon_work_worker_raise_blocker, lemon_work_worker_wake]',
        '',
      ].join('\n'),
    )
    const mixed = loadWorkspaceWorkers(ws)[0]
    assert.ok(mixed !== undefined)
    assert.deepEqual(workerToolRestriction(mixed), {
      allow: ['read', 'lemon_work_worker_deliverables'],
    })

    writeFileSync(
      join(worker.directory, 'worker.yml'),
      [
        'enabled: true',
        'system_prompt_file: Worker.md',
        'task_file: task.md',
        'tools:',
        '  allow: [lemon_work_worker_report, lemon_work_worker_wake]',
        '',
      ].join('\n'),
    )
    const runtimeOnly = loadWorkspaceWorkers(ws)[0]
    assert.ok(runtimeOnly !== undefined)
    assert.deepEqual(workerToolRestriction(runtimeOnly), { allow: [] })
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('task.md 模板变量替换；Worker.md 作为系统提示词读取', () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    service.create({ name: 'digest' })
    const worker = loadWorkspaceWorkers(ws)[0]
    assert.ok(worker !== undefined)
    writeFileSync(join(worker.directory, 'task.md'), '日期 {{date}} {{ time }}，由 {{worker}} 在 {{workspace}} 运行')
    const rendered = renderTask(worker, new Date(2026, 11, 6, 9, 5))
    assert.equal(rendered, `日期 2026-12-06 09:05，由 digest 在 ${ws} 运行`)
    const readPolicy = workerMemoryPolicy(worker) ?? ''
    assert.match(readPolicy, /只读记忆权限/)
    assert.doesNotMatch(readPolicy, /Worker、Job/)
    assert.doesNotMatch(readPolicy, /主动记下来/)

    const off = { ...worker, memoryMode: 'off' as const }
    assert.equal(workerMemoryPolicy(off), null)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('renderWorkerTask：自定义输入替换 task.md，空白输入回退默认任务', () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    service.create({ name: 'digest' })
    const worker = loadWorkspaceWorkers(ws)[0]
    assert.ok(worker !== undefined)
    writeFileSync(join(worker.directory, 'task.md'), '默认任务 {{worker}}')
    assert.equal(renderWorkerTask(worker, '  只看今天的数据  '), '只看今天的数据')
    assert.equal(renderWorkerTask(worker, '   '), '默认任务 digest')
    assert.equal(renderWorkerTask(worker), '默认任务 digest')
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('renderWorkerTask：self-wake 唤醒信息追加到本次任务末尾，不修改 task.md', () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    service.create({ name: 'waker', trigger: 'self-wake' })
    const worker = loadWorkspaceWorkers(ws)[0]
    assert.ok(worker !== undefined)
    const taskFile = join(worker.directory, 'task.md')
    writeFileSync(taskFile, '默认任务 {{worker}}')
    const original = readFileSync(taskFile, 'utf8')
    const at = new Date(2026, 11, 17, 15, 30)
    const scheduled = new Date(2026, 11, 17, 16, 0)

    const delay = renderWorkerTask(worker, '', at, {
      reason: '等构建完成',
      at,
      source: { mode: 'delay', scheduledAt: scheduled.toISOString() },
    })
    assert.equal(delay, [
      '默认任务 waker',
      '',
      '# 本次唤醒',
      '',
      '- 唤醒原因：等构建完成',
      '- 触发时间：2026-12-17 15:30',
      '- 唤醒方式：定时唤醒（计划时间 2026-12-17 16:00）',
      '',
    ].join('\n'))

    const upstream = renderWorkerTask(worker, '', at, {
      reason: '  ',
      at,
      source: { mode: 'worker', after: 'builder', outcome: 'success' },
      upstreamRunId: 'run-1',
    })
    assert.match(upstream, /- 唤醒原因：未填写唤醒原因/)
    assert.match(upstream, /- 唤醒方式：等待上游 Worker builder 的运行（结果 success，runId run-1）/)

    const custom = renderWorkerTask(worker, '只看今天的数据', at, {
      reason: '定时检查',
      at,
      source: { mode: 'delay', scheduledAt: scheduled.toISOString() },
    })
    assert.match(custom, /^只看今天的数据\n\n# 本次唤醒/)
    assert.equal(renderWorkerTask(worker), '默认任务 waker')
    assert.equal(readFileSync(taskFile, 'utf8'), original)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('self-wake 触发运行时把唤醒信息传给 runWorkerNow，非 self-wake 不传', () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    service.create({ name: 'waker', trigger: 'self-wake' })
    service.wake('waker', ws, { afterSeconds: 60, reason: '等数据更新' })
    const harness = service as unknown as {
      reload(): WorkerDefinition[]
      targetOf(worker: WorkerDefinition): TriggerTarget<{ worker: WorkerDefinition }>
      engine: { dispatch(targets: TriggerTarget<{ worker: WorkerDefinition }>[], now: Date): void }
      runWorkerNow: (...args: unknown[]) => Promise<unknown>
    }
    const worker = harness.reload().find((item) => item.name === 'waker')
    assert.ok(worker !== undefined)
    const target = harness.targetOf(worker)
    const calls: unknown[][] = []
    harness.runWorkerNow = async (...args: unknown[]) => {
      calls.push(args)
      return {}
    }
    const now = new Date(Date.now() + 120_000)
    harness.engine.dispatch([target], now)
    assert.equal(calls.length, 1)
    assert.equal(calls[0]?.[2], '')
    const notice = calls[0]?.[3] as WorkerWakeNotice | undefined
    assert.ok(notice !== undefined)
    assert.equal(notice.reason, '等数据更新')
    assert.equal(notice.at.getTime(), now.getTime())
    assert.ok(notice.source !== undefined)
    assert.equal(notice.source.mode, 'delay')
    if (notice.source.mode === 'delay') {
      assert.ok(Number.isFinite(Date.parse(notice.source.scheduledAt)))
    }
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('service.run：task 超长在入口拒绝，task.md 不参与', async () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    service.create({ name: 'digest' })
    await assert.rejects(
      () => service.run('digest', ws, 'x'.repeat(WORKER_TASK_INPUT_LIMIT + 1)),
      /task 太长/,
    )
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('坏的 cron 与缺失 task.md 会进入 check 报告并在 worker_list 中直接列出', async () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    service.create({ name: 'broken' })
    const worker = loadWorkspaceWorkers(ws)[0]
    assert.ok(worker !== undefined)
    writeFileSync(join(worker.directory, 'worker.yml'), 'schedule: "61 * * * *"\ntask_file: task.md\n')
    rmSync(join(worker.directory, 'task.md'))
    const report = service.check()
    assert.equal(report.total, 1)
    assert.equal(report.ok, 0)
    const problems = report.problems[0]?.problems ?? []
    assert.ok(problems.every((problem) => problem.kind === 'config'))
    assert.ok(problems.some((problem) => problem.message.includes('cron')))
    assert.ok(problems.some((problem) => problem.message.includes('task.md')))
    const listTool = workerTools(service).find((tool) => tool.name === 'lemon_work_worker_list')
    assert.ok(listTool !== undefined)
    const output = String(await listTool.execute({}, {} as never))
    assert.match(output, /需要处理的问题：\n- .*\/broken/)
    assert.match(output, /定义：.*cron/)
    assert.match(output, /定义：.*task\.md/)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('lemon_work_worker_list 空列表和按工作区筛选时都返回调度状态与独立诊断', async () => {
  const first = workspace()
  const second = workspace()
  try {
    const emptyService = serviceFor(second)
    const emptyList = workerTools(emptyService).find((tool) => tool.name === 'lemon_work_worker_list')
    assert.ok(emptyList !== undefined)
    const empty = String(await emptyList.execute({}, {} as never))
    assert.match(empty, /Worker 调度：已启用/)
    assert.match(empty, /共 0 个 Worker · 运行中 0 · 未发现问题/)
    assert.match(empty, /还没有配置任何 Worker。先建一个：<工作区>\/\.lemon\/workers\/<名字>\/worker\.yml。/)
    assert.match(empty, /已在 DSH 中登记并在 Super Lemon 中启用、目录仍然存在/)

    const service = new WorkerService({} as Context, {
      workspaces: () => [first, second],
      memoryDir: '.lemon',
      config: CONFIG,
    })
    service.create({ name: 'broken', workspace: first })
    const worker = loadWorkspaceWorkers(first)[0]
    assert.ok(worker !== undefined)
    writeFileSync(join(worker.directory, 'worker.yml'), 'schedule: "61 * * * *"\ntask_file: task.md\n')
    const list = workerTools(service).find((tool) => tool.name === 'lemon_work_worker_list')
    assert.ok(list !== undefined)

    const scoped = String(await list.execute({ workspace: second }, {} as never))
    assert.match(scoped, /Worker 调度：已启用/)
    assert.match(scoped, /共 0 个 Worker · 运行中 0 · 未发现问题/)
    assert.match(scoped, new RegExp(`工作区 ${second.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} 下还没有配置任何 Worker`))
    assert.doesNotMatch(scoped, /\bbroken\b|需要处理的问题/)

    const global = String(await list.execute({}, {} as never))
    assert.match(global, /共 1 个 Worker · 运行中 0 · 1 个有问题/)
    assert.match(global, /需要处理的问题：/)
  } finally {
    rmSync(first, { recursive: true, force: true })
    rmSync(second, { recursive: true, force: true })
  }
})

test('check 报最近一次失败运行和连续失败，成功运行后消失', () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    const created = service.create({ name: 'digest' })
    appendRunRecord(created.directory, { ...runRecord(1), outcome: 'failure', text: '连接超时' })
    let messages = (service.check().problems[0]?.problems ?? []).map((problem) => problem.message)
    assert.ok(messages.some((message) => message.includes('最近一次运行失败') && message.includes('连接超时')))

    appendRunRecord(created.directory, { ...runRecord(2), outcome: 'timeout' })
    appendRunRecord(created.directory, { ...runRecord(3), outcome: 'failure' })
    messages = (service.check().problems[0]?.problems ?? []).map((problem) => problem.message)
    assert.ok(messages.some((message) => message.includes('最近 3 次运行都没有成功')))

    appendRunRecord(created.directory, { ...runRecord(4), outcome: 'success' })
    assert.deepEqual(service.check().problems, [])
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('lemon_work_worker_list 的输出：一行一个 Worker，带启停、触发、上次结果和运行时长', () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    service.create({ name: 'digest' })
    service.create({ name: 'hourly', schedule: '0 * * * *' })
    const rows = service.list()
    const output = formatWorkerList(service.status(), rows, new Map(), service.check())
    assert.match(output, /Worker 调度：已启用/)
    assert.match(output, /共 2 个 Worker · 运行中 0 · 未发现问题/)
    assert.match(output, /digest · 仅手动 · 未运行/)
    assert.match(output, /hourly · cron 0 \* \* \* \* · 未运行/)

    const digest = rows.find((row) => row.name === 'digest')
    assert.ok(digest !== undefined)
    assert.match(
      formatWorkerRow({ ...digest, running: true }, new Date(Date.now() - 125_000).toISOString()),
      /运行中 2m5s/,
    )
    const detail = formatWorkerDetail({ ...digest, running: true }, new Date(Date.now() - 5_000).toISOString())
    assert.match(detail, /单次上限：30 分钟/)
    assert.match(detail, /当前：运行中 5s/)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('lemon_work_worker_list 把 job-done 条件写成中文业务信号', () => {
  const ws = workspace()
  try {
    const upstream = join(ws, '.lemon', 'jobs', 'build')
    mkdirSync(upstream, { recursive: true })
    writeFileSync(join(upstream, 'job.yml'), 'description: build\ncommand: "echo build"\nschedule: "0 * * * *"\n')
    const service = serviceFor(ws)
    service.create({ name: 'gated', trigger: 'job-done', jobDone: { after: 'build', on: ['ready', 'idle'] } })
    const output = formatWorkerList(service.status(), service.list(), new Map(), service.check())
    assert.match(output, /gated · 等待 job build 运行完成（可继续 \/ 无事可做）/)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('lemon_work_worker_list 直接列出定义问题和运行问题的详情，并支持按工作区查看', async () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    const created = service.create({ name: 'digest' })
    appendRunRecord(created.directory, { ...runRecord(1), outcome: 'failure', text: '连接超时' })
    const listTool = workerTools(service).find((tool) => tool.name === 'lemon_work_worker_list')
    assert.ok(listTool !== undefined)
    const output = String(await listTool.execute({}, {} as never))
    assert.match(output, /共 1 个 Worker · 运行中 0 · 1 个有问题/)
    assert.match(output, /digest · 仅手动 · .*failure <1s · 问题 1/)
    assert.match(output, /需要处理的问题：\n- .*\/digest/)
    assert.match(output, /运行：最近一次运行失败（failure）：连接超时/)
    assert.equal(
      await listTool.execute({ workspace: ws }, {} as never),
      String(await listTool.execute({}, {} as never)),
    )
    await assert.rejects(
      async () => listTool.execute({ workspace: join(ws, 'missing') }, {} as never),
      /没有找到已启用的工作区：.*missing.*顶部的工作区菜单/,
    )
    await assert.rejects(
      async () => listTool.execute({ name: 'digest', workspace: join(ws, 'missing') }, {} as never),
      /没有找到已启用的工作区：.*missing/,
    )
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('worker marker 只认标记过的 agent 对象', () => {
  const agent = { session: {} }
  assert.equal(isLemonWorker(agent), false)
  markLemonWorker(agent)
  assert.equal(isLemonWorker(agent), true)
  assert.equal(isLemonWorker(undefined), false)
})

test('Worker 会话标题：session_workspace_name 优先，否则用 Worker 名', async () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    service.create({ name: 'digest', schedule: '' })
    assert.equal(workerSessionTitle(loadWorkspaceWorkers(ws)[0]!), 'digest')
    await service.update('digest', { sessionWorkspaceName: '每日摘要' })
    assert.equal(workerSessionTitle(loadWorkspaceWorkers(ws)[0]!), '每日摘要')
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('applySessionTitle：配置名覆盖旧标题，缺省名只补空标题', () => {
  const calls: { title: string; session: unknown }[] = []
  const session = { id: 'worker-digest-run-1' }
  const makeCtx = (title?: string) => ({
    get(name: string) {
      if (name !== 'sessionTitle') return undefined
      return {
        get() {
          return title === undefined ? undefined : { title }
        },
        rename(target: unknown, next: string) {
          calls.push({ title: next, session: target })
        },
      }
    },
  }) as unknown as Context
  const agent = { session } as unknown as Parameters<typeof applySessionTitle>[1]

  applySessionTitle(makeCtx(), agent, { name: 'digest', sessionWorkspaceName: '' })
  assert.deepEqual(calls, [{ title: 'digest', session }])

  calls.length = 0
  applySessionTitle(makeCtx(undefined), agent, { name: 'digest', sessionWorkspaceName: '  ' })
  assert.deepEqual(calls, [{ title: 'digest', session }])

  calls.length = 0
  applySessionTitle(makeCtx('用户改的名字'), agent, { name: 'digest', sessionWorkspaceName: '' })
  assert.equal(calls.length, 0)

  calls.length = 0
  applySessionTitle(makeCtx('旧名字'), agent, { name: 'digest', sessionWorkspaceName: '每日摘要' })
  assert.deepEqual(calls, [{ title: '每日摘要', session }])

  calls.length = 0
  applySessionTitle(makeCtx('每日摘要'), agent, { name: 'digest', sessionWorkspaceName: '每日摘要' })
  assert.equal(calls.length, 0)
})

test('session_workspace 解析：auto 带工作区名，非法值报问题', () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    service.create({ name: 'visible', schedule: '0 9 * * *' })
    const ymlPath = join(workersDir(ws), 'visible', 'worker.yml')
    writeFileSync(
      ymlPath,
      readFileSync(ymlPath, 'utf8')
        .replace('session_workspace: none', 'session_workspace: auto\nsession_workspace_name: "可见任务"'),
    )
    const visible = loadWorkspaceWorkers(ws).find((item) => item.name === 'visible')
    assert.equal(visible?.sessionWorkspace, 'auto')
    assert.equal(visible?.sessionWorkspaceName, '可见任务')

    const bad = service.create({ name: 'bad' })
    const badYml = join(bad.directory, 'worker.yml')
    writeFileSync(badYml, readFileSync(badYml, 'utf8').replace('session_workspace: none', 'session_workspace: sometimes'))
    const broken = loadWorkspaceWorkers(ws).find((item) => item.name === 'bad')
    assert.ok(broken?.problems.some((text) => text.includes('session_workspace')))
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('appendRunRecord 追加可读回；坏行与缺字段的行被跳过', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lemon-worker-runs-'))
  try {
    assert.deepEqual(readRunRecords(dir).runs, [])
    appendRunRecord(dir, runRecord(1))
    appendRunRecord(dir, runRecord(2))
    appendFileSync(runsFile(dir), 'not json\n{"v":1,"runId":"r-bad"}\n')

    const result = readRunRecords(dir, 10)
    assert.equal(result.path, runsFile(dir))
    assert.equal(result.total, 4)
    assert.equal(result.skipped, 2)
    assert.deepEqual(result.runs.map((run) => run.runId), ['r-2', 'r-1'])
    assert.equal(result.runs[0]?.sessionId, 'worker-digest-r-2')
    assert.equal(result.runs[0]?.reply, '回复 2')
    assert.equal(result.runs[0]?.reported, true)
    assert.equal(result.runs[1]?.reported, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('runs.jsonl 保留完整自定义任务，不受 RUN_TEXT_LIMIT 限制', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lemon-worker-runs-input-'))
  try {
    const input = 'x'.repeat(WORKER_TASK_INPUT_LIMIT + 1_000)
    appendRunRecord(dir, { ...runRecord(1), input })
    const result = readRunRecords(dir, 1)
    assert.equal(result.runs[0]?.input, input)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('旧记录没有 reply 字段时读回空字符串', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lemon-worker-runs-legacy-'))
  try {
    const legacy = { ...runRecord(1) } as Record<string, unknown>
    delete legacy.reply
    delete legacy.reported
    appendFileSync(runsFile(dir), `${JSON.stringify(legacy)}\n`)
    const result = readRunRecords(dir)
    assert.equal(result.total, 1)
    assert.equal(result.runs[0]?.reply, '')
    assert.equal(result.runs[0]?.reported, undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('运行记录保留触发上游和条件，旧记录或坏值不显示', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lemon-worker-runs-trigger-'))
  try {
    appendRunRecord(dir, {
      ...runRecord(1),
      trigger: 'job-done',
      triggerAfter: ' build ',
      triggerOn: ' ready,idle ',
    })
    appendFileSync(runsFile(dir), `${JSON.stringify({
      ...runRecord(2),
      trigger: 'worker-done',
      triggerAfter: '',
      triggerOn: 42,
    })}\n`)

    const result = readRunRecords(dir, 10)
    assert.equal(result.runs[0]?.triggerAfter, undefined)
    assert.equal(result.runs[0]?.triggerOn, undefined)
    assert.equal(result.runs[1]?.triggerAfter, 'build')
    assert.equal(result.runs[1]?.triggerOn, 'ready,idle')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('triggerDetailOf 固化上游名称和条件，实际信号优先于配置条件', () => {
  const ws = workspace()
  try {
    const jobs = join(ws, '.lemon', 'jobs', 'build')
    mkdirSync(jobs, { recursive: true })
    writeFileSync(join(jobs, 'job.yml'), 'description: build\ncommand: "echo build"\nschedule: "0 * * * *"\n')
    const service = serviceFor(ws)
    service.create({ name: 'downstream', trigger: 'job-done', jobDone: { after: 'build', on: ['ready', 'idle'] } })
    const worker = loadWorkspaceWorkers(ws).find((item) => item.name === 'downstream')
    assert.ok(worker !== undefined)
    assert.deepEqual(triggerDetailOf(worker, 'job-done'), { triggerAfter: 'build', triggerOn: 'ready,idle' })
    assert.deepEqual(triggerDetailOf(worker, 'job-done', {
      reason: '',
      at: new Date('2026-12-06T00:00:00.000Z'),
      job: { name: 'build', runId: 'run-1', outcome: 'success', signal: 'ready' },
    }), { triggerAfter: 'build', triggerOn: 'ready' })
    assert.deepEqual(triggerDetailOf(worker, 'manual'), {})
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('运行记录只追加，不滚动截断', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lemon-worker-runs-append-'))
  try {
    for (let i = 0; i < 205; i += 1) appendRunRecord(dir, runRecord(i))
    const latest = readRunRecords(dir, 1)
    assert.equal(latest.total, 205)
    assert.equal(latest.runs[0]?.runId, 'r-204')
    const all = readRunRecords(dir, 205)
    assert.equal(all.runs.at(-1)?.runId, 'r-0')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('limitRunText 只在超长时截断', () => {
  assert.deepEqual(limitRunText('短文本'), { text: '短文本', truncated: false })
  const long = limitRunText('x'.repeat(RUN_TEXT_LIMIT + 1))
  assert.equal(long.truncated, true)
  assert.equal(long.text.length, RUN_TEXT_LIMIT)
})

test('宿主重启后把没结束的运行补记成 interrupted', () => {
  const ws = workspace()
  try {
    const directory = join(workersDir(ws), 'digest')
    mkdirSync(directory, { recursive: true })
    const runtime = join(ws, '.lemon', 'runtime', 'workers')
    mkdirSync(runtime, { recursive: true })
    const startedAt = '2026-12-06T00:00:00.000Z'
    writeFileSync(join(runtime, 'state.json'), JSON.stringify({
      schema: 1,
      workers: {
        [`${ws}\u0000digest`]: {
          lastRunAt: startedAt,
          lastRunId: 'run-1',
          lastTrigger: 'cron',
          lastSessionId: 'worker-digest-old',
          lastOutcome: null,
          lastNote: null,
          lastDurationMs: null,
          lastMinute: '2026-12-06T00:00',
          active: { runId: 'run-1', startedAt },
          daily: { date: '2026-12-06', count: 1 },
        },
      },
    }))

    const service = serviceFor(ws)
    service.start()
    service.stop()

    const result = readRunRecords(directory, 10)
    assert.equal(result.total, 1)
    const record = result.runs[0]
    assert.ok(record !== undefined)
    assert.equal(record.outcome, 'interrupted')
    assert.equal(record.runId, 'run-1')
    assert.equal(record.trigger, 'cron')
    assert.equal(record.durationMs, null)
    assert.equal(record.sessionId, 'worker-digest-run-1')
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('宿主重启补记中断时保留上游触发条件', () => {
  const ws = workspace()
  try {
    const directory = join(workersDir(ws), 'digest')
    mkdirSync(directory, { recursive: true })
    const runtime = join(ws, '.lemon', 'runtime', 'workers')
    mkdirSync(runtime, { recursive: true })
    const startedAt = '2026-12-06T00:00:00.000Z'
    writeFileSync(join(runtime, 'state.json'), JSON.stringify({
      schema: 1,
      workers: {
        [`${ws}\u0000digest`]: {
          lastRunAt: startedAt,
          lastRunId: 'run-1',
          lastTrigger: 'job-done',
          lastSessionId: null,
          lastOutcome: null,
          lastNote: null,
          lastDurationMs: null,
          lastMinute: '2026-12-06T00:00',
          active: {
            runId: 'run-1',
            startedAt,
            triggerAfter: 'build',
            triggerOn: 'ready',
          },
          daily: { date: '2026-12-06', count: 1 },
        },
      },
    }))

    const service = serviceFor(ws)
    service.start()
    service.stop()

    const record = readRunRecords(directory, 10).runs[0]
    assert.ok(record !== undefined)
    assert.equal(record.outcome, 'interrupted')
    assert.equal(record.trigger, 'job-done')
    assert.equal(record.triggerAfter, 'build')
    assert.equal(record.triggerOn, 'ready')
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('宿主启动时工作区还没就绪，之后打开也能读到上次的会话', () => {
  const ws = workspace()
  try {
    // 上一个宿主退出前留下的状态：digest 已经在同一个会话里跑过两次。
    const setup = serviceFor(ws)
    setup.create({ name: 'digest' })
    const runtime = join(ws, '.lemon', 'runtime', 'workers')
    mkdirSync(runtime, { recursive: true })
    writeFileSync(join(runtime, 'state.json'), JSON.stringify({
      schema: 1,
      workers: {
        [`${ws}\u0000digest`]: stateEntry({
          conversation: { sessionId: 'worker-digest-s1', startedAt: '2026-12-09T00:00:00.000Z', runs: 2 },
        }),
      },
    }))

    // 新宿主启动时工作区注册表还没就绪，工作区稍后才出现。
    const opened: string[] = []
    const service = new WorkerService({} as Context, {
      workspaces: () => [...opened],
      memoryDir: '.lemon',
      config: CONFIG,
    })
    service.start()
    service.stop()
    opened.push(ws)
    service.reload()

    const rows = service.list()
    assert.equal(rows.length, 1)
    assert.equal(rows[0]?.conversation.sessionId, 'worker-digest-s1')
    assert.equal(rows[0]?.conversation.runs, 2)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('删除 Worker 只清它自己的状态，不抹掉同工作区其它条目', async () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    service.create({ name: 'alpha' })
    service.create({ name: 'beta' })
    const runtime = join(ws, '.lemon', 'runtime', 'workers')
    mkdirSync(runtime, { recursive: true })
    const statePath = join(runtime, 'state.json')
    writeFileSync(statePath, JSON.stringify({
      schema: 1,
      workers: {
        [`${ws}\u0000alpha`]: stateEntry({ lastRunId: 'run-a' }),
        [`${ws}\u0000beta`]: stateEntry({ lastRunId: 'run-b' }),
      },
    }))

    const fresh = serviceFor(ws)
    fresh.start()
    fresh.stop()
    await fresh.remove('alpha')

    const state = JSON.parse(readFileSync(statePath, 'utf8')) as { workers: Record<string, unknown> }
    assert.deepEqual(Object.keys(state.workers), [`${ws}\u0000beta`])
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('状态文件读不懂时改名留证，加载照常继续', () => {
  const ws = workspace()
  try {
    const setup = serviceFor(ws)
    setup.create({ name: 'digest' })
    const runtime = join(ws, '.lemon', 'runtime', 'workers')
    mkdirSync(runtime, { recursive: true })
    writeFileSync(join(runtime, 'state.json'), '{ not json')

    const service = serviceFor(ws)
    service.reload()

    const rows = service.list()
    assert.equal(rows.length, 1)
    assert.equal(rows[0]?.conversation.sessionId, null)
    const names = readdirSync(runtime)
    assert.ok(names.some((name) => name.startsWith('state.json.broken-')), `没有留下坏文件：${names.join(', ')}`)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('状态文件丢失时用 runs.jsonl 最近一条兜底，不显示未运行', () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    const created = service.create({ name: 'digest' })
    appendRunRecord(created.directory, {
      v: 1,
      runId: 'run-9',
      ts: '2026-12-07T13:46:47.740Z',
      trigger: 'manual',
      outcome: 'success',
      durationMs: 38047,
      sessionId: 'worker-digest-run-9',
      text: '最近四天有 6 次提交。',
      reply: '',
      reported: true,
      note: '模型备注',
      usage: null,
      model: null,
      truncated: false,
    })

    const row = service.list().find((item) => item.name === 'digest')
    assert.ok(row !== undefined)
    assert.equal(row.lastOutcome, 'success')
    assert.equal(row.lastRunAt, '2026-12-07T13:46:09.693Z')
    assert.equal(row.lastDurationMs, 38047)
    assert.equal(row.lastNote, '模型备注')
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('lemon_work_update 保留注释并写回 avatar / schedule / model', async () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    service.create({ name: 'digest' })
    const row = await service.update('digest', {
      avatar: 'fox',
      description: '新的描述',
      schedule: '0 9 * * *',
      timeoutMinutes: 20,
      sessionWorkspace: 'auto',
      sessionWorkspaceName: '发布摘要',
      model: { provider: 'deepseek', model: 'deepseek-v4.1-flash' },
    })
    assert.equal(row.avatar, 'fox')
    assert.equal(row.description, '新的描述')
    assert.equal(row.schedule, '0 9 * * *')
    assert.equal(row.timeoutMinutes, 20)
    assert.equal(row.sessionWorkspace, 'auto')
    assert.equal(row.sessionWorkspaceName, '发布摘要')
    assert.deepEqual(row.model, { provider: 'deepseek', model: 'deepseek-v4.1-flash' })

    const yml = readFileSync(join(workersDir(ws), 'digest', 'worker.yml'), 'utf8')
    assert.match(yml, /# Worker 配置/)
    assert.match(yml, /avatar: fox/)
    assert.match(yml, /timeout_minutes: 20/)
    assert.match(yml, /session_workspace: auto/)
    assert.match(yml, /session_workspace_name: 发布摘要/)
    assert.match(yml, /provider: deepseek/)
    await assert.rejects(() => service.update('digest', { schedule: 'bad cron' }), /schedule/)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('lemon_work_worker_delete 删除目录、工作区记录和状态文件，保留会话记录', async () => {
  const ws = workspace()
  try {
    const deleted: string[] = []
    const space = join(ws, '.lemon', 'workers', 'digest', 'workspace')
    const registry = {
      resolveByPath: async (path: string) => (path === space ? { id: 'w-digest', path } : undefined),
      delete: async (id: string) => {
        deleted.push(id)
      },
    }
    const service = new WorkerService({} as Context, {
      workspaces: () => [ws],
      memoryDir: '.lemon',
      config: CONFIG,
      workspaceRegistry: () => registry,
    })
    const created = service.create({ name: 'digest', space: 'autonomous' })
    const runtime = join(ws, '.lemon', 'runtime', 'workers')
    mkdirSync(runtime, { recursive: true })
    const statePath = join(runtime, 'state.json')
    writeFileSync(
      statePath,
      JSON.stringify({
        schema: 1,
        workers: {
          [`${ws}\u0000digest`]: {
            lastRunAt: null,
            lastRunId: null,
            lastTrigger: null,
            lastSessionId: null,
            lastOutcome: 'success',
            lastNote: null,
            lastDurationMs: null,
            lastMinute: null,
            active: null,
            daily: { date: '', count: 0 },
          },
        },
      }),
    )
    service.start()
    service.stop()

    const result = await service.remove('digest')

    assert.equal(result.directory, created.directory)
    assert.equal(result.workspaceDeleted, true)
    assert.deepEqual(deleted, ['w-digest'])
    assert.equal(existsSync(created.directory), false)
    const state = JSON.parse(readFileSync(statePath, 'utf8')) as { workers: Record<string, unknown> }
    assert.deepEqual(state.workers, {})
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('lemon_work_worker_delete 的 project 空间不会删除项目 workspace 记录', async () => {
  const ws = workspace()
  try {
    const deleted: string[] = []
    const registry = {
      resolveByPath: async (path: string) => (path === ws ? { id: 'w-project', path } : undefined),
      delete: async (id: string) => {
        deleted.push(id)
      },
    }
    const service = new WorkerService({} as Context, {
      workspaces: () => [ws],
      memoryDir: '.lemon',
      config: CONFIG,
      workspaceRegistry: () => registry,
    })
    const created = service.create({ name: 'cleanup', space: 'project' })

    const result = await service.remove('cleanup')

    assert.equal(result.workspaceDeleted, false)
    assert.deepEqual(deleted, [])
    assert.equal(existsSync(created.directory), false)
    await assert.rejects(() => service.remove('missing'), /没有名为 missing/)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('lemon_work_worker_delete 的 autonomous workspace 指向项目根时也不会删除项目记录', async () => {
  const ws = workspace()
  try {
    const deleted: string[] = []
    const registry = {
      resolveByPath: async (path: string) => (path === join(ws, '.lemon', 'workers', 'link', 'workspace') ? { id: 'w-project', path: ws } : undefined),
      delete: async (id: string) => {
        deleted.push(id)
      },
    }
    const service = new WorkerService({} as Context, {
      workspaces: () => [ws],
      memoryDir: '.lemon',
      config: CONFIG,
      workspaceRegistry: () => registry,
    })
    const created = service.create({ name: 'link', space: 'autonomous' })
    const space = join(created.directory, 'workspace')
    rmSync(space, { recursive: true, force: true })
    symlinkSync(ws, space, 'dir')

    const result = await service.remove('link')

    assert.equal(result.workspaceDeleted, false)
    assert.deepEqual(deleted, [])
    assert.equal(existsSync(created.directory), false)
    assert.equal(existsSync(ws), true)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

function runRecord(index: number): WorkerRunRecord {
  return {
    v: 1,
    runId: `r-${index}`,
    ts: '2026-12-06T00:00:00.000Z',
    trigger: 'manual',
    outcome: 'success',
    durationMs: 100,
    sessionId: `worker-digest-r-${index}`,
    text: `第 ${index} 次`,
    reply: `回复 ${index}`,
    reported: index % 2 === 0,
    note: '',
    usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 },
    model: { provider: 'deepseek', model: 'deepseek-v4.1-flash' },
    truncated: false,
  }
}


test('Worker 创建 worker-done：YAML、解析和面板行都带 trigger', () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    service.create({ name: 'upstream', schedule: '* * * * *' })
    const created = service.create({
      name: 'downstream',
      trigger: 'worker-done',
      workerDone: { after: 'upstream', on: 'failure' },
    })
    assert.equal(created.trigger, 'worker-done')
    assert.equal(created.nextRunAt, null)
    const yml = readFileSync(join(created.directory, 'worker.yml'), 'utf8')
    assert.match(yml, /trigger: worker-done/)
    assert.match(yml, /worker_done:/)
    assert.match(yml, /after: "upstream"/)
    assert.match(yml, /on: failure/)
    assert.doesNotMatch(yml, /^schedule:/m)

    const worker = loadWorkspaceWorkers(ws).find((item) => item.name === 'downstream')
    assert.ok(worker !== undefined)
    assert.equal(worker.trigger.kind, 'worker-done')
    if (worker.trigger.kind !== 'worker-done') return
    assert.equal(worker.trigger.after, 'upstream')
    assert.equal(worker.trigger.on, 'failure')
    assert.equal(worker.schedule, '')
    assert.equal(worker.nextFire, null)
    assert.deepEqual(worker.problems, [])

    const row = service.list().find((item) => item.name === 'downstream')
    assert.ok(row !== undefined)
    assert.equal(row.trigger, 'worker-done')
    assert.deepEqual(row.workerDone, { after: 'upstream', on: 'failure' })
    assert.equal(row.runnable, true)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('worker-done 缺少 after / on 非法会进入 problems', () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    service.create({ name: 'upstream' })
    const directory = join(workersDir(ws), 'downstream')
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 'worker.yml'), [
      'trigger: worker-done',
      'worker_done:',
      '  on: sometimes',
      '',
    ].join('\n'))
    const worker = loadWorkspaceWorkers(ws).find((item) => item.name === 'downstream')
    assert.ok(worker !== undefined)
    assert.ok(worker.problems.some((problem) => problem.includes('after')))
    assert.ok(worker.problems.some((problem) => problem.includes('success')))
    assert.equal(worker.trigger.kind, 'worker-done')
    if (worker.trigger.kind === 'worker-done') assert.equal(worker.trigger.on, 'success')
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('worker-done driver：首次只建基线，新记录按 on 触发且不重复', () => {
  const ws = workspace()
  try {
    const dir = join(workersDir(ws), 'upstream')
    mkdirSync(dir, { recursive: true })
    const trigger: WorkerDoneTrigger = {
      kind: 'worker-done',
      after: 'upstream',
      on: 'success',
      workerDir: dir,
      rawAfter: 'upstream',
    }
    appendRecord(dir, 'run-1', 'success', '2026-12-06T04:00:00.000Z')
    const state = emptyTriggerState(workerDoneDriver.signature(trigger))
    assert.equal(workerDoneDriver.prime(trigger, state, new Date('2026-12-06T04:00:00.000Z')), true)
    assert.equal(state.delivered, 'run-1')

    appendRecord(dir, 'run-2', 'failure', '2026-12-06T04:01:00.000Z')
    let observation = workerDoneDriver.observe(trigger, state, new Date('2026-12-06T04:01:05.000Z'))
    assert.equal(observation.signal, null)
    assert.equal(state.delivered, 'run-2')

    appendRecord(dir, 'run-3', 'success', '2026-12-06T04:02:00.000Z')
    observation = workerDoneDriver.observe(trigger, state, new Date('2026-12-06T04:02:05.000Z'))
    assert.equal(observation.signal?.kind, 'worker-done')
    assert.equal(observation.signal?.version, 'run-3')
    assert.equal(observation.signal?.path, join(dir, 'runs.jsonl'))
    if (observation.signal !== null) commitTriggerState(state, observation.signal, new Date('2026-12-06T04:02:05.000Z'))
    assert.equal(state.delivered, 'run-3')

    const again = workerDoneDriver.observe(trigger, state, new Date('2026-12-06T04:03:00.000Z'))
    assert.equal(again.signal, null)
    assert.equal(again.stateChanged, false)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('worker-done driver：空基线后的第一条记录会触发，failure 只匹配 failure', () => {
  const ws = workspace()
  try {
    const dir = join(workersDir(ws), 'upstream')
    mkdirSync(dir, { recursive: true })
    const success: WorkerDoneTrigger = {
      kind: 'worker-done', after: 'upstream', on: 'success', workerDir: dir, rawAfter: 'upstream',
    }
    const state = emptyTriggerState(workerDoneDriver.signature(success))
    assert.equal(workerDoneDriver.prime(success, state, new Date('2026-12-06T04:00:00.000Z')), true)
    assert.equal(state.delivered, '')
    appendRecord(dir, 'first', 'no_work', '2026-12-06T04:00:00.000Z')
    const observation = workerDoneDriver.observe(success, state, new Date('2026-12-06T04:00:05.000Z'))
    assert.equal(observation.signal?.version, 'first')

    const failure = { ...success, on: 'failure' as const }
    const fresh = emptyTriggerState(workerDoneDriver.signature(failure))
    workerDoneDriver.prime(failure, fresh, new Date('2026-12-06T04:00:00.000Z'))
    appendRecord(dir, 'ok', 'success', '2026-12-06T04:01:00.000Z')
    assert.equal(workerDoneDriver.observe(failure, fresh, new Date('2026-12-06T04:01:05.000Z')).signal, null)
    appendRecord(dir, 'bad', 'timeout', '2026-12-06T04:02:00.000Z')
    assert.equal(workerDoneDriver.observe(failure, fresh, new Date('2026-12-06T04:02:05.000Z')).signal?.version, 'bad')
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

function appendRecord(dir: string, runId: string, outcome: WorkerRunRecord['outcome'], ts: string): void {
  appendRunRecord(dir, {
    v: 1,
    runId,
    ts,
    trigger: 'cron',
    outcome,
    durationMs: 1_000,
    sessionId: `worker-upstream-${runId}`,
    text: outcome,
    reply: '',
    reported: true,
    note: '',
    usage: null,
    model: null,
    truncated: false,
  })
}


test('Worker worker-done：engine 观察到上游新记录后启动下游 Worker', async () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    service.create({ name: 'upstream', schedule: '* * * * *' })
    service.create({ name: 'downstream', trigger: 'worker-done', workerDone: { after: 'upstream' } })
    const upstreamDir = join(workersDir(ws), 'upstream')
    appendRecord(upstreamDir, 'base', 'success', '2026-12-06T04:00:00.000Z')

    const harness = service as unknown as {
      reload(): WorkerDefinition[]
      targetOf(worker: WorkerDefinition): TriggerTarget<{ worker: WorkerDefinition }>
      engine: { dispatch(targets: TriggerTarget<{ worker: WorkerDefinition }>[], now: Date): void }
      state: { workers: Record<string, { lastTrigger: string | null }> }
    }
    const downstream = harness.reload().find((item) => item.name === 'downstream')
    assert.ok(downstream !== undefined)
    const target = harness.targetOf(downstream)
    const key = `${ws}\u0000downstream`

    harness.engine.dispatch([target], new Date('2026-12-06T04:00:05.000Z'))
    assert.equal(harness.state.workers[key]?.lastTrigger ?? null, null)

    appendRecord(upstreamDir, 'next', 'success', '2026-12-06T04:01:00.000Z')
    harness.engine.dispatch([target], new Date('2026-12-06T04:01:05.000Z'))
    assert.equal(harness.state.workers[key]?.lastTrigger, 'worker-done')

    // 给 runWorker 的 async 失败流程一个收尾机会；调度状态在启动时已经写入。
    await new Promise((resolve) => setTimeout(resolve, 20))
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('deliverables：默认每个 Worker 最近一次运行，按时间倒序', () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    const upstream = service.create({ name: 'upstream' })
    const downstream = service.create({ name: 'downstream' })
    const existing = join(ws, 'out', 'a.json')
    mkdirSync(join(ws, 'out'), { recursive: true })
    writeFileSync(existing, 'hello')
    appendDeliverableRecord(upstream.directory, 'up-1', '2026-12-08T01:00:00.000Z', [
      { path: existing, description: '原始数据' },
    ])
    appendDeliverableRecord(upstream.directory, 'up-2', '2026-12-08T02:00:00.000Z', [
      { path: join(ws, 'out', 'missing.md'), description: '旧文件' },
    ])
    appendDeliverableRecord(downstream.directory, 'down-1', '2026-12-08T03:00:00.000Z', [])

    const result = service.deliverables({ workspace: ws })
    assert.equal(result.runs.length, 2)
    assert.equal(result.runs[0]?.worker, 'downstream')
    assert.equal(result.runs[0]?.deliverables.length, 0)
    assert.equal(result.runs[1]?.worker, 'upstream')
    assert.equal(result.runs[1]?.deliverables[0]?.exists, false)
    assert.equal(result.runs[1]?.deliverables[0]?.description, '旧文件')
    assert.equal(service.deliverables({ cwd: join(ws, 'out') }).workspace, ws)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('deliverables：worker 过滤、limit 和文件大小', () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    const upstream = service.create({ name: 'upstream' })
    const file = join(ws, 'out', 'report.md')
    mkdirSync(join(ws, 'out'), { recursive: true })
    writeFileSync(file, '0123456789')
    appendDeliverableRecord(upstream.directory, 'run-1', '2026-12-08T01:00:00.000Z', [
      { path: file, description: '报告' },
    ])
    appendDeliverableRecord(upstream.directory, 'run-2', '2026-12-08T02:00:00.000Z', [])
    appendDeliverableRecord(upstream.directory, 'run-3', '2026-12-08T03:00:00.000Z', [])

    const result = service.deliverables({ workspace: ws, worker: 'upstream', limit: 2 })
    assert.equal(result.runs.length, 2)
    assert.equal(result.total, 3)
    assert.equal(result.runs[0]?.ts, '2026-12-08T03:00:00.000Z')
    assert.equal(result.runs[1]?.ts, '2026-12-08T02:00:00.000Z')
    assert.throws(() => service.deliverables({ workspace: ws, worker: 'nope' }), /没有名为 nope/)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('deliverables：查询时报告文件是否存在和大小', () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    const worker = service.create({ name: 'digest' })
    const file = join(ws, 'out', 'data.json')
    mkdirSync(join(ws, 'out'), { recursive: true })
    writeFileSync(file, '{"ok":true}')
    appendDeliverableRecord(worker.directory, 'run-1', '2026-12-08T01:00:00.000Z', [
      { path: file, description: '数据' },
    ])
    const result = service.deliverables({ workspace: ws })
    const item = result.runs[0]?.deliverables[0]
    assert.equal(item?.exists, true)
    assert.equal(item?.directory, false)
    assert.equal(item?.bytes, 11)
    assert.equal(item?.description, '数据')
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('Worker 任务以 lemon-worker source 投递，不冒充真人输入', () => {
  const message = workerTaskMessage('整理今天的记录')
  assert.equal(message.role, 'user')
  assert.equal(message.source.kind, 'lemon-worker')
  assert.deepEqual(message.content, [{ type: 'text', text: '整理今天的记录' }])
  assert.ok(message.id.length > 0)
})

test('lemon_work_worker_report 接受绝对路径 deliverables，拒绝相对路径', async () => {
  const reports: WorkerReport[] = []
  const tool = workerReportTool((report) => {
    reports.push(report)
  }) as { execute(args: unknown, exec: { concludeTurn?(): void }): Promise<unknown> }
  const absolute = join(tmpdir(), 'lemon-deliverable.json')
  await tool.execute({
    status: 'done',
    summary: '生成了文件',
    deliverables: [{ path: absolute, description: '产物' }],
  }, {})
  assert.deepEqual(reports[0]?.deliverables, [{ path: absolute, description: '产物' }])

  await assert.rejects(
    () => tool.execute({ status: 'done', summary: 'ok', deliverables: [{ path: 'relative.json' }] }, {}),
    /绝对路径/,
  )
})

test('面板交付物：按路径去重并取最近运行', () => {
  const record = (runId: string, ts: string, deliverables: WorkerDeliverable[]): WorkerRunRecord => ({
    v: 1,
    runId,
    ts,
    trigger: 'cron',
    outcome: 'success',
    durationMs: 1_000,
    sessionId: `panel-${runId}`,
    text: runId,
    reply: '',
    reported: true,
    note: '',
    usage: null,
    model: null,
    deliverables,
    truncated: false,
  })
  const items = recentDeliverables([
    record('new', '2026-12-08T10:00:00.000+08:00', [
      { path: '/tmp/a.json', description: '新版本' },
      { path: '/tmp/b.json' },
    ]),
    record('old', '2026-12-08T09:00:00.000+08:00', [
      { path: '/tmp/a.json', description: '旧版本' },
    ]),
  ])
  assert.deepEqual(items.map((item) => [item.path, item.description, item.runId]), [
    ['/tmp/a.json', '新版本', 'new'],
    ['/tmp/b.json', undefined, 'new'],
  ])
})

test('面板交付物：按会话分块，同一会话的多次运行各自保留交付物', () => {
  const record = (
    runId: string,
    sessionId: string,
    ts: string,
    deliverables: WorkerDeliverable[],
  ): WorkerRunRecord => ({
    v: 1,
    runId,
    ts,
    trigger: 'cron',
    outcome: 'success',
    durationMs: 1_000,
    sessionId,
    text: `摘要 ${runId}`,
    reply: '',
    reported: true,
    note: '',
    usage: null,
    model: null,
    deliverables,
    truncated: false,
  })
  const groups = deliverablesBySession([
    record('r4', 's2', '2026-12-08T10:10:00.000+08:00', [
      { path: '/tmp/c.md', description: '新会话' },
    ]),
    record('r3', 's1', '2026-12-08T10:00:00.000+08:00', [
      { path: '/tmp/a.json', description: '第二次' },
      { path: '/tmp/a.json', description: '同次重复' },
      { path: '' },
    ]),
    record('r2', 's1', '2026-12-08T09:00:00.000+08:00', [
      { path: '/tmp/a.json', description: '第一次' },
    ]),
    record('r1', 's3', '2026-12-08T08:00:00.000+08:00', []),
  ])
  assert.deepEqual(
    groups.map((group) => [
      group.sessionId,
      group.total,
      group.runs.map((run) => [
        run.record.runId,
        run.deliverables.map((item) => [item.path, item.description]),
      ]),
    ]),
    [
      ['s2', 1, [['r4', [['/tmp/c.md', '新会话']]]]],
      [
        's1',
        2,
        [
          ['r3', [['/tmp/a.json', '第二次']]],
          ['r2', [['/tmp/a.json', '第一次']]],
        ],
      ],
    ],
  )
})

function appendDeliverableRecord(
  dir: string,
  runId: string,
  ts: string,
  deliverables: WorkerDeliverable[],
): void {
  appendRunRecord(dir, {
    v: 1,
    runId,
    ts,
    trigger: 'cron',
    outcome: 'success',
    durationMs: 1_000,
    sessionId: `worker-deliverable-${runId}`,
    text: `摘要 ${runId}`,
    reply: '',
    reported: true,
    note: '',
    usage: null,
    model: null,
    deliverables,
    truncated: false,
  })
}

test('lemon_work_worker_create 支持 job-done：写 job_done 块并在行上返回条件', () => {
  const ws = workspace()
  try {
    const jobs = join(ws, '.lemon', 'jobs', 'build')
    mkdirSync(jobs, { recursive: true })
    writeFileSync(join(jobs, 'job.yml'), 'description: build\ncommand: "echo build"\nschedule: "0 * * * *"\n')
    const service = serviceFor(ws)
    const created = service.create({
      name: 'after-build',
      description: '构建后运行',
      trigger: 'job-done',
      jobDone: { after: 'build', on: ['failure', 'timeout'] },
      memory: 'read',
    })
    assert.equal(created.trigger, 'job-done')
    assert.equal(created.nextRunAt, null)
    const yml = readFileSync(join(created.directory, 'worker.yml'), 'utf8')
    assert.match(yml, /trigger: job-done/)
    assert.match(yml, /job_done:/)
    assert.match(yml, /after: "build"/)
    assert.match(yml, /on: \["failure","timeout"\]/)
    const row = service.list().find((item) => item.name === 'after-build')
    assert.deepEqual(row?.jobDone, { after: 'build', on: ['failure', 'timeout'] })

    const signaled = service.create({
      name: 'after-ready',
      description: '有下一步时运行',
      trigger: 'job-done',
      jobDone: { after: 'build', on: ['ready', 'idle'] },
      memory: 'read',
    })
    const signalYml = readFileSync(join(signaled.directory, 'worker.yml'), 'utf8')
    assert.match(signalYml, /on: \["ready","idle"\]/)
    const signalRow = service.list().find((item) => item.name === 'after-ready')
    assert.deepEqual(signalRow?.jobDone, { after: 'build', on: ['ready', 'idle'] })
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('stopRun：没有在运行时给出错误', async () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    service.create({ name: 'idle' })
    await assert.rejects(service.stopRun('idle'), /没有在运行/)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})
