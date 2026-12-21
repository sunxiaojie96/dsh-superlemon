import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'

import { registerMemoryContext } from '../src/host/agent/context.ts'
import type { DshPreStepDecision, DshPreStepPayload } from '../src/host/agent/contracts.ts'
import { LemonMemoryService } from '../src/host/lemon-memory-service.ts'
import { getLastQuery, recordLastQuery } from '../src/host/retrieval/diagnostics.ts'
import { finishRetrievalRun, startRetrievalRun } from '../src/host/retrieval/runs.ts'
import {
  DEFAULT_CONTEXT_SETTINGS,
  type LemonMemoryContextSettings,
} from '../src/shared/settings.ts'

const TODAY = new Date(2026, 11, 4, 16, 0, 0)

type Listener = (payload: DshPreStepPayload, next: () => Promise<DshPreStepDecision>) => Promise<DshPreStepDecision>

test('对话检索关闭时，宿主不收集分词诊断、不注入检索卡片，也不产生检索运行记录', async () => {
  const project = await mkdtemp(join(tmpdir(), 'dsh-superlemon-gating-'))
  const root = join(project, '.lemon', 'memory')
  try {
    await mkdir(join(root, 'knowledge'), { recursive: true })
    let listener: Listener | undefined
    const ctx = {
      on: (_event: string, fn: Listener) => {
        listener = fn
        return () => {}
      },
    } as unknown as Context
    let settings: LemonMemoryContextSettings = { ...DEFAULT_CONTEXT_SETTINGS }
    registerMemoryContext(ctx, () => TODAY, '.lemon', () => settings)
    assert.ok(listener)
    const receive = listener

    const agentFor = (sessionId: string) => ({
      session: {
        header: { id: sessionId, cwd: project },
        snapshotEvents: () => [],
        surface: { nodes: new Set<number>() },
      },
    })
    const payloadFor = (sessionId: string, turn: number): DshPreStepPayload => {
      const messages = [
        { role: 'user', content: [{ type: 'text' as const, text: '黑白界面怎么做' }], source: { kind: 'user' } },
      ]
      return {
        agent: agentFor(sessionId),
        messages,
        turn,
        step: 1,
        signal: new AbortController().signal,
      } as unknown as DshPreStepPayload
    }
    const next = async (): Promise<DshPreStepDecision> => ({ kind: 'enter', messages: payloadFor('next', 1).messages })

    // 总开关关闭：即使旧配置还留着 related / showCard / showTokenDebug=true，也不收集诊断。
    const disabledSession = 'gating-disabled-session'
    settings = {
      ...DEFAULT_CONTEXT_SETTINGS,
      enabled: false,
      brief: false,
      related: true,
      showTokenDebug: true,
      retrieval: { ...DEFAULT_CONTEXT_SETTINGS.retrieval, showCard: true },
    }
    const disabled = await receive(payloadFor(disabledSession, 1), next)
    assert.equal(disabled.kind, 'enter')
    assert.equal(getLastQuery(disabledSession), undefined)

    // 总开关开启但对话检索关闭：首轮不记录诊断，第二轮不附加任何检索卡片。
    const offSession = 'gating-related-off-session'
    settings = {
      ...DEFAULT_CONTEXT_SETTINGS,
      enabled: true,
      brief: true,
      related: false,
      showTokenDebug: true,
      retrieval: { ...DEFAULT_CONTEXT_SETTINGS.retrieval, showCard: true, mode: 'model', provider: 'p', model: 'm' },
    }
    const offFirst = await receive(payloadFor(offSession, 1), next)
    assert.equal(offFirst.kind, 'enter')
    assert.equal(getLastQuery(offSession), undefined)
    const offSecond = await receive(payloadFor(offSession, 2), next)
    assert.equal(offSecond.kind, 'enter')
    if (offSecond.kind !== 'enter') return
    assert.equal(offSecond.messages.length, 1)
    assert.equal(offSecond.messages[0]?.source?.retrieval, undefined)

    // 真正开启后才开始记录；再关闭时立即停止附加检索信息。
    const onSession = 'gating-related-on-session'
    settings = {
      ...settings,
      enabled: true,
      related: true,
      brief: false,
      retrieval: { ...settings.retrieval, showCard: true, mode: 'lexical' },
    }
    const onFirst = await receive(payloadFor(onSession, 1), next)
    assert.equal(onFirst.kind, 'enter')
    assert.equal(getLastQuery(onSession)?.query, '黑白界面怎么做')
    const onSecond = await receive(payloadFor(onSession, 2), next)
    assert.equal(onSecond.kind, 'enter')
    if (onSecond.kind !== 'enter') return
    assert.equal(onSecond.messages[0]?.source?.retrieval?.mode, 'lexical')

    settings = { ...settings, related: false }
    const turnedOff = await receive(payloadFor(onSession, 2), next)
    assert.equal(turnedOff.kind, 'enter')
    if (turnedOff.kind !== 'enter') return
    assert.equal(turnedOff.messages.length, 1)
    assert.equal(turnedOff.messages[0]?.source?.retrieval, undefined)
  } finally {
    await rm(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  }
})

test('对话检索关闭时，服务端的分词诊断、运行状态和运行列表一并关闭', async () => {
  const run = startRetrievalRun('gating-service-session', 2, '测试问题', 'model')
  finishRetrievalRun(run.id, { keywords: ['测试'], hits: [], durationMs: 1 })
  recordLastQuery('gating-service-session', '测试问题')

  let settings: LemonMemoryContextSettings = { ...DEFAULT_CONTEXT_SETTINGS }
  const serviceCtx = {
    reflect: { provide: () => () => {} },
    get: () => undefined,
  } as unknown as Context
  const service = new LemonMemoryService(serviceCtx, '.lemon', 'full', () => settings)

  // 默认（related=false）时，即使旧配置的展示开关为 true，也不暴露检索数据。
  settings = {
    ...DEFAULT_CONTEXT_SETTINGS,
    enabled: true,
    brief: true,
    related: false,
    showTokenDebug: true,
    retrieval: { ...DEFAULT_CONTEXT_SETTINGS.retrieval, showCard: true },
  }
  assert.equal(service.retrievalStatus(), null)
  assert.deepEqual(service.retrievalRuns(), [])
  assert.equal(await service.tokenDebug('gating-service-session'), null)

  // enabled=false 时同样全部关闭，哪怕 related=true。
  settings = { ...settings, enabled: false, related: true }
  assert.equal(service.retrievalStatus(), null)
  assert.deepEqual(service.retrievalRuns(), [])
  assert.equal(await service.tokenDebug('gating-service-session'), null)

  // 真正开启且 showTokenDebug 打开时恢复原有能力。
  settings = { ...settings, enabled: true, related: true, showTokenDebug: true }
  assert.equal(service.retrievalStatus()?.id, run.id)
  assert.deepEqual(service.retrievalRuns().map((item) => item.id), [run.id])
  const debug = await service.tokenDebug('gating-service-session')
  assert.ok(debug)
  assert.equal(debug.messages[0]?.query, '测试问题')

  // 对话检索仍在，但分词展示开关关闭时，仅关闭分词诊断。
  settings = { ...settings, showTokenDebug: false }
  assert.equal(await service.tokenDebug('gating-service-session'), null)
})
