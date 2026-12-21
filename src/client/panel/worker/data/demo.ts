/**
 * Worker 面板的本地示例数据（UI 预览阶段）。
 *
 * 这里刻意不碰宿主：用一份内存 store 模拟 WorkerService.list()/status()/runs()
 * 的形状。逻辑接入后，只需要把 useWorkerPreview 换成真实 client 的加载逻辑，
 * 卡片、详情、编辑器都不用改。
 */

import { useSyncExternalStore } from 'react'

import type {
  WorkerOutcome,
  WorkerRunRecord,
  WorkerUsage,
} from '../../../../shared/worker.ts'
import { avatarSrcOf } from '../model/avatars.ts'
import { workerKeyOf } from '../model/format.ts'
import type { WorkerConfigDraft, WorkerView } from '../model/types.ts'

const WORKSPACE = '/Users/sunxiaojie/Desktop/Personal/dsh-plugin'
const MODEL = { provider: 'deepseek', model: 'deepseek-v4.1-flash' }
const NOW = Date.now()

/** 预览用的头像分配；头像文件在 assets/worker-imgs/。 */
const PREVIEW_AVATARS: Record<string, string> = {
  digest: 'lemon',
  inbox: 'apple',
  research: 'rose',
  'ops-watch': 'trader',
  review: 'mango',
  cleanup: '',
}

export interface WorkerPreviewState {
  loading: boolean
  workers: readonly WorkerView[]
}

let snapshot: WorkerPreviewState = { loading: true, workers: [] }
const listeners = new Set<() => void>()

function publish(next: WorkerPreviewState): void {
  snapshot = next
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function snapshotOf(): WorkerPreviewState {
  return snapshot
}

/** 订阅示例数据；逻辑接入后换成真实数据 hook。 */
export function useWorkerPreview(): WorkerPreviewState {
  return useSyncExternalStore(subscribe, snapshotOf)
}

window.setTimeout(() => {
  if (snapshot.loading) publish({ loading: false, workers: createSeed() })
}, 480)

/** 手动启动：先把卡片切到运行中，9 秒后补一条成功记录。 */
export function startPreviewWorker(worker: WorkerView): void {
  if (worker.running || !worker.enabled || worker.problems.length > 0) return
  const startedAt = new Date().toISOString()
  const started = Date.now()
  update(worker, (item) => ({ ...item, running: true, startedAt }))
  window.setTimeout(() => {
    const durationMs = Date.now() - started
    const record = buildRun(worker.name, {
      ago: 0,
      outcome: 'success',
      text: '预览：这次手动运行已完成，结果会写进 runs.jsonl。',
      trigger: 'manual',
      durationMs,
      tokens: 1_680,
      runId: `demo-manual-${started}`,
    })
    update(worker, (item) => ({
      ...item,
      running: false,
      startedAt: null,
      latestAction: null,
      lastRunAt: record.ts,
      lastOutcome: 'success',
      lastNote: null,
      lastDurationMs: durationMs,
      runs: [record, ...item.runs].slice(0, 7),
    }))
  }, 9_000)
}

/** 删除：示例数据里直接从列表移除。 */
export function removePreviewWorker(worker: WorkerView): void {
  publish({ ...snapshot, workers: snapshot.workers.filter((item) => workerKeyOf(item) !== workerKeyOf(worker)) })
}

/** 保存配置：预览阶段只合并进本地状态。 */
export function savePreviewConfig(worker: WorkerView, draft: WorkerConfigDraft): void {
  update(worker, (item) => {
    const runnable = draft.enabled && item.problems.length === 0
    return {
      ...item,
      description: draft.description,
      enabled: draft.enabled,
      timeoutMinutes: draft.timeoutMinutes,
      maxRunsPerDay: draft.maxRunsPerDay,
      space: draft.space,
      memory: draft.memory,
      permission: draft.permission,
      model: draft.model,
      agentPreset: draft.agentPreset,
      avatar: draft.avatar,
      runnable,
      nextRunAt: draft.enabled && item.schedule !== '' && runnable
        ? item.nextRunAt ?? new Date(Date.now() + 60 * 60_000).toISOString()
        : null,
    }
  })
}

/** 刷新：模拟一次远端往返。 */
export function refreshPreviewWorkers(): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(() => {
      publish({ loading: false, workers: snapshot.workers.map((item) => ({ ...item })) })
      resolve()
    }, 420)
  })
}

function update(worker: WorkerView, change: (item: WorkerView) => WorkerView): void {
  const key = workerKeyOf(worker)
  publish({
    ...snapshot,
    workers: snapshot.workers.map((item) => (workerKeyOf(item) === key ? change(item) : item)),
  })
}

interface RunSeed {
  ago: number
  outcome: WorkerOutcome
  text: string
  reply?: string
  note?: string
  trigger?: 'cron' | 'manual'
  durationMs?: number | null
  tokens?: number
  runId?: string
}

let serial = 0

function buildRun(name: string, seed: RunSeed): WorkerRunRecord {
  serial += 1
  const usage = usageOf(seed.tokens ?? 2_400 + serial * 180)
  const durationMs = seed.outcome === 'interrupted'
    ? null
    : seed.durationMs === undefined
      ? 26_000 + serial * 1_700
      : seed.durationMs
  return {
    v: 1,
    runId: seed.runId ?? `${name}-demo-${serial}`,
    ts: new Date(NOW - seed.ago * 60_000).toISOString(),
    trigger: seed.trigger ?? 'cron',
    outcome: seed.outcome,
    durationMs,
    sessionId: `worker-${name}-demo-${serial}`,
    text: seed.text,
    reply: seed.reply ?? '',
    note: seed.note ?? '',
    usage,
    model: MODEL,
    truncated: false,
  }
}

function usageOf(totalTokens: number): WorkerUsage {
  const outputTokens = Math.round(totalTokens * 0.28)
  return { inputTokens: totalTokens - outputTokens, outputTokens, totalTokens }
}

function runsOf(name: string, seeds: readonly RunSeed[]): WorkerRunRecord[] {
  return seeds.map((seed) => buildRun(name, seed))
}

function createSeed(): WorkerView[] {
  const digestRuns = runsOf('digest', [
    { ago: 13 * 60, outcome: 'success', text: '整理了昨天的事件流和记录：3 条待办、2 条新知识，摘要已写入今日记录。', durationMs: 84_200, tokens: 28_400 },
    { ago: 37 * 60, outcome: 'success', text: '日报已生成：昨天有 5 条事件流关闭，新增 1 条经验。', durationMs: 79_500, tokens: 21_800 },
    { ago: 61 * 60, outcome: 'question', text: '今天没有新的记录，知识库也没有变化；需要我改成隔天整理吗？', note: '等你确认是否调整调度。', durationMs: 41_000, tokens: 12_600 },
    { ago: 85 * 60, outcome: 'failure', text: '整理到一半时模型请求超时。', note: '重试一次仍然失败，已跳过本次运行。', durationMs: 60_000, tokens: 3_900 },
    { ago: 109 * 60, outcome: 'no_work', text: '过去一天没有新的记录，跳过本次整理。', durationMs: 18_000, tokens: 5_200 },
    { ago: 133 * 60, outcome: 'success', text: '日报已生成：2 条待办、1 条经验、1 条知识。', durationMs: 72_300, tokens: 19_100 },
  ])
  const inboxRuns = runsOf('inbox', [
    { ago: 12, outcome: 'success', text: '处理了 6 封新邮件：2 封需要回复，已整理成待办。', durationMs: 32_000, tokens: 9_800 },
    { ago: 45, outcome: 'success', text: '没有需要回复的邮件，归档了 3 封通知。', durationMs: 21_000, tokens: 4_600 },
    { ago: 80, outcome: 'no_work', text: '收件箱没有新邮件。', durationMs: 12_000, tokens: 1_400 },
    { ago: 170, outcome: 'failure', text: '读取收件箱失败。', note: 'IMAP 连接超时；下次运行会自动重试。', durationMs: 45_000, tokens: 2_100 },
  ])
  const researchRuns = runsOf('research', [
    { ago: 5 * 60, outcome: 'question', text: '发现一条值得深挖的线索：OpenAI 的 AgentKit 是否值得跟进？', note: '等你确认后再继续调研。', durationMs: 66_000, tokens: 17_200 },
    { ago: 7 * 24 * 60, outcome: 'success', text: '本周竞品动态已整理成 5 条线索，摘要见本周记录。', durationMs: 154_000, tokens: 41_000 },
    { ago: 14 * 24 * 60, outcome: 'success', text: '整理了 3 家竞品的更新，没有需要追问的事项。', durationMs: 138_000, tokens: 36_500 },
  ])
  const opsRuns = runsOf('ops-watch', [
    { ago: 90, outcome: 'error', text: '运行没有开始。', note: 'cron 表达式无法解析，调度被跳过。', durationMs: null, tokens: 0 },
    { ago: 210, outcome: 'error', text: '运行没有开始。', note: '模型名无法解析：openrouter/undefined。', durationMs: null, tokens: 0 },
    { ago: 26 * 60, outcome: 'success', text: '服务器日志没有发现明显异常。', durationMs: 58_000, tokens: 11_400 },
  ])
  const reviewRuns = runsOf('review', [
    { ago: 2 * 24 * 60, outcome: 'success', text: '审阅了 3 个改动文件，没有发现高置信度问题。', durationMs: 96_000, tokens: 24_600 },
    { ago: 3 * 24 * 60, outcome: 'success', text: '审阅了 1 个改动文件，留下 2 条建议。', durationMs: 88_000, tokens: 19_900 },
  ])

  const noConversation = {
    reuse: false,
    maxAgeHours: null,
    maxRuns: null,
    onFailure: 'reuse' as const,
    sessionId: null,
    startedAt: null,
    runs: 0,
    expired: false,
    nextAction: 'new' as const,
    resetOnNextRun: false,
  }

  const workers: Omit<WorkerView, 'avatar' | 'avatarFile' | 'avatarSrc'>[] = [
    {
      workspace: WORKSPACE,
      name: 'digest',
      description: '把昨天的事件流、记录和知识库变化整理成一份日报。',
      schedule: '0 9 * * *',
      trigger: 'cron',
      workerDone: null,
      fileChange: null,
      selfWake: null,
      jobDone: null,
      conversation: noConversation,
      enabled: true,
      runnable: true,
      problems: [],
      space: 'autonomous',
      sessionWorkspace: 'auto',
      sessionWorkspaceName: '',
      permission: 'workspace-write',
      memory: 'readwrite',
      nextRunAt: nextDaily(9, 0),
      lastRunAt: digestRuns[0]?.ts ?? null,
      lastOutcome: 'success',
      lastNote: null,
      lastDurationMs: 84_200,
      running: true,
      startedAt: new Date(NOW - 96_000).toISOString(),
      latestAction: {
        seq: 42,
        at: new Date(NOW - 3_000).toISOString(),
        phase: 'tool',
        tool: 'bash',
        text: '{"command":"ls -la inbox"}',
      },
      timeoutMinutes: 30,
      maxRunsPerDay: 3,
      agentPreset: '',
      model: MODEL,
      runs: digestRuns,
    },
    {
      workspace: WORKSPACE,
      name: 'inbox',
      description: '每半小时看一眼收件箱，把需要回复的邮件整理成待办。',
      schedule: '*/30 * * * *',
      trigger: 'cron',
      workerDone: null,
      fileChange: null,
      selfWake: null,
      jobDone: null,
      conversation: noConversation,
      enabled: true,
      runnable: true,
      problems: [],
      space: 'autonomous',
      sessionWorkspace: 'none',
      sessionWorkspaceName: '',
      permission: 'workspace-write',
      memory: 'read',
      nextRunAt: nextHalfHour(),
      lastRunAt: inboxRuns[0]?.ts ?? null,
      lastOutcome: 'success',
      lastNote: null,
      lastDurationMs: 32_000,
      running: false,
      startedAt: null,
      latestAction: null,
      timeoutMinutes: 15,
      maxRunsPerDay: 24,
      agentPreset: '',
      model: MODEL,
      runs: inboxRuns,
    },
    {
      workspace: WORKSPACE,
      name: 'research',
      description: '每周五跟踪竞品和行业动态，发现值得深挖的线索时向你提问。',
      schedule: '0 18 * * 5',
      trigger: 'cron',
      workerDone: null,
      fileChange: null,
      selfWake: null,
      jobDone: null,
      conversation: noConversation,
      enabled: true,
      runnable: true,
      problems: [],
      space: 'project',
      sessionWorkspace: 'auto',
      sessionWorkspaceName: '',
      permission: 'read-only',
      memory: 'read',
      nextRunAt: nextWeekday(5, 18, 0),
      lastRunAt: researchRuns[0]?.ts ?? null,
      lastOutcome: 'question',
      lastNote: '发现一条需要你确认的线索：OpenAI AgentKit 是否值得深挖？',
      lastDurationMs: 66_000,
      running: false,
      startedAt: null,
      latestAction: null,
      timeoutMinutes: 60,
      maxRunsPerDay: 2,
      agentPreset: 'researcher',
      model: MODEL,
      runs: researchRuns,
    },
    {
      workspace: WORKSPACE,
      name: 'ops-watch',
      description: '每两小时检查一次服务器日志，异常时给出排查建议。',
      schedule: '0 */2 * * *',
      trigger: 'cron',
      workerDone: null,
      fileChange: null,
      selfWake: null,
      jobDone: null,
      conversation: noConversation,
      enabled: true,
      runnable: false,
      problems: ['cron 表达式无法解析：「0 */2 * * *」', '模型名无法解析：openrouter/undefined'],
      space: 'autonomous',
      sessionWorkspace: 'none',
      sessionWorkspaceName: '',
      permission: 'read-only',
      memory: 'off',
      nextRunAt: null,
      lastRunAt: opsRuns[0]?.ts ?? null,
      lastOutcome: 'error',
      lastNote: 'cron 表达式无法解析，调度被跳过。',
      lastDurationMs: null,
      running: false,
      startedAt: null,
      latestAction: null,
      timeoutMinutes: 20,
      maxRunsPerDay: 12,
      agentPreset: '',
      model: { provider: 'openrouter', model: 'undefined' },
      runs: opsRuns,
    },
    {
      workspace: WORKSPACE,
      name: 'review',
      description: '每天凌晨跑一次代码审查备份，只读不改文件。',
      schedule: '',
      trigger: 'cron',
      workerDone: null,
      fileChange: null,
      selfWake: null,
      jobDone: null,
      conversation: noConversation,
      enabled: false,
      runnable: false,
      problems: [],
      space: 'project',
      sessionWorkspace: 'none',
      sessionWorkspaceName: '',
      permission: 'read-only',
      memory: 'off',
      nextRunAt: null,
      lastRunAt: reviewRuns[0]?.ts ?? null,
      lastOutcome: 'success',
      lastNote: null,
      lastDurationMs: 96_000,
      running: false,
      startedAt: null,
      latestAction: null,
      timeoutMinutes: 30,
      maxRunsPerDay: 1,
      agentPreset: '',
      model: null,
      runs: reviewRuns,
    },
    {
      workspace: WORKSPACE,
      name: 'cleanup',
      description: '每周日凌晨清理 workspace 里的临时文件。',
      schedule: '0 3 * * 0',
      trigger: 'cron',
      workerDone: null,
      fileChange: null,
      selfWake: null,
      jobDone: null,
      conversation: noConversation,
      enabled: true,
      runnable: true,
      problems: [],
      space: 'autonomous',
      sessionWorkspace: 'none',
      sessionWorkspaceName: '',
      permission: 'workspace-write',
      memory: 'off',
      nextRunAt: nextWeekday(0, 3, 0),
      lastRunAt: null,
      lastOutcome: null,
      lastNote: null,
      lastDurationMs: null,
      running: false,
      startedAt: null,
      latestAction: null,
      timeoutMinutes: 10,
      maxRunsPerDay: 1,
      agentPreset: '',
      model: null,
      runs: [],
    },
  ]

  return workers.map((worker) => {
    const avatar = PREVIEW_AVATARS[worker.name] ?? ''
    return { ...worker, avatar, avatarFile: null, avatarSrc: avatarSrcOf(avatar) }
  })
}

function nextDaily(hour: number, minute: number): string {
  const date = new Date(NOW)
  date.setHours(hour, minute, 0, 0)
  if (date.getTime() <= NOW) date.setDate(date.getDate() + 1)
  return date.toISOString()
}

function nextWeekday(weekday: number, hour: number, minute: number): string {
  const date = new Date(NOW)
  const delta = (weekday - date.getDay() + 7) % 7
  date.setDate(date.getDate() + delta)
  date.setHours(hour, minute, 0, 0)
  if (date.getTime() <= NOW) date.setDate(date.getDate() + 7)
  return date.toISOString()
}

function nextHalfHour(): string {
  const date = new Date(NOW)
  date.setSeconds(0, 0)
  date.setMinutes(date.getMinutes() < 30 ? 30 : 60, 0, 0)
  return date.toISOString()
}
