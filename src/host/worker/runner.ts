/**
 * 在宿主进程内跑一次 Worker：创建 agent、注入系统提示词与工具、驱动一轮、收集结果。
 *
 * 不依赖 HTTP、不依赖 `dsh headless` 子进程；会话照常写入 session 日志，
 * 也能挂到工作区里，像普通会话一样查看。
 */

import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { basename, isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'

import type {
  WorkerDeliverable,
  WorkerLatestAction,
  WorkerOutcome,
  WorkerReport,
  WorkerUsage,
} from '../../shared/worker.ts'
import { DEFAULT_MEMORY_DIR, findMemoryRoot } from '../memory/layout.ts'
import { workerBlockerTool } from './blocker-tool.ts'
import { isSessionHeld } from './conversation.ts'
import { markLemonWorker } from './marker.ts'
import type { WorkerService } from './service.ts'
import { workerSessionRow } from './session-row.ts'
import { workerWakeTool } from './tools.ts'
import {
  actionKeyOf,
  advanceTrace,
  createTraceState,
  type TraceEvent,
  type TraceSource,
} from './trace.ts'
import {
  ensureWorkerSpace,
  renderWorkerTask,
  syncWorkerSkills,
  workerMemoryPolicy,
  workerSystemPrompt,
  workerToolRestriction,
  type WorkerDefinition,
  type WorkerWakeNotice,
} from './workers.ts'

/**
 * 一次运行的结论。
 *
 * `text` 是给人和面板看的摘要：优先用 lemon_work_worker_report 的 summary，没有汇报时
 * 用最后一轮回复；`reply` 始终保存最后一轮回复的原文，作为汇报缺失或过简时的
 * 兜底；`note` 合并了汇报的 detail 与失败/异常的 turn 结束原因（正常完成不记，
 * 避免和 outcome 重复）。status 已经折进 `outcome`，所以不再单独保留 report 对象。
 */
export interface WorkerRunOutcome {
  outcome: WorkerOutcome
  text: string
  reply: string
  /** 这次运行是否调用过 lemon_work_worker_report；面板用它区分“报告”和“模型回复”。 */
  reported: boolean
  note: string
  sessionId: string
  /** 这次运行属于哪个会话；与 sessionId 相同。 */
  conversationId: string
  /** new=新建，reuse=恢复旧会话。 */
  conversationMode: 'new' | 'reuse'
  /** reuse 失败后回退新建时的原因。 */
  conversationFallback?: string | undefined
  /** 回退原因的分类；`session-held` 表示会话被界面占用，重启宿主前无法复用。 */
  conversationFallbackKind?: 'session-held' | undefined
  durationMs: number
  usage: WorkerUsage | null
  model: { provider: string; model: string } | null
  /** 本次运行产出或修改的文件；没有汇报时为空数组。 */
  deliverables: WorkerDeliverable[]
  /** 本次运行对应的会话事件区间 [seqStart, seqEnd)；没有可用的会话事件时缺省。 */
  seqStart?: number | undefined
  seqEnd?: number | undefined
}

interface WorkerSession extends TraceSource {
  append?(type: string, data: unknown): void
  readonly header?: { id?: string }
}

interface WorkerAgent {
  session: WorkerSession
  readonly status?: string
  followup(message: unknown): Promise<void> | void
  whenIdle(): Promise<void>
  cancel(cause: { kind: 'hook'; reason: string }): void
}

interface AgentHandle {
  agent: WorkerAgent
  dispose(): void | Promise<void>
}

interface AgentRegistryFace {
  create(options: {
    sessionId: string
    meta: { cwd: string; origin?: 'subagent' }
    agentOptions?: {
      provider?: string | undefined
      model?: string | undefined
      reasoningEffort?: string | undefined
    }
    setup?: (agentCtx: unknown, agent: WorkerAgent) => void | Promise<void>
  }): Promise<AgentHandle>
  resume(options: {
    resumeSessionId: string
    agentOptions?: {
      provider?: string | undefined
      model?: string | undefined
      reasoningEffort?: string | undefined
    }
    setup?: (agentCtx: unknown, agent: WorkerAgent | undefined) => void | Promise<void>
  }): Promise<AgentHandle>
}

/** service 传给 runner 的会话决策；null/不传表示沿用旧的“每次新建”。 */
export interface WorkerConversationRun {
  sessionId: string
  resume: boolean
  /** 服务层主动放弃复用时的原因；会写进运行记录。 */
  fallback?: string | undefined
}

interface ToolsFace {
  register(tool: unknown): () => void
  restrict(filter: { allow?: readonly string[] | undefined; deny?: readonly string[] | undefined }): () => void
}

interface SystemPromptFace {
  section(section: { name: string; order: number; text: string }): () => void
}

interface PromptContextFace {
  tools?: ToolsFace
  systemPrompt?: SystemPromptFace
}

interface WorkspaceEntityFace {
  path: string
  attachSession(sessionId: string): Promise<void> | void
}

interface WorkspaceRegistryFace {
  list(): readonly WorkspaceEntityFace[]
  resolveByPath?(path: string): Promise<WorkspaceEntityFace | undefined>
  create?(path: string, title?: string): Promise<WorkspaceEntityFace>
}

const REPORT_TOOL = 'lemon_work_worker_report'

/**
 * Worker.md 在系统提示词里的位置。
 *
 * 系统提示词按 order 升序拼接，内置段最高到 10200（部署人格后缀）。放 10300
 * 让 Worker.md 排在所有内置规则之后：编排、工具、交付物、输出格式这些规则
 * 先立住，Worker 自己的身份和流程作为尾部补充，不和它们抢注意力。它只挂在这个
 * Worker 的 agent 作用域里，不影响别的会话。
 */
const WORKER_PROMPT_ORDER = 10_300

/**
 * Worker 的任务消息。
 *
 * Worker 由机器调度、不是真人输入，所以 source 用独立 kind 而不是 'user'：
 * 会话列表刷新（lastPromptAt）、自动标题、goal 授权、continuation 这些只认
 * `kind === 'user'` 的消费者，就不会把一次 Worker 运行当成用户本人操作。
 * Chat 端按 kind 把这类消息渲染成注入卡片，模型侧仍是正常的 user 消息。
 */
export function workerTaskMessage(task: string): {
  id: string
  role: 'user'
  content: { type: 'text'; text: string }[]
  source: { kind: 'lemon-worker' }
} {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: task }],
    source: { kind: 'lemon-worker' },
  }
}

/**
 * Worker 会话在侧栏显示的名字。
 *
 * `session_workspace_name` 显式配置优先；没配置时退回 Worker 名。Worker 任务消息
 * 现在用 `lemon-worker` source，DSH 的自动标题只认 `kind === 'user'`，不会再给
 * 这种会话生成名字，所以必须由这里补一个，否则侧栏一直显示“未命名”。
 */
export function workerSessionTitle(worker: Pick<WorkerDefinition, 'name' | 'sessionWorkspaceName'>): string {
  const custom = worker.sessionWorkspaceName.trim()
  return custom !== '' ? custom : worker.name
}

/**
 * 把标题写进会话日志（`session/title` 事件），侧栏和标签页立刻显示，刷新后仍在。
 *
 * 走宿主 `sessionTitle` 服务的 rename，和 GUI 里手动重命名同一条路径；服务没挂载
 * 时静默跳过。显式配置的名字每次都对齐；没配置时只给还没有标题的会话补默认名，
 * 不覆盖用户后来手动改过的标题。
 */
export function applySessionTitle(
  ctx: Context,
  agent: WorkerAgent,
  worker: Pick<WorkerDefinition, 'name' | 'sessionWorkspaceName'>,
): void {
  try {
    const titles = ctx.get('sessionTitle') as {
      get?(session: unknown): { title?: string } | undefined
      rename(session: unknown, title: string): unknown
    } | undefined
    if (titles === undefined) return
    const custom = worker.sessionWorkspaceName.trim()
    const current = titles.get?.(agent.session)
    if (custom !== '') {
      if (current?.title !== custom) titles.rename(agent.session, custom)
      return
    }
    if (current === undefined) titles.rename(agent.session, worker.name)
  } catch {
    // 标题失败不影响运行；侧栏只是显示“未命名”。
  }
}

export async function runWorker(
  ctx: Context,
  worker: WorkerDefinition,
  runId: string,
  taskInput = '',
  memoryDir = DEFAULT_MEMORY_DIR,
  conversation: WorkerConversationRun | null = null,
  signal?: AbortSignal,
  onProgress?: (action: WorkerLatestAction) => void,
  wake?: Pick<WorkerService, 'wake'>,
  wakeNotice?: WorkerWakeNotice,
): Promise<WorkerRunOutcome> {
  const startedAt = Date.now()
  const preferredSessionId = conversation?.sessionId ?? `worker-${worker.name}-${runId}`
  let sessionId = preferredSessionId
  let conversationMode: 'new' | 'reuse' = conversation?.resume === true ? 'reuse' : 'new'
  let conversationFallback: string | undefined = conversation?.fallback
  let conversationFallbackKind: 'session-held' | undefined
  const space = ensureWorkerSpace(worker)
  syncWorkerSkills(worker, space)

  const reportPromise = { current: null as WorkerReport | null }
  const agents = ctx.get('agents') as AgentRegistryFace | undefined
  if (agents === undefined) throw new Error('agent 服务还没就绪')

  const task = renderWorkerTask(worker, taskInput, new Date(), wakeNotice)
  const systemPrompt = workerSystemPrompt(worker)
  const memoryPolicy = workerMemoryPolicy(worker)
  const restriction = workerToolRestriction(worker)

  const setup = async (rawContext: unknown, created?: WorkerAgent): Promise<void> => {
    const agentCtx = rawContext as PromptContextFace
    if (created !== undefined) markLemonWorker(created, worker.name, worker.memoryMode, worker.workspace)
    // 普通会话的 bash/read 等能力来自 agent preset 组合；不挂 preset 的 agent
    // 只能看到全局工具，Worker 会变成“没手没脚”。所以先绑定 preset，再叠加
    // Worker 自己的提示词、工具白名单与汇报工具。
    const presets = ctx.get('agentPresets') as {
      mount?: (context: unknown, id?: string) => Promise<unknown>
    } | undefined
    if (presets?.mount !== undefined) {
      await presets.mount(agentCtx, worker.agentPreset === '' ? undefined : worker.agentPreset)
    }
    agentCtx.systemPrompt?.section({
      name: 'lemon-worker:system-prompt',
      order: WORKER_PROMPT_ORDER,
      text: systemPrompt,
    })
    if (memoryPolicy !== null) {
      agentCtx.systemPrompt?.section({
        name: 'dsh-superlemon:memory-policy',
        order: 3200,
        text: memoryPolicy,
      })
    }
    if (restriction !== undefined) {
      agentCtx.tools?.restrict(restriction)
    }
    agentCtx.tools?.register(workerReportTool((report) => {
      reportPromise.current = report
    }))
    // 卡点上报是运行通道，不是普通记忆写工具：放在 restrict 之后注册，
    // 这样 memory: read/off 的 Worker 也能把卡点写进 W 组。
    try {
      const root = await findMemoryRoot(worker.workspace, memoryDir)
      if (root !== null) {
        agentCtx.tools?.register(workerBlockerTool({ workerName: worker.name, root }))
      }
    } catch {
      // 没有记忆库或探测失败时不阻断本次 Worker；只是没有上报工具。
    }
    // 只有 self-wake Worker 才需要安排自己的下一次唤醒。
    // 放在 restrict 之后、注册到 agent 自己的工具作用域，主会话和其他 Worker 看不到。
    if (worker.trigger.kind === 'self-wake' && wake !== undefined) {
      agentCtx.tools?.register(workerWakeTool(wake))
    }
  }

  let agent: WorkerAgent | null = null
  let handle: AgentHandle | null = null
  let seqStart: number | undefined
  let seqEnd: number | undefined
  let returned: WorkerRunOutcome | undefined
  try {
    const agentOptions = resolveAgentOptions(ctx, worker)
    if (agentOptions === undefined) {
      throw new Error('Worker 没有配置模型，宿主也没有默认模型：在 worker.yml 的 model 里写 provider / model。')
    }
    const model = { provider: agentOptions.provider, model: agentOptions.model }
    const createFresh = async (): Promise<AgentHandle> => agents.create({
      sessionId,
      meta: worker.sessionWorkspace === 'none' ? { cwd: space, origin: 'subagent' as const } : { cwd: space },
      agentOptions,
      setup,
    })

    if (conversationMode === 'reuse') {
      try {
        handle = await agents.resume({
          resumeSessionId: preferredSessionId,
          agentOptions,
          setup,
        })
      } catch (error) {
        conversationFallback = error instanceof Error ? error.message : String(error)
        conversationFallbackKind = isSessionHeld(error) ? 'session-held' : undefined
        conversationMode = 'new'
        sessionId = `${preferredSessionId}-fresh`
        handle = await createFresh()
      }
    } else {
      handle = await createFresh()
    }
    agent = handle.agent
    markLemonWorker(agent, worker.name, worker.memoryMode, worker.workspace)
    applySessionTitle(ctx, agent, worker)

    applyPermission(ctx, agent, worker)
    applyApproval(agent.session)

    // 先把空会话的 header 物化并挂到工作区，再开始第一轮。
    // 否则工作区注册表读不到 session header，UI 会先显示“未命名”，
    // 直到 finally 里的 flush + attach 才把会话挪到目标工作区。
    if (worker.sessionWorkspace === 'auto') {
      await flushSession(ctx, agent)
      await attachSession(ctx, worker, agent, sessionId, space)
    }

    const startSeq = agent.session.seq
    seqStart = startSeq
    await agent.whenIdle()
    await agent.followup(workerTaskMessage(task))

    const idle = await waitForIdle(ctx, agent, startSeq, worker.timeoutMinutes * 60_000, signal, onProgress)
    const summary = summarizeSession(agent.session, startSeq)
    const endSeq = agent.session.seq
    seqEnd = endSeq

    const report = reportPromise.current
    const text = (report?.summary ?? summary.text).trim()
    // abort(reason) 用字符串区分手动停止与工作区停用，写进运行记录给用户交代。
    const cancelNote = idle === 'canceled' && typeof signal?.reason === 'string' && signal.reason !== ''
      ? signal.reason
      : '用户手动停止'
    // 'completed' 是正常结束的哨兵值，写进 note 只会和 outcome 重复。
    const reason = summary.reason === 'completed' ? undefined : summary.reason
    let outcome: WorkerOutcome
    if (idle === 'canceled') outcome = 'canceled'
    else if (idle === 'timeout') outcome = 'timeout'
    else if (report?.status === 'no_work') outcome = 'no_work'
    else if (report?.status === 'failure') outcome = 'failure'
    else if (report?.status === 'question') outcome = 'question'
    else if (summary.reason === 'error' || summary.reason === 'max-tokens' || summary.reason === 'crashed') outcome = 'failure'
    else if (summary.reason === 'aborted') outcome = 'timeout'
    else outcome = 'success'

    const result: WorkerRunOutcome = {
      outcome,
      text: text === '' ? (idle === 'canceled' ? (cancelNote === '用户手动停止' ? '（运行被手动停止）' : `（${cancelNote}）`) : '（worker 没有返回文本）') : text,
      reply: summary.text.trim(),
      reported: report !== null,
      note: report?.detail ?? (idle === 'canceled' ? cancelNote : reason ?? ''),
      sessionId,
      conversationId: sessionId,
      conversationMode,
      ...(conversationFallback === undefined ? {} : { conversationFallback }),
      ...(conversationFallbackKind === undefined ? {} : { conversationFallbackKind }),
      durationMs: Date.now() - startedAt,
      usage: summary.usage,
      model,
      deliverables: report?.deliverables ?? [],
      seqStart: startSeq,
      seqEnd: endSeq,
    }
    returned = result
    return result
  } catch (error) {
    const result: WorkerRunOutcome = {
      outcome: 'error',
      text: '',
      reply: '',
      reported: false,
      note: error instanceof Error ? error.message : String(error),
      sessionId,
      conversationId: sessionId,
      conversationMode,
      ...(conversationFallback === undefined ? {} : { conversationFallback }),
      ...(conversationFallbackKind === undefined ? {} : { conversationFallbackKind }),
      durationMs: Date.now() - startedAt,
      usage: null,
      model: null,
      deliverables: [],
      ...(seqStart === undefined ? {} : { seqStart }),
      ...(seqStart === undefined ? {} : { seqEnd: seqEnd ?? agent?.session.seq ?? seqStart }),
    }
    returned = result
    return result
  } finally {
    if (agent !== null) {
      await flushSession(ctx, agent)
      await attachSession(ctx, worker, agent, sessionId, space)
    }
    // dispose 会广播 session/disposed，客户端收到后会把侧栏里的行删掉；所以
    // 先在释放前记下补行需要的信息，释放之后补发 api-session/added 把行插回来。
    // 为什么必须这么做、payload 有什么弊端，见 session-row.ts 顶部的长注释。
    const sessionRow = agent !== null && worker.sessionWorkspace === 'auto'
      ? workerSessionRow({
          sessionId,
          cwd: space,
          title: workerSessionTitle(worker),
          seq: agent.session.seq,
        })
      : null
    try {
      await handle?.dispose()
    } catch {
      // dispose 失败不影响结果。
    }
    // 取消/超时的收尾事件（中断前的部分回复、turn/end）是在 dispose 等 agent
    // 停下时才写入会话的。执行过程要覆盖整个运行区间，必须以最终 seq 收尾，
    // 否则会漏掉最后一段回复。
    if (returned !== undefined && returned.seqStart !== undefined && agent !== null) {
      try {
        const finalSeq = agent.session.seq
        if (Number.isFinite(finalSeq) && finalSeq >= returned.seqStart) {
          returned.seqEnd = finalSeq
        }
      } catch {
        // 读不到最终序号时保留之前的 seqEnd。
      }
    }
    if (sessionRow !== null) {
      try {
        // DSH 的 cordis `Events` 类型面没有把这个事件收进来（它声明在
        // dsh-api-session-controller 的类型里，而本插件只依赖 cordis），所以这里用
        // 局部类型描述这次 emit；payload 形状见 session-row.ts，别再自己加字段。
        const emitter = ctx as unknown as { emit(event: string, payload: unknown): void }
        emitter.emit('api-session/added', sessionRow)
      } catch {
        // 补行失败只是行照旧消失，不影响本次运行的结论。
      }
    }
  }
}

/**
 * 等这一轮结束。返回 null 表示正常结束，'timeout' 表示超时，'canceled' 表示被用户停止。
 * 三种收尾都会调用 agent.cancel，保证会话不会继续跑。
 */
function waitForIdle(
  ctx: Context,
  agent: WorkerAgent,
  fromSeq: number,
  timeoutMs: number,
  signal?: AbortSignal,
  onProgress?: (action: WorkerLatestAction) => void,
): Promise<'timeout' | 'canceled' | null> {
  void ctx
  return new Promise((resolve) => {
    let settled = false
    let timer: NodeJS.Timeout | null = null
    const live = onProgress === undefined ? null : createTraceState(fromSeq, false)
    let lastActionKey = ''

    function stop(reason: string): void {
      try {
        agent.cancel({ kind: 'hook', reason })
      } catch {
        // 取消失败也让等待立即结束。
      }
    }

    function cleanup(): void {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      signal?.removeEventListener('abort', onAbort)
    }

    function onAbort(): void {
      if (settled) return
      settled = true
      cleanup()
      stop('worker stopped by user')
      resolve('canceled')
    }

    function finish(): void {
      if (settled) return
      settled = true
      cleanup()
      resolve(null)
    }

    timer = setTimeout(() => {
      if (settled) return
      settled = true
      cleanup()
      stop('worker timeout')
      resolve('timeout')
    }, timeoutMs)

    if (signal?.aborted === true) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    const check = (): void => {
      if (settled) return
      if (live !== null && onProgress !== undefined) {
        advanceTrace(live, agent.session)
        const key = actionKeyOf(live.latest)
        if (live.latest !== null && key !== lastActionKey) {
          lastActionKey = key
          onProgress(live.latest)
        }
      }
      // 只等 turn/end：turn 结束即认为这一轮交付完成。
      // 不再用 agent.whenIdle()/subagents.waitForTreeWork 组合判断——实测
      // 在 origin='subagent' 的独立 Worker 上会在 turn 结束后继续挂住，
      // 直到超时才释放。子代理的收尾由宿主在 turn/end 前完成；真需要等
      // 子代理时，后续再加显式配置。
      if (hasTurnEnded(agent.session, fromSeq)) {
        finish()
        return
      }
      setTimeout(check, 100)
    }

    setTimeout(check, 120)
  })
}

function hasTurnEnded(session: WorkerSession, fromSeq: number): boolean {
  for (let seq = fromSeq; seq <= session.seq; seq += 1) {
    if (session.eventAt(seq)?.type === 'turn/end') return true
  }
  return false
}

/**
 * 把 Worker 的 permission 施加到会话上。它只约束走 ctx.fs 的文件工具和 shell（autonomous
 * 空间的 writable root 就是这个空间）；插件自定义工具在宿主进程里跑，不受这条边界影响。
 */
function applyPermission(ctx: Context, agent: WorkerAgent, worker: WorkerDefinition): void {
  try {
    const presets = ctx.get('permissionPresets') as {
      set(session: unknown, permission: string): void
    } | undefined
    presets?.set(agent.session, worker.permission)
  } catch {
    // 宿主没有权限预设服务时保持默认权限。
  }
}

function applyApproval(session: WorkerSession): void {
  // 无人值守：审批一律拒绝，避免工具等待一个不会出现的回答者。
  try {
    session.append?.('approval/policy', { policy: 'never' })
  } catch {
    // 宿主没有审批服务时忽略。
  }
}

function resolveAgentOptions(
  ctx: Context,
  worker: WorkerDefinition,
): { provider: string; model: string; reasoningEffort?: string } | undefined {
  const explicitProvider = worker.model.provider
  const explicitModel = worker.model.model
  if (explicitProvider !== undefined && explicitModel !== undefined) {
    return { provider: explicitProvider, model: explicitModel }
  }
  try {
    const defaults = ctx.get('agentDefaultModel') as {
      currentSelection?: () => {
        provider?: string | undefined
        model?: string | undefined
        reasoningEffort?: string | undefined
      }
    } | undefined
    const current = defaults?.currentSelection?.()
    const provider = explicitProvider ?? current?.provider
    const model = explicitModel ?? current?.model
    if (provider !== undefined && model !== undefined) {
      return {
        provider,
        model,
        ...(current?.reasoningEffort !== undefined ? { reasoningEffort: current.reasoningEffort } : {}),
      }
    }
  } catch {
    // 没有默认模型服务时走下面的报错。
  }
  return undefined
}

/**
 * 会话归属：
 * - `session_workspace: auto`：挂到 cwd 对应的会话工作区；没有就按名字建一个。
 *   工作区注册表会校验会话 header 的 cwd 必须等于工作区路径，所以只能按 cwd 找/建。
 * - `session_workspace: none`：不挂工作区、origin 标记为 subagent，会话真隐藏；
 *   运行结束后会话 id 记在 Worker 目录的 runs.jsonl 里。
 *
 * 必须在 flush 之后做：工作区注册表要能读到已落盘的会话头；attachSession 是异步写。
 */
async function attachSession(
  ctx: Context,
  worker: WorkerDefinition,
  agent: WorkerAgent,
  sessionId: string,
  space: string,
): Promise<void> {
  if (worker.sessionWorkspace === 'none') return
  const id = agent.session.header?.id ?? sessionId
  try {
    const registry = ctx.get('workspaceRegistry') as WorkspaceRegistryFace | undefined
    if (registry === undefined) return
    let canonical: string
    try {
      canonical = realpathSync(space)
    } catch {
      return
    }
    // resolveByPath 是异步的（会读持久化记录），不能当同步方法用，否则拿到的是 Promise。
    const existing = (await registry.resolveByPath?.(canonical))
      ?? registry.list().find((item) => item.path === canonical)
    const title = worker.sessionWorkspaceName !== ''
      ? worker.sessionWorkspaceName
      : worker.space === 'autonomous' ? worker.name : basename(canonical)
    const entity = existing ?? await registry.create?.(canonical, title)
    await entity?.attachSession(id)
  } catch {
    // 会话归属失败不影响运行。
  }
}

async function flushSession(ctx: Context, agent: WorkerAgent): Promise<void> {
  try {
    const sessions = ctx.get('sessions') as { flush(session: unknown): Promise<unknown> } | undefined
    await sessions?.flush(agent.session)
  } catch {
    // 会话日志没来得及落盘不影响本次运行结论，也绝不把 rejection 漏到宿主。
  }
}

function summarizeSession(
  session: WorkerSession,
  fromSeq: number,
): { text: string; reason: string | null; usage: WorkerUsage | null } {
  const parts: string[] = []
  let reason: string | null = null
  let inputTokens = 0
  let outputTokens = 0
  let totalTokens = 0
  let hasUsage = false
  const toSeq = session.seq
  for (let seq = fromSeq; seq <= toSeq; seq += 1) {
    const event = session.eventAt(seq)
    if (event === undefined) continue
    if (event.type === 'turn/start') {
      parts.length = 0
      reason = null
      continue
    }
    if (event.type === 'assistant/message') {
      const text = (event.data?.message?.content ?? [])
        .filter((block) => block.type === 'text')
        .map((block) => block.text ?? '')
        .join('')
        .trim()
      if (text !== '') parts.push(text)
      const step = event.data?.usage
      if (step !== undefined) {
        hasUsage = true
        inputTokens += step.inputTokens ?? 0
        outputTokens += step.outputTokens ?? 0
        totalTokens += step.totalTokens ?? 0
      }
      continue
    }
    if (event.type === 'turn/end') reason = event.data?.reason?.kind ?? reason
  }
  return {
    text: parts.join('\n\n'),
    reason,
    usage: hasUsage ? { inputTokens, outputTokens, totalTokens } : null,
  }
}

/** 给每次运行提供报告工具：按 Worker 自己的约定选择是否用结构化方式说明结果。 */
export function workerReportTool(onReport: (report: WorkerReport) => void): unknown {
  return {
    name: REPORT_TOOL,
    description:
      '按 Worker.md 的约定，结构化汇报本次 Worker 任务的结果。这不是每次运行的硬性要求；没有约定或不需要时直接以最终回复结束，宿主会照常记录结果并标为未报告。约定使用时，在结束前调用一次；status: done=完成；no_work=没有需要处理的内容；failure=失败（写明原因）；question=需要人确认（写明问题）。',
    parameters: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['done', 'no_work', 'failure', 'question'] },
        summary: { type: 'string', description: '一两句话的结果摘要，会显示在任务记录里' },
        detail: { type: 'string', description: '可选：补充说明、失败原因或待确认的问题' },
        deliverables: {
          type: 'array',
          description: '可选：仅在有文件需要交接或让下游用 lemon_work_worker_deliverables 发现时填写；没有交付物就不传。填本次产出或修改的文件，路径必须是绝对路径',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: '文件的绝对路径' },
              description: { type: 'string', description: '可选：这个文件是什么、有什么用' },
            },
            required: ['path'],
            additionalProperties: false,
          },
        },
      },
      required: ['status', 'summary'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value) }],
    },
    execute: async (args: unknown, exec: { concludeTurn?(): void }) => {
      const input = (args ?? {}) as Record<string, unknown>
      const status = input.status
      if (status !== 'done' && status !== 'no_work' && status !== 'failure' && status !== 'question') {
        throw new Error('status 必须是 done / no_work / failure / question')
      }
      const summary = typeof input.summary === 'string' ? input.summary.trim() : ''
      if (summary === '') throw new Error('summary 不能为空')
      const detail = typeof input.detail === 'string' && input.detail.trim() !== '' ? input.detail.trim() : undefined
      const deliverables = parseDeliverables(input.deliverables)
      onReport({
        status,
        summary,
        ...(detail === undefined ? {} : { detail }),
        ...(deliverables === undefined ? {} : { deliverables }),
      })
      exec.concludeTurn?.()
      return '已记录本次 Worker 汇报。'
    },
    isConcurrencySafe: () => false,
  }
}

function parseDeliverables(raw: unknown): WorkerDeliverable[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw)) throw new Error('deliverables 必须是数组')
  if (raw.length > 20) throw new Error('deliverables 一次最多登记 20 个文件')
  const result: WorkerDeliverable[] = []
  for (let index = 0; index < raw.length; index += 1) {
    const item = raw[index]
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new Error(`deliverables[${index}] 必须是对象`)
    }
    const record = item as Record<string, unknown>
    const path = typeof record.path === 'string' ? record.path.trim() : ''
    if (path === '') throw new Error(`deliverables[${index}].path 不能为空`)
    if (!isAbsolute(path)) throw new Error(`deliverables[${index}].path 必须是绝对路径：${path}`)
    const description = typeof record.description === 'string' ? record.description.trim() : ''
    result.push({ path, ...(description === '' ? {} : { description }) })
  }
  return result
}
