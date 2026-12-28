import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'

import { appendRunRecord, readRunRecords, runsFile } from '../src/host/worker/runs.ts'
import { runWorker } from '../src/host/worker/runner.ts'
import { WorkerService } from '../src/host/worker/service.ts'
import { loadWorkspaceWorkers } from '../src/host/worker/workers.ts'
import { workerTools, workerWakeTool } from '../src/host/worker/tools.ts'
import {
  actionKeyOf,
  advanceTrace,
  collectProcessSteps,
  createTraceState,
  PROCESS_STEP_LIMIT,
  type TraceEvent,
} from '../src/host/worker/trace.ts'
import type { WorkerRunRecord } from '../src/shared/worker.ts'

function event(seq: number, type: string, time: number, data?: TraceEvent['data']): TraceEvent {
  return { type, seq, time, ...(data === undefined ? {} : { data }) }
}

function sampleEvents(): TraceEvent[] {
  return [
    event(0, 'turn/start', 500, { reason: { kind: 'scheduled' } }),
    event(1, 'assistant/message', 600, {
      message: { content: [{ type: 'text', text: '上一轮' }] },
    }),
    event(2, 'assistant/message', 1000, {
      message: { content: [{ type: 'text', text: '我先读取文件' }] },
    }),
    event(3, 'tool/call', 1100, {
      callId: 'c1',
      name: 'read_file',
      arguments: '{"path":"/a"}',
    }),
    event(4, 'tool/result', 1150, {
      message: {
        toolCallId: 'c1',
        content: [{ type: 'text', text: 'file content' }],
        isError: false,
      },
    }),
    event(5, 'assistant/message', 1200, {
      message: { content: [{ type: 'text', text: '完成了' }] },
    }),
    event(6, 'turn/end', 1300, { reason: { kind: 'completed' } }),
  ]
}

test('执行过程归纳：回复、工具入参与结果、耗时与成功状态', () => {
  const events = sampleEvents().filter((item) => (item.seq ?? 0) >= 2 && (item.seq ?? 0) < 6)
  const collected = collectProcessSteps(events)
  assert.equal(collected.total, 3)
  assert.equal(collected.truncated, false)
  assert.equal(collected.steps.length, 3)
  assert.equal(collected.steps[0]?.kind, 'reply')
  assert.equal(collected.steps[0]?.text, '我先读取文件')
  assert.equal(collected.steps[1]?.kind, 'tool')
  assert.equal(collected.steps[1]?.tool, 'read_file')
  assert.equal(collected.steps[1]?.text, '{"path":"/a"}')
  assert.equal(collected.steps[1]?.args, '{"path":"/a"}')
  assert.equal(collected.steps[1]?.result, 'file content')
  assert.equal(collected.steps[1]?.ok, true)
  assert.equal(collected.steps[1]?.durationMs, 50)
  assert.equal(collected.steps[1]?.at, new Date(1100).toISOString())
  assert.equal(collected.steps[2]?.kind, 'reply')
  assert.equal(collected.steps[2]?.text, '完成了')
})

test('执行过程归纳：思考内容单独成步并排在回复和工具前', () => {
  const collected = collectProcessSteps([
    event(0, 'assistant/message', 1000, {
      message: {
        content: [
          { type: 'reasoning', text: '先读取文件\n再决定下一步' },
          { type: 'text', text: '我先读取文件' },
        ],
      },
    }),
    event(1, 'tool/call', 1100, {
      callId: 'c1',
      name: 'read_file',
      arguments: '{"path":"/a"}',
    }),
  ])
  assert.equal(collected.total, 3)
  assert.deepEqual(collected.steps.map((step) => step.kind), ['thinking', 'reply', 'tool'])
  assert.equal(collected.steps[0]?.text, '先读取文件\n再决定下一步')
  assert.equal(collected.steps[0]?.at, new Date(1000).toISOString())
})

test('执行过程归纳：工具失败时用 error.reason 兜底结果文本', () => {
  const collected = collectProcessSteps([
    event(0, 'tool/call', 2000, { callId: 'c2', name: 'bash', arguments: '{"command":"false"}' }),
    event(1, 'tool/result', 2100, {
      message: { toolCallId: 'c2', content: [], isError: true },
      error: { reason: 'exit 1' },
    }),
  ])
  assert.equal(collected.steps.length, 1)
  assert.equal(collected.steps[0]?.ok, false)
  assert.equal(collected.steps[0]?.result, 'exit 1')
  assert.equal(collected.steps[0]?.durationMs, 100)
})

test('执行过程归纳：超过上限只保留最近步骤并记录总数', () => {
  const events: TraceEvent[] = []
  for (let index = 0; index < PROCESS_STEP_LIMIT + 5; index += 1) {
    events.push(event(index, 'assistant/message', 1000 + index, {
      message: { content: [{ type: 'text', text: `步骤 ${index}` }] },
    }))
  }
  const collected = collectProcessSteps(events)
  assert.equal(collected.total, PROCESS_STEP_LIMIT + 5)
  assert.equal(collected.truncated, true)
  assert.equal(collected.steps.length, PROCESS_STEP_LIMIT)
  assert.equal(collected.steps[0]?.seq, 5)
  assert.equal(collected.steps.at(-1)?.seq, PROCESS_STEP_LIMIT + 4)
})

test('执行过程归纳：裁剪后工具结果仍写回对应的步骤', () => {
  const events: TraceEvent[] = []
  for (let index = 0; index < PROCESS_STEP_LIMIT; index += 1) {
    events.push(event(index, 'assistant/message', 1000 + index, {
      message: { content: [{ type: 'text', text: `步骤 ${index}` }] },
    }))
  }
  events.push(event(PROCESS_STEP_LIMIT, 'tool/call', 5000, {
    callId: 'c-last',
    name: 'read_file',
    arguments: '{"path":"/last"}',
  }))
  events.push(event(PROCESS_STEP_LIMIT + 1, 'tool/result', 5050, {
    message: {
      toolCallId: 'c-last',
      content: [{ type: 'text', text: 'last result' }],
      isError: false,
    },
  }))
  const collected = collectProcessSteps(events)
  assert.equal(collected.total, PROCESS_STEP_LIMIT + 1)
  assert.equal(collected.truncated, true)
  assert.equal(collected.steps.length, PROCESS_STEP_LIMIT)
  const last = collected.steps.at(-1)
  assert.equal(last?.kind, 'tool')
  assert.equal(last?.tool, 'read_file')
  assert.equal(last?.result, 'last result')
  assert.equal(last?.ok, true)
  assert.equal(last?.durationMs, 50)
})

test('实时跟踪：增量推进最新动作并匹配工具结果', () => {
  const events: TraceEvent[] = [
    event(0, 'step/start', 1000),
    event(1, 'tool/call', 1100, { callId: 'c1', name: 'bash', arguments: '{"command":"ls"}' }),
  ]
  const session = {
    get seq(): number {
      return events.length
    },
    eventAt(seq: number): TraceEvent | undefined {
      return events[seq]
    },
  }
  const state = createTraceState(0, false)
  const tool = advanceTrace(state, session)
  assert.equal(tool?.phase, 'tool')
  assert.equal(tool?.tool, 'bash')
  assert.equal(tool?.ok, undefined)
  const toolKey = actionKeyOf(tool)
  assert.notEqual(toolKey, '')

  events.push(event(2, 'tool/result', 1200, {
    message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }], isError: false },
  }))
  const done = advanceTrace(state, session)
  assert.equal(done?.phase, 'tool')
  assert.equal(done?.ok, true)
  assert.notEqual(actionKeyOf(done), toolKey)
  assert.equal(state.cursor, 3)

  events.push(event(3, 'assistant/message', 1300, {
    message: { content: [{ type: 'text', text: 'done' }] },
  }))
  const reply = advanceTrace(state, session)
  assert.equal(reply?.phase, 'reply')
  assert.equal(reply?.text, 'done')

  events.push(event(4, 'turn/end', 1400))
  assert.equal(advanceTrace(state, session)?.phase, 'ending')
  assert.equal(actionKeyOf(null), '')
})

test('实时跟踪：下一步 step/start 不会把最新动作冲回思考中', () => {
  const events: TraceEvent[] = [
    event(0, 'turn/start', 1000),
    event(1, 'step/start', 1001),
    event(2, 'assistant/message', 1100, {
      message: { content: [{ type: 'reasoning', text: '先跑命令' }] },
    }),
    event(3, 'tool/call', 1101, { callId: 'c1', name: 'bash', arguments: '{"command":"ls"}' }),
    event(4, 'tool/result', 1120, {
      message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }], isError: false },
    }),
    event(5, 'step/end', 1121),
    event(6, 'step/start', 1122),
  ]
  const session = {
    get seq(): number {
      return events.length
    },
    eventAt(seq: number): TraceEvent | undefined {
      return events[seq]
    },
  }
  const state = createTraceState(0, false)
  const latest = advanceTrace(state, session)
  // 最新动作保留已完成的工具调用，轮询在模型思考期间也能读到。
  assert.equal(latest?.phase, 'tool')
  assert.equal(latest?.tool, 'bash')
  assert.equal(latest?.ok, true)
  assert.equal(latest?.seq, 4)
})

test('运行记录读取：保留合法回合区间，丢弃不完整或倒序区间', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lemon-worker-trace-runs-'))
  try {
    const base: WorkerRunRecord = {
      v: 1,
      runId: 'run-1',
      ts: '2026-12-16T00:00:00.000Z',
      trigger: 'manual',
      outcome: 'success',
      durationMs: 100,
      sessionId: 's1',
      text: '',
      reply: '',
      reported: false,
      note: '',
      usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 },
      model: { provider: 'deepseek', model: 'deepseek-v4.1-flash' },
      truncated: false,
      seqStart: 2,
      seqEnd: 5,
    }
    appendRunRecord(dir, base)
    writeFileSync(runsFile(dir), `${JSON.stringify({ ...base, runId: 'run-2', seqStart: 5, seqEnd: 2 })}\n`, { flag: 'a' })
    writeFileSync(runsFile(dir), `${JSON.stringify({ ...base, runId: 'run-3', seqStart: -1, seqEnd: 4 })}\n`, { flag: 'a' })
    writeFileSync(runsFile(dir), `${JSON.stringify({ ...base, runId: 'run-4', seqStart: 1.5, seqEnd: 4 })}\n`, { flag: 'a' })
    const runs = readRunRecords(dir, 10).runs
    const byId = new Map(runs.map((run) => [run.runId, run]))
    assert.equal(byId.get('run-1')?.seqStart, 2)
    assert.equal(byId.get('run-1')?.seqEnd, 5)
    for (const id of ['run-2', 'run-3', 'run-4']) {
      assert.equal(byId.get(id)?.seqStart, undefined)
      assert.equal(byId.get(id)?.seqEnd, undefined)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Worker 执行过程：按回合序号精确读取，旧记录按时间近似', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'lemon-worker-process-'))
  const events = sampleEvents()
  try {
    mkdirSync(join(ws, '.lemon', 'memory', 'user'), { recursive: true })
    const ctx = {
      get: (name: string) => name === 'sessionQuery'
        ? { readSession: async () => ({ events }) }
        : undefined,
    } as unknown as Context
    const service = new WorkerService(ctx, {
      workspaces: () => [ws],
      memoryDir: '.lemon',
      config: { enabled: true },
    })
    const created = service.create({ name: 'digest', schedule: '' })
    const base: WorkerRunRecord = {
      v: 1,
      runId: 'run-exact',
      ts: new Date(1300).toISOString(),
      trigger: 'manual',
      outcome: 'success',
      durationMs: 300,
      sessionId: 's1',
      text: '',
      reply: '',
      reported: false,
      note: '',
      usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 },
      model: { provider: 'deepseek', model: 'deepseek-v4.1-flash' },
      truncated: false,
      seqStart: 2,
      seqEnd: 6,
    }
    appendRunRecord(created.directory, base)
    appendRunRecord(created.directory, {
      ...base,
      runId: 'run-legacy',
      ts: new Date(1200).toISOString(),
      durationMs: 200,
      seqStart: undefined,
      seqEnd: undefined,
    })

    const exact = await service.process('digest', ws, 'run-exact')
    assert.equal(exact.mode, 'exact')
    assert.equal(exact.total, 3)
    assert.equal(exact.steps[1]?.tool, 'read_file')
    assert.equal(exact.steps[1]?.ok, true)

    const legacy = await service.process('digest', ws, 'run-legacy')
    assert.equal(legacy.mode, 'time-window')
    assert.equal(legacy.total, 3)
    assert.ok(legacy.note?.includes('近似'))

    await assert.rejects(() => service.process('missing', ws, 'run-exact'), /没有名为 missing/)
    await assert.rejects(() => service.process('digest', ws, 'missing-run'), /找不到运行记录/)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('Worker 运行：取消后的收尾事件计入 seqEnd', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'lemon-worker-cancel-'))
  try {
    mkdirSync(join(ws, '.lemon', 'memory', 'user'), { recursive: true })
    const setup = new WorkerService({} as Context, {
      workspaces: () => [ws],
      memoryDir: '.lemon',
      config: { enabled: true },
    })
    setup.create({ name: 'digest', schedule: '' })
    const worker = loadWorkspaceWorkers(ws, '.lemon')[0]
    assert.ok(worker !== undefined)
    worker.model = { provider: 'deepseek', model: 'deepseek-v4.1-flash' }
    worker.sessionWorkspace = 'none'

    const events: TraceEvent[] = []
    const push = (type: string, data?: TraceEvent['data']): void => {
      events.push(event(events.length, type, 1000 + events.length, data))
    }
    const session = {
      header: { id: 'worker-session' },
      append(): void {},
      get seq(): number {
        return events.length
      },
      eventAt(seq: number): TraceEvent | undefined {
        return events[seq]
      },
    }
    const agent = {
      session,
      status: 'idle',
      async whenIdle(): Promise<void> {},
      followup(): void {
        push('user/message', {})
      },
      cancel(): void {},
    }
    const handle = {
      agent,
      async dispose(): Promise<void> {
        push('assistant/message', {
          message: { content: [{ type: 'text', text: '中断前的部分回复' }] },
        })
        push('turn/end', { reason: { kind: 'aborted' } })
      },
    }
    const ctx = {
      get: (name: string) => name === 'agents'
        ? { create: async () => handle, resume: async () => handle }
        : undefined,
    } as unknown as Context
    const controller = new AbortController()
    controller.abort()

    const outcome = await runWorker(
      ctx,
      worker,
      'run-cancel',
      '做一点事',
      '.lemon',
      null,
      controller.signal,
    )
    assert.equal(outcome.outcome, 'canceled')
    assert.equal(outcome.seqStart, 0)
    assert.equal(outcome.seqEnd, events.length)
    const collected = collectProcessSteps(
      events.slice(outcome.seqStart, outcome.seqEnd),
    )
    assert.equal(collected.steps.at(-1)?.kind, 'reply')
    assert.equal(collected.steps.at(-1)?.text, '中断前的部分回复')
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('Worker 运行：三种权限直接写沙箱模式事件，并始终禁止审批等待', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'lemon-worker-permission-'))
  try {
    mkdirSync(join(ws, '.lemon', 'memory', 'user'), { recursive: true })
    const service = new WorkerService({} as Context, {
      workspaces: () => [ws],
      memoryDir: '.lemon',
      config: { enabled: true },
    })
    service.create({ name: 'guarded' })
    const worker = loadWorkspaceWorkers(ws, '.lemon')[0]
    assert.ok(worker !== undefined)
    worker.model = { provider: 'deepseek', model: 'deepseek-v4.1-flash' }
    worker.sessionWorkspace = 'none'

    for (const permission of ['read-only', 'workspace-write', 'danger-full-access'] as const) {
      worker.permission = permission
      const appended: Array<{ type: string; data?: TraceEvent['data'] }> = []
      const events: TraceEvent[] = []
      const append = (type: string, data?: TraceEvent['data']): void => {
        appended.push(data === undefined ? { type } : { type, data })
        events.push(event(events.length, type, 1000 + events.length, data))
      }
      const session = {
        header: { id: `worker-${permission}` },
        append,
        get seq(): number {
          return events.length
        },
        eventAt(seq: number): TraceEvent | undefined {
          return events[seq]
        },
      }
      const agent = {
        session,
        status: 'idle',
        async whenIdle(): Promise<void> {},
        followup(): void {
          append('turn/start', {})
          append('turn/end', { reason: { kind: 'completed' } })
        },
        cancel(): void {},
      }
      const ctx = {
        get: (name: string) => name === 'agents'
          ? { create: async () => ({ agent, dispose: async () => {} }), resume: async () => ({ agent, dispose: async () => {} }) }
          : undefined,
      } as unknown as Context

      const outcome = await runWorker(ctx, worker, `run-${permission}`, '做一点事', '.lemon')
      assert.equal(outcome.outcome, 'success')
      assert.deepEqual(appended.slice(0, 2), [
        { type: 'sandbox/mode', data: { mode: permission } },
        { type: 'approval/policy', data: { policy: 'never' } },
      ])
      assert.equal(outcome.seqStart, 2)
    }
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('Worker 运行：只有 self-wake Worker 注册唤醒工具', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'lemon-worker-wake-tool-'))
  try {
    mkdirSync(join(ws, '.lemon', 'memory', 'user'), { recursive: true })
    const service = new WorkerService({} as Context, {
      workspaces: () => [ws],
      memoryDir: '.lemon',
      config: { enabled: true },
    })
    service.create({ name: 'waker', trigger: 'self-wake' })
    service.create({ name: 'cron', schedule: '0 9 * * *' })
    assert.equal(
      workerTools(service).some((tool) => tool.name === 'lemon_work_worker_wake'),
      false,
    )
    assert.equal(workerWakeTool(service).name, 'lemon_work_worker_wake')

    const registeredBy = async (name: string): Promise<string[]> => {
      const worker = loadWorkspaceWorkers(ws, '.lemon').find((item) => item.name === name)
      assert.ok(worker !== undefined)
      worker.model = { provider: 'deepseek', model: 'deepseek-v4.1-flash' }
      worker.sessionWorkspace = 'none'
      if (name === 'waker') {
        worker.tools = {
          allow: [
            'read',
            'lemon_work_worker_deliverables',
            'lemon_work_worker_report',
            'lemon_work_worker_raise_blocker',
            'lemon_work_worker_wake',
          ],
        }
      }
      const events: TraceEvent[] = []
      const session = {
        header: { id: `worker-${name}` },
        append(): void {},
        get seq(): number {
          return events.length
        },
        eventAt(seq: number): TraceEvent | undefined {
          return events[seq]
        },
      }
      const registered: string[] = []
      const followed: string[] = []
      const restrictions: unknown[] = []
      const agentCtx = {
        tools: {
          register(tool: { name?: string }): void {
            if (tool.name !== undefined) registered.push(tool.name)
          },
          restrict(filter: unknown): void {
            restrictions.push(filter)
            const inherited = new Set(['read', 'bash', 'apply_patch', 'lemon_work_worker_deliverables'])
            for (const name of (filter as { allow?: readonly string[] }).allow ?? []) {
              if (!inherited.has(name)) throw new Error(`tools.restrict() names unknown inherited tool "${name}"`)
            }
          },
        },
      }
      const agent = {
        session,
        status: 'idle',
        async whenIdle(): Promise<void> {},
        followup(message: { content: { text?: string }[] }): void {
          followed.push(message.content[0]?.text ?? '')
          events.push(event(events.length, 'turn/start', 1000, {}))
          events.push(event(events.length, 'turn/end', 1001, { reason: { kind: 'completed' } }))
        },
        cancel(): void {},
      }
      const handle = { agent, async dispose(): Promise<void> {} }
      const ctx = {
        get: (serviceName: string) => serviceName === 'agents'
          ? {
              create: async (options: { setup?: (raw: unknown, created?: unknown) => Promise<void> }) => {
                await options.setup?.(agentCtx, agent)
                return handle
              },
              resume: async () => handle,
            }
          : undefined,
      } as unknown as Context
      const outcome = await runWorker(
        ctx,
        worker,
        `run-${name}`,
        '做一点事',
        '.lemon',
        null,
        undefined,
        undefined,
        service,
        name === 'waker'
          ? {
              reason: '等上游完成',
              at: new Date(2026, 11, 17, 15, 30),
              source: { mode: 'worker', after: 'builder', outcome: 'success' },
              upstreamRunId: 'run-up',
            }
          : undefined,
      )
      assert.equal(outcome.outcome, 'success', `outcome=${outcome.outcome} note=${outcome.note}`)
      assert.equal(followed.length, 1)
      if (name === 'waker') {
        assert.match(followed[0] ?? '', /# 本次唤醒/)
        assert.match(followed[0] ?? '', /唤醒原因：等上游完成/)
        assert.match(followed[0] ?? '', /builder 的运行（结果 success，runId run-up）/)
      } else {
        assert.equal(followed[0], '做一点事')
      }
      if (name === 'waker') {
        assert.deepEqual(restrictions, [{ allow: ['read', 'lemon_work_worker_deliverables'] }])
      }
      return registered
    }

    const wakerTools = await registeredBy('waker')
    assert.ok(wakerTools.includes('lemon_work_worker_wake'))
    const cronTools = await registeredBy('cron')
    assert.equal(cronTools.includes('lemon_work_worker_wake'), false)
    assert.ok(cronTools.includes('lemon_work_worker_report'))
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})
