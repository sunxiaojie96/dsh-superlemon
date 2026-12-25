/** Worker 面板的格式化与派生状态；不依赖 React，方便以后接真实数据复用。 */

import type {
  WorkerAgentPresetOption,
  WorkerDeliverable,
  WorkerOutcome,
  WorkerRow,
  WorkerRunRecord,
  WorkerUsage,
} from '../../../../shared/worker.ts'
import type { RunTrigger } from '../../../../shared/trigger.ts'
import type { WorkerFilter, WorkerModelRef } from './types.ts'
import { upstreamTriggerText, upstreamWaitingText } from '../../trigger/labels.ts'

export type Translate = (key: string) => string

/** 运行记录里的一个交付物，附带它来自哪次运行。 */
export interface WorkerDeliverableView extends WorkerDeliverable {
  runId: string
  ts: string
  outcome: WorkerOutcome
}

/** 按路径去重，取最近运行里的交付物；runs 需按最新在前。 */
export function recentDeliverables(
  runs: readonly WorkerRunRecord[],
  limit = 6,
): WorkerDeliverableView[] {
  const seen = new Set<string>()
  const result: WorkerDeliverableView[] = []
  for (const run of runs) {
    for (const item of run.deliverables ?? []) {
      if (typeof item.path !== 'string' || item.path.trim() === '') continue
      if (seen.has(item.path)) continue
      seen.add(item.path)
      result.push({
        path: item.path,
        description: typeof item.description === 'string' && item.description.trim() !== ''
          ? item.description
          : undefined,
        runId: run.runId,
        ts: run.ts,
        outcome: run.outcome,
      })
      if (result.length >= limit) return result
    }
  }
  return result
}

/** 一次运行及其交付物；同一次运行内按路径去重。 */
export interface WorkerDeliverableRunGroup {
  record: WorkerRunRecord
  deliverables: WorkerDeliverableView[]
}

/** 一个会话下的交付物分组；复用的会话里可能包含多次运行。 */
export interface WorkerDeliverableSessionGroup {
  sessionId: string
  runs: WorkerDeliverableRunGroup[]
  total: number
}

/**
 * 按会话聚合交付物，组内保留每次运行自己的交付物。
 *
 * runs 需按最新在前；组和组内运行的顺序都沿用输入顺序。只在同一次运行内去重，
 * 不同运行里出现的同一个文件路径会分别保留，方便看清它是在哪次运行产出的。
 */
export function deliverablesBySession(
  runs: readonly WorkerRunRecord[],
): WorkerDeliverableSessionGroup[] {
  const sessions = new Map<string, WorkerDeliverableSessionGroup>()
  for (const run of runs) {
    const seen = new Set<string>()
    const deliverables: WorkerDeliverableView[] = []
    for (const item of run.deliverables ?? []) {
      if (typeof item.path !== 'string' || item.path.trim() === '') continue
      if (seen.has(item.path)) continue
      seen.add(item.path)
      deliverables.push({
        path: item.path,
        description: typeof item.description === 'string' && item.description.trim() !== ''
          ? item.description
          : undefined,
        runId: run.runId,
        ts: run.ts,
        outcome: run.outcome,
      })
    }
    if (deliverables.length === 0) continue
    const sessionId = run.sessionId.trim() !== '' ? run.sessionId : `run:${run.runId}`
    const existing = sessions.get(sessionId)
    if (existing !== undefined) {
      existing.runs.push({ record: run, deliverables })
      existing.total += deliverables.length
    } else {
      sessions.set(sessionId, {
        sessionId,
        runs: [{ record: run, deliverables }],
        total: deliverables.length,
      })
    }
  }
  return [...sessions.values()]
}

export const WORKER_FILTERS: readonly WorkerFilter[] = [
  'all',
  'running',
  'enabled',
  'disabled',
  'problems',
]

export const WORKER_FILTER_LABELS: Record<WorkerFilter, string> = {
  all: 'wk.filterAll',
  running: 'wk.filterRunning',
  enabled: 'wk.filterEnabled',
  disabled: 'wk.filterDisabled',
  problems: 'wk.filterProblems',
}

const OUTCOME_KEYS: Record<WorkerOutcome, string> = {
  success: 'wk.outcomeSuccess',
  no_work: 'wk.outcomeNoWork',
  question: 'wk.outcomeQuestion',
  failure: 'wk.outcomeFailure',
  timeout: 'wk.outcomeTimeout',
  error: 'wk.outcomeError',
  interrupted: 'wk.outcomeInterrupted',
  canceled: 'wk.outcomeCanceled',
}

const SPACE_KEYS: Record<WorkerRow['space'], string> = {
  autonomous: 'wk.spaceAutonomous',
  project: 'wk.spaceProject',
}

const MEMORY_KEYS: Record<WorkerRow['memory'], string> = {
  read: 'wk.memoryRead',
  readwrite: 'wk.memoryReadwrite',
  off: 'wk.memoryOff',
}

const PERMISSION_KEYS: Record<WorkerRow['permission'], string> = {
  'read-only': 'wk.permReadOnly',
  'workspace-write': 'wk.permWorkspace',
  'danger-full-access': 'wk.permDanger',
}

/** 一个 Worker 在面板里的唯一 key（工作区 + 名字）。 */
export function workerKeyOf(worker: Pick<WorkerRow, 'workspace' | 'name'>): string {
  return `${worker.workspace}\u0000${worker.name}`
}

/** `runs.jsonl` 的路径；逻辑接入后以宿主返回的路径为准。 */
export function runsPathOf(worker: Pick<WorkerRow, 'workspace' | 'name'>): string {
  return `${worker.workspace}/.lemon/workers/${worker.name}/runs.jsonl`
}

/** `provider/model`；null 时用「继承默认」文案。 */
export function modelTextOf(model: WorkerModelRef | null, inheritLabel: string): string {
  return model === null || model.model === ''
    ? inheritLabel
    : `${model.provider}/${model.model}`
}

/** 选择器 / 手输框里用的值；null 对应空字符串（继承默认）。 */
export function modelValueOf(model: WorkerModelRef | null): string {
  return model === null || model.model === '' ? '' : `${model.provider}/${model.model}`
}

/** 把选择器 / 手输值解析回 provider/model；空字符串表示继承默认。 */
export function parseModelValue(value: string): WorkerModelRef | null {
  const trimmed = value.trim()
  if (trimmed === '') return null
  const slash = trimmed.indexOf('/')
  if (slash <= 0) return { provider: trimmed, model: '' }
  return { provider: trimmed.slice(0, slash), model: trimmed.slice(slash + 1) }
}

export function outcomeKey(outcome: WorkerOutcome): string {
  return OUTCOME_KEYS[outcome]
}

/** 给 CSS 用的结果类名（tick、pill、badge 共用）。 */
export function outcomeClass(outcome: WorkerOutcome): string {
  return outcome === 'no_work' ? 'no-work' : outcome
}

export function spaceLabel(t: Translate, space: WorkerRow['space']): string {
  return t(SPACE_KEYS[space])
}

export function memoryLabel(t: Translate, memory: WorkerRow['memory']): string {
  return t(MEMORY_KEYS[memory])
}

export function permissionLabel(t: Translate, permission: WorkerRow['permission']): string {
  return t(PERMISSION_KEYS[permission])
}

export function triggerLabel(t: Translate, trigger: RunTrigger): string {
  if (trigger === 'cron') return t('wk.triggerCron')
  if (trigger === 'file-change') return t('wk.triggerFileChange')
  if (trigger === 'worker-done') return t('wk.triggerWorkerDone')
  if (trigger === 'job-done') return t('wk.triggerJobDone')
  if (trigger === 'self-wake') return t('wk.triggerSelfWake')
  return t('wk.triggerManual')
}

/** 内置预设的默认显示名；宿主给了 name 时优先用宿主的。 */
const BUILT_IN_PRESET_KEYS: Record<string, string> = {
  standard: 'wk.presetStandard',
  chat: 'wk.presetChat',
  ptc: 'wk.presetPtc',
  minimal: 'wk.presetMinimal',
  cordis: 'wk.presetCordis',
}

export function presetLabel(
  t: Translate,
  preset: Pick<WorkerAgentPresetOption, 'id' | 'name' | 'broken'>,
): string {
  const fallback = BUILT_IN_PRESET_KEYS[preset.id]
  const label = preset.name ?? (fallback === undefined ? preset.id : t(fallback))
  return preset.broken === undefined ? label : `${label} · ${t('wk.presetBroken')}`
}

export function workerTriggerText(t: Translate, worker: WorkerRow): string {
  if (worker.trigger === 'worker-done') {
    return upstreamTriggerText(t, 'worker', worker.workerDone?.after ?? '?', worker.workerDone?.on)
  }
  if (worker.trigger === 'job-done') {
    return upstreamTriggerText(t, 'job', worker.jobDone?.after ?? '?', worker.jobDone?.on.join(','))
  }
  if (worker.trigger === 'file-change') return `${t('wk.triggerFileChange')} · ${worker.fileChange?.path ?? '?'}`
  if (worker.trigger === 'self-wake') {
    const wake = worker.selfWake
    if (wake?.mode === 'delay') return `${t('wk.triggerSelfWake')} · ${formatClock(wake.at ?? '')}`
    if (wake?.mode === 'worker') return `${t('wk.triggerSelfWake')} · ${wake.after ?? '?'}`
    return `${t('wk.triggerSelfWake')} · ${t('wk.selfWakeIdle')}`
  }
  return worker.schedule === '' ? t('wk.manualOnly') : `cron ${worker.schedule}`
}

export function conversationText(t: Translate, worker: WorkerRow): string {
  const conversation = worker.conversation
  if (!conversation.reuse) return t('wk.conversationOff')
  if (conversation.sessionId === null) return t('wk.conversationWaiting')
  return fill(t('wk.conversationReuse'), { runs: conversation.runs })
}

/** 单次运行的色点色调（按结果本身取色，和 Worker 的启用状态无关）。 */
export function outcomeTone(outcome: WorkerOutcome | null): 'ok' | 'warn' | 'fail' | 'muted' | 'idle' {
  if (outcome === null) return 'idle'
  if (outcome === 'success') return 'ok'
  if (outcome === 'question' || outcome === 'interrupted' || outcome === 'canceled') return 'warn'
  if (outcome === 'failure' || outcome === 'timeout' || outcome === 'error') return 'fail'
  return 'muted'
}

/** 卡片/详情左边的状态色。 */
export function workerTone(worker: WorkerRow): 'running' | 'ok' | 'fail' | 'warn' | 'muted' | 'idle' {
  if (worker.problems.length > 0) return 'warn'
  if (!worker.enabled) return 'muted'
  if (worker.running) return 'running'
  if (worker.lastOutcome === 'success') return 'ok'
  if (worker.lastOutcome === 'question') return 'warn'
  if (worker.lastOutcome === 'failure' || worker.lastOutcome === 'timeout' || worker.lastOutcome === 'error' || worker.lastOutcome === 'interrupted') return 'fail'
  return 'idle'
}

export function workerCounts(workers: readonly WorkerRow[]): Record<WorkerFilter, number> {
  const counts: Record<WorkerFilter, number> = { all: workers.length, running: 0, enabled: 0, disabled: 0, problems: 0 }
  for (const worker of workers) {
    if (worker.running) counts.running += 1
    if (worker.enabled) counts.enabled += 1
    if (!worker.enabled) counts.disabled += 1
    if (worker.problems.length > 0) counts.problems += 1
  }
  return counts
}

export function workerMatches(filter: WorkerFilter, worker: WorkerRow): boolean {
  if (filter === 'running') return worker.running
  if (filter === 'enabled') return worker.enabled
  if (filter === 'disabled') return !worker.enabled
  if (filter === 'problems') return worker.problems.length > 0
  return true
}

export function formatClock(iso: string | null): string {
  if (iso === null) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function formatDuration(ms: number | null): string {
  if (ms === null || Number.isNaN(ms)) return '—'
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`
  const seconds = ms / 1000
  if (seconds < 60) return `${(Math.round(seconds * 10) / 10).toFixed(1)} s`
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`
}

/** 运行中的计时：mm:ss，超过一小时变成 h:mm:ss。 */
export function formatElapsed(startedAt: string, now: number = Date.now()): string {
  const started = new Date(startedAt).getTime()
  if (Number.isNaN(started)) return '—'
  const total = Math.max(0, Math.floor((now - started) / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`
}

export function formatTokens(usage: WorkerUsage | null): string {
  if (usage === null || !Number.isFinite(usage.totalTokens) || usage.totalTokens <= 0) return ''
  const total = usage.totalTokens
  return total >= 1000 ? `${(total / 1000).toFixed(1)}k tokens` : `${total} tokens`
}

/** 卡片上「下次运行」的短文案。 */
export function nextRunText(t: Translate, worker: WorkerRow): string {
  if (!worker.enabled) return t('wk.closed')
  if (worker.running) return t('wk.running')
  if (worker.trigger === 'worker-done') {
    return upstreamWaitingText(t, 'worker', worker.workerDone?.after ?? '?', worker.workerDone?.on)
  }
  if (worker.trigger === 'job-done') {
    return upstreamWaitingText(t, 'job', worker.jobDone?.after ?? '?', worker.jobDone?.on.join(','))
  }
  if (worker.trigger === 'file-change') return t('wk.waitingFile')
  if (worker.trigger === 'self-wake') {
    const wake = worker.selfWake
    if (wake?.mode === 'worker') return t('wk.waitingWorkerWake')
    if (wake?.mode === 'delay' && wake.at) {
      const diff = new Date(wake.at).getTime() - Date.now()
      if (diff <= 0) return t('wk.soon')
      const minutes = Math.ceil(diff / 60_000)
      return minutes <= 90 ? fill(t('wk.minutesLater'), { n: minutes, clock: formatClock(wake.at) }) : fill(t('wk.hoursLater'), { n: Math.floor(minutes / 60), clock: formatClock(wake.at) })
    }
    return t('wk.selfWakeIdle')
  }
  if (worker.nextRunAt === null) return worker.schedule === '' ? t('wk.manualOnly') : '—'
  const iso = worker.nextRunAt
  const clock = formatClock(iso)
  const diff = new Date(iso).getTime() - Date.now()
  if (Number.isNaN(diff) || diff <= 0) return t('wk.soon')
  const minutes = Math.ceil(diff / 60_000)
  if (minutes <= 90) return fill(t('wk.minutesLater'), { n: minutes, clock })
  const hours = Math.floor(minutes / 60)
  if (hours <= 36) return fill(t('wk.hoursLater'), { n: hours, clock })
  return fill(t('wk.daysLater'), { n: Math.floor(hours / 24), clock })
}

/** 详情里「上次运行」的摘要。 */
export function lastRunText(t: Translate, worker: WorkerRow): string {
  if (worker.lastRunAt === null) return t('wk.neverRun')
  const clock = formatClock(worker.lastRunAt)
  return worker.lastOutcome === null ? clock : `${clock} · ${t(outcomeKey(worker.lastOutcome))}`
}

export function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_match, name: string) => String(vars[name] ?? `{${name}}`))
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}
