/**
 * Worker（AI 任务）的定义、默认值与工具策略。
 *
 * 目录：`<workspace>/.lemon/workers/<name>/`
 *   worker.yml     配置（只放配置，注释由 lemon_work_worker_create 生成）
 *   Worker.md      系统提示词（这个 Worker 的人设与工作方式）
 *   task.md        每次运行的任务说明（模板变量 {{date}} {{time}} {{worker}} {{workspace}}）
 *   skills/        这个 Worker 自己的技能（自主空间会同步到 .dsh/skills）
 *   workspace/     自主空间的执行目录（project 空间直接用工作区根目录）
 *   runs.jsonl     每次运行的记录（结果、耗时、会话 id）
 *   worker.png/jpg/jpeg/webp/gif/svg  用户上传的头像（按此优先级取第一个普通文件）
 */

import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import YAML from 'yaml'

import { DEFAULT_MEMORY_DIR, detectLayoutAtSync } from '../memory/layout.ts'
import { watchdogDirs } from '../watchdog/paths.ts'
import { nextCronTime, type CronSchedule } from './cron.ts'
import { parseTrigger } from '../triggers/parse.ts'
import type { JobDoneSignal, SelfWakeSignal, Trigger } from '../triggers/types.ts'
import { WORKER_MEMORY_READ_POLICY } from '../prompts.ts'
import {
  WORKER_AVATAR_SVG_MAX_BYTES,
  type WorkerAvatarExtension,
  type WorkerAvatarFile,
  type WorkerConversationConfig,
  type WorkerConversationInput,
  type WorkerOutcome,
} from '../../shared/worker.ts'
import { defaultWorkerConversation } from '../../shared/worker.ts'
import { LEGACY_DEFAULT_WORKER_AVATAR_SVG } from './default-avatar.ts'

export type WorkerSpace = 'autonomous' | 'project'
export type WorkerPermission = 'read-only' | 'workspace-write' | 'danger-full-access'
export type WorkerMemoryMode = 'read' | 'readwrite' | 'off'
export type WorkerSessionWorkspace = 'auto' | 'none'

export interface WorkerToolsSpec {
  allow?: readonly string[] | undefined
  deny?: readonly string[] | undefined
}

export interface WorkerDefinition {
  workspace: string
  name: string
  directory: string
  description: string
  avatar: string
  /** 目录里的文件头像；和 avatar id 同时存在时文件优先。 */
  avatarFile: WorkerAvatarFile | null
  enabled: boolean
  /** 触发方式：cron / file-change / worker-done / job-done / self-wake。 */
  trigger: Trigger
  schedule: string
  cron: CronSchedule | null
  nextFire: Date | null
  timeoutMinutes: number
  maxRunsPerDay: number
  conversation: WorkerConversationConfig
  space: WorkerSpace
  permission: WorkerPermission
  memoryMode: WorkerMemoryMode
  systemPromptFile: string
  taskFile: string
  skillsDir: string
  tools: WorkerToolsSpec
  model: { provider?: string | undefined; model?: string | undefined }
  agentPreset: string
  sessionWorkspace: WorkerSessionWorkspace
  sessionWorkspaceName: string
  problems: string[]
}

const SPACES: readonly WorkerSpace[] = ['autonomous', 'project']
const PERMISSIONS: readonly WorkerPermission[] = ['read-only', 'workspace-write', 'danger-full-access']
const MEMORY_MODES: readonly WorkerMemoryMode[] = ['read', 'readwrite', 'off']

/** 解析 worker.yml 的 conversation 段；布尔写法只控制 reuse。 */
export function parseConversationConfig(
  value: unknown,
  problems: string[],
): WorkerConversationConfig {
  const config: WorkerConversationConfig = { reuse: false, maxAgeHours: null, maxRuns: null, onFailure: 'reuse' }
  if (value === undefined || value === null) return config
  if (typeof value === 'boolean') {
    config.reuse = value
    return config
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    problems.push('conversation 必须是对象（reuse / max_age_hours / max_runs / on_failure）或布尔值')
    return config
  }
  const raw = value as Record<string, unknown>
  if (raw.reuse !== undefined) {
    if (typeof raw.reuse !== 'boolean') problems.push('conversation.reuse 必须是布尔值 true/false')
    else config.reuse = raw.reuse
  }
  if (raw.max_age_hours !== undefined && raw.max_age_hours !== null) {
    if (typeof raw.max_age_hours !== 'number' || !Number.isFinite(raw.max_age_hours) || raw.max_age_hours <= 0) {
      problems.push('conversation.max_age_hours 必须是大于 0 的数字，或留空表示不限')
    } else {
      config.maxAgeHours = raw.max_age_hours
    }
  }
  if (raw.max_runs !== undefined && raw.max_runs !== null) {
    if (typeof raw.max_runs !== 'number' || !Number.isInteger(raw.max_runs) || raw.max_runs < 1) {
      problems.push('conversation.max_runs 必须是大于等于 1 的整数，或留空表示不限')
    } else {
      config.maxRuns = raw.max_runs
    }
  }
  if (raw.on_failure !== undefined) {
    if (raw.on_failure !== 'reuse' && raw.on_failure !== 'fresh') {
      problems.push('conversation.on_failure 只能是 reuse / fresh')
    } else {
      config.onFailure = raw.on_failure
    }
  }
  return config
}

/** 工具/面板传入的 conversation 字段；base 用于保留未传的旧配置。 */
export function conversationFromInput(
  value: WorkerConversationInput | undefined,
  base: WorkerConversationConfig = defaultWorkerConversation(),
): WorkerConversationConfig {
  const config: WorkerConversationConfig = { ...base }
  if (value === undefined) return config
  if (typeof value.reuse === 'boolean') config.reuse = value.reuse
  else if (value.reuse !== undefined) throw new Error('conversation.reuse 必须是布尔值')
  if (value.maxAgeHours !== undefined) {
    if (value.maxAgeHours === null) config.maxAgeHours = null
    else if (typeof value.maxAgeHours !== 'number' || !Number.isFinite(value.maxAgeHours) || value.maxAgeHours <= 0) {
      throw new Error('conversation.maxAgeHours 必须是大于 0 的数字，或 null')
    } else config.maxAgeHours = value.maxAgeHours
  }
  if (value.maxRuns !== undefined) {
    if (value.maxRuns === null) config.maxRuns = null
    else if (typeof value.maxRuns !== 'number' || !Number.isInteger(value.maxRuns) || value.maxRuns < 1) {
      throw new Error('conversation.maxRuns 必须是大于等于 1 的整数，或 null')
    } else config.maxRuns = value.maxRuns
  }
  if (value.onFailure !== undefined) {
    if (value.onFailure !== 'reuse' && value.onFailure !== 'fresh') throw new Error('conversation.onFailure 只能是 reuse / fresh')
    config.onFailure = value.onFailure
  }
  return config
}

/** 记忆读工具：Worker 默认可以用它们查库。 */
const MEMORY_READ = [
  'lemon_memory_search',
  'lemon_memory_get',
  'lemon_memory_list',
  'lemon_open_loops_focus',
] as const

/** 记忆写工具：memory: read 时默认不可见。 */
const MEMORY_WRITE = [
  'lemon_memory_record',
  'lemon_memory_create',
  'lemon_memory_update',
  'lemon_memory_expire',
  'lemon_memory_remove',
  'lemon_open_loops_create',
  'lemon_open_loops_update',
  'lemon_open_loops_review',
  'lemon_open_loops_move',
  'lemon_open_loops_remove',
  'lemon_open_loops_close',
] as const

/** 任务管理类工具：Worker 默认不能创建/删除/手动跑任务，避免它替自己排新任务。 */
const JOB_ADMIN = ['lemon_work_job_create', 'lemon_work_job_run'] as const
const WORKER_ADMIN = ['lemon_work_worker_create', 'lemon_work_worker_delete', 'lemon_work_worker_run'] as const

/** Worker 模块自己的目录：定义放 `<base>/workers`，运行态放 `<base>/runtime/workers`。 */
export function workerDirs(
  workspace: string,
  memoryDir: string = DEFAULT_MEMORY_DIR,
): { workers: string; runtime: string } {
  const base = workerBaseDir(workspace, memoryDir)
  return { workers: join(base, 'workers'), runtime: join(base, 'runtime', 'workers') }
}

function workerBaseDir(workspace: string, memoryDir: string): string {
  const root = detectLayoutAtSync(workspace, memoryDir)
  if (root === null) return join(workspace, memoryDir)
  if (basename(root) === 'memory' && basename(dirname(root)) === memoryDir) return dirname(root)
  return root
}

export function workersDir(workspace: string, memoryDir: string = DEFAULT_MEMORY_DIR): string {
  return workerDirs(workspace, memoryDir).workers
}

/** Worker 目录名规则与会话标题用的名字保持一致。 */
export function isValidWorkerName(name: string): boolean {
  if (name === '' || name.length > 64 || name.endsWith('.yml')) return false
  return /^[A-Za-z0-9._-]+$/.test(name)
}

export function loadWorkspaceWorkers(
  workspace: string,
  memoryDir: string = DEFAULT_MEMORY_DIR,
  now: Date = new Date(),
): WorkerDefinition[] {
  const dir = workersDir(workspace, memoryDir)
  if (!existsSync(dir)) return []
  const workers: WorkerDefinition[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    workers.push(loadWorker(workspace, dir, entry.name, memoryDir, now))
  }
  const names = new Set(workers.map((worker) => worker.name))
  for (const worker of workers) {
    if (worker.trigger.kind !== 'worker-done' || worker.trigger.after === '') continue
    if (worker.trigger.after === worker.name) {
      worker.problems.push('worker_done.after 不能是 Worker 自己')
    } else if (!names.has(worker.trigger.after)) {
      worker.problems.push(`worker_done.after 找不到上游 Worker：${worker.trigger.after}`)
    }
  }
  return workers.sort((left, right) => left.name.localeCompare(right.name))
}

function loadWorker(workspace: string, root: string, name: string, memoryDir: string, now: Date): WorkerDefinition {
  const directory = join(root, name)
  const worker: WorkerDefinition = {
    workspace,
    name,
    directory,
    description: '',
    avatar: '',
    avatarFile: null,
    enabled: true,
    trigger: { kind: 'cron', schedule: '', cron: null },
    schedule: '',
    cron: null,
    nextFire: null,
    timeoutMinutes: 30,
    maxRunsPerDay: 0,
    conversation: { reuse: false, maxAgeHours: null, maxRuns: null, onFailure: 'reuse' },
    space: 'autonomous',
    permission: 'workspace-write',
    memoryMode: 'read',
    systemPromptFile: 'Worker.md',
    taskFile: 'task.md',
    skillsDir: 'skills',
    tools: {},
    model: {},
    agentPreset: '',
    sessionWorkspace: 'none',
    sessionWorkspaceName: '',
    problems: [],
  }
  const fail = (message: string): void => {
    worker.problems.push(message)
  }
  if (!isValidWorkerName(name)) fail('目录名不合法（只允许字母、数字、点、下划线和短横线）')

  let raw: unknown
  try {
    raw = YAML.parse(readFileSync(join(directory, 'worker.yml'), 'utf8'))
  } catch (error) {
    fail(`worker.yml 读取失败：${error instanceof Error ? error.message : String(error)}`)
    return worker
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    fail('worker.yml 必须是一个对象')
    return worker
  }
  const config = raw as Record<string, unknown>

  const str = (value: unknown, field: string): string => {
    if (value === undefined) return ''
    if (typeof value !== 'string') {
      fail(`${field} 必须是字符串`)
      return ''
    }
    return value.trim()
  }
  const bool = (value: unknown, field: string, fallback: boolean): boolean => {
    if (value === undefined) return fallback
    if (typeof value !== 'boolean') {
      fail(`${field} 必须是布尔值 true/false`)
      return fallback
    }
    return value
  }

  worker.description = str(config.description, 'description')
  worker.avatar = str(config.avatar, 'avatar').slice(0, 120)
  worker.avatarFile = avatarFileOf(directory)
  worker.enabled = bool(config.enabled, 'enabled', true)

  worker.trigger = parseTrigger(config, worker.problems, workspace, memoryDir, now, {
    requireCronSchedule: false,
    allowSelfWake: true,
    allowJobDone: true,
    jobRuntimeDir: watchdogDirs(workspace, memoryDir).runtime,
  })
  if (worker.trigger.kind === 'job-done' && worker.trigger.after !== '') {
    if (!existsSync(join(watchdogDirs(workspace, memoryDir).jobs, worker.trigger.after, 'job.yml'))) {
      fail(`job_done.after 找不到上游 job：${worker.trigger.after}`)
    }
  }
  if (worker.trigger.kind === 'cron') {
    worker.schedule = worker.trigger.schedule
    worker.cron = worker.trigger.cron
    if (worker.cron !== null) {
      try {
        worker.nextFire = nextCronTime(worker.cron, now)
      } catch (error) {
        fail(`schedule 不是合法的 cron：${error instanceof Error ? error.message : String(error)}`)
      }
    }
  } else {
    worker.schedule = ''
    worker.cron = null
    worker.nextFire = null
  }

  const timeout = config.timeout_minutes
  if (timeout === undefined) worker.timeoutMinutes = 30
  else if (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout < 1 || timeout > 1440) fail('timeout_minutes 必须是 1-1440 的整数')
  else worker.timeoutMinutes = timeout

  const maxRuns = config.max_runs_per_day
  if (maxRuns === undefined) worker.maxRunsPerDay = 0
  else if (typeof maxRuns !== 'number' || !Number.isInteger(maxRuns) || maxRuns < 0 || maxRuns > 1440) fail('max_runs_per_day 必须是 0-1440 的整数（0 表示不限）')
  else worker.maxRunsPerDay = maxRuns

  worker.conversation = parseConversationConfig(config.conversation, worker.problems)

  const space = str(config.space, 'space')
  if (space !== '' && !SPACES.includes(space as WorkerSpace)) fail(`space 只能是 ${SPACES.join(' / ')}`)
  else worker.space = (space === '' ? 'autonomous' : space) as WorkerSpace

  const permission = str(config.permission, 'permission')
  if (permission !== '' && !PERMISSIONS.includes(permission as WorkerPermission)) fail(`permission 只能是 ${PERMISSIONS.join(' / ')}`)
  else worker.permission = (permission === '' ? 'workspace-write' : permission) as WorkerPermission

  const memory = config.memory
  if (memory !== undefined) {
    if (typeof memory === 'string') {
      if (!MEMORY_MODES.includes(memory as WorkerMemoryMode)) fail(`memory 只能是 ${MEMORY_MODES.join(' / ')}`)
      else worker.memoryMode = memory as WorkerMemoryMode
    } else if (typeof memory === 'object' && memory !== null) {
      const nested = (memory as Record<string, unknown>).mode
      const mode = str(nested, 'memory.mode')
      if (mode !== '' && !MEMORY_MODES.includes(mode as WorkerMemoryMode)) fail(`memory.mode 只能是 ${MEMORY_MODES.join(' / ')}`)
      else if (mode !== '') worker.memoryMode = mode as WorkerMemoryMode
    } else {
      fail('memory 只能是 read / readwrite / off，或 { mode } 对象')
    }
  }

  worker.systemPromptFile = str(config.system_prompt_file, 'system_prompt_file') || 'Worker.md'
  worker.taskFile = str(config.task_file, 'task_file') || 'task.md'
  worker.skillsDir = str(config.skills_dir, 'skills_dir') || 'skills'

  if (!existsSync(join(directory, worker.taskFile))) fail(`缺少任务文件 ${worker.taskFile}`)
  if (!existsSync(join(directory, worker.systemPromptFile))) fail(`缺少系统提示词文件 ${worker.systemPromptFile}`)

  const tools = config.tools
  if (tools !== undefined) {
    if (typeof tools !== 'object' || tools === null || Array.isArray(tools)) {
      fail('tools 必须是对象（可写 allow / deny 数组）')
    } else {
      const spec = tools as Record<string, unknown>
      const readList = (value: unknown, field: string): string[] | undefined => {
        if (value === undefined) return undefined
        if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item.trim() === '')) {
          fail(`${field} 必须是字符串数组`)
          return undefined
        }
        return value.map((item) => (item as string).trim())
      }
      const allow = readList(spec.allow, 'tools.allow')
      const deny = readList(spec.deny, 'tools.deny')
      if (allow !== undefined && allow.length > 0) worker.tools.allow = allow
      if (deny !== undefined && deny.length > 0) worker.tools.deny = deny
    }
  }

  const agentPreset = str(config.agent_preset, 'agent_preset')
  if (agentPreset !== '') worker.agentPreset = agentPreset

  const sessionWorkspace = str(config.session_workspace, 'session_workspace')
  if (sessionWorkspace !== '' && sessionWorkspace !== 'auto' && sessionWorkspace !== 'none') fail('session_workspace 只能是 auto / none')
  else worker.sessionWorkspace = (sessionWorkspace === '' ? 'none' : sessionWorkspace) as WorkerSessionWorkspace
  worker.sessionWorkspaceName = str(config.session_workspace_name, 'session_workspace_name')

  const model = config.model
  if (model !== undefined) {
    if (typeof model !== 'object' || model === null || Array.isArray(model)) fail('model 必须是对象（可写 provider / model）')
    else {
      const value = model as Record<string, unknown>
      const provider = str(value.provider, 'model.provider')
      const name = str(value.model, 'model.model')
      if (provider !== '') worker.model.provider = provider
      if (name !== '') worker.model.model = name
    }
  }

  return worker
}

export function findWorker(
  workers: readonly WorkerDefinition[],
  name: string,
  workspace?: string,
): WorkerDefinition | undefined {
  return workers.find((worker) => worker.name === name && (workspace === undefined || worker.workspace === workspace))
}

/**
 * 给 agent 的 tools.restrict：allow 优先，否则按 memory 模式与默认管理工具生成 deny。
 *
 * 记忆工具和 permission 无关：lemon_memory_* 在宿主进程直接执行，记忆库由 storage 层
 * 用 node:fs 写在 `.lemon/memory`，不经过 ctx.fs，所以 autonomous 空间和
 * permission 的 fs 沙箱都拦不到它。这里的开关只有 memory 档位（readwrite 显式开写，
 * off 连读也关）。如果将来要把 read-only 解释成“任何地方都不写”，需在这里按
 * permission 追加 deny。
 */
export function workerToolRestriction(worker: WorkerDefinition): WorkerToolsSpec | undefined {
  if (worker.tools.allow !== undefined && worker.tools.allow.length > 0) {
    // 运行通道由 runner 注册在 agent 自己的作用域里，不受 inherited 工具限制；
    // DSH 0.4 会拒绝 allow 中不属于 inherited 的名字，因此先剔掉这些运行时工具。
    return {
      allow: worker.tools.allow.filter((name) => !WORKER_RUNTIME_TOOLS.has(name)),
    }
  }
  const deny = new Set<string>()
  for (const name of JOB_ADMIN) deny.add(name)
  for (const name of WORKER_ADMIN) deny.add(name)
  if (worker.memoryMode !== 'readwrite') {
    for (const name of MEMORY_WRITE) deny.add(name)
  }
  if (worker.memoryMode === 'off') {
    for (const name of MEMORY_READ) deny.add(name)
  }
  for (const name of worker.tools.deny ?? []) deny.add(name)
  return deny.size === 0 ? undefined : { deny: [...deny] }
}

const WORKER_RUNTIME_TOOLS = new Set([
  'lemon_work_worker_report',
  'lemon_work_worker_raise_blocker',
  'lemon_work_worker_wake',
])

/**
 * Worker 自己的记忆策略覆盖：read 时说明只读；readwrite 继承插件默认；
 * off 不注入任何内容（全局记忆提示词也会按 Worker 记忆档位跳过）。
 */
export function workerMemoryPolicy(worker: WorkerDefinition): string | null {
  if (worker.memoryMode === 'readwrite' || worker.memoryMode === 'off') return null
  return WORKER_MEMORY_READ_POLICY
}

export function renderTask(worker: WorkerDefinition, now: Date = new Date()): string {
  const text = readFileSync(join(worker.directory, worker.taskFile), 'utf8')
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
  const replacements: Record<string, string> = {
    '{{date}}': date,
    '{{time}}': time,
    '{{worker}}': worker.name,
    '{{workspace}}': worker.workspace,
  }
  return text.replace(/\{\{\s*(date|time|worker|workspace)\s*\}\}/g, (_match, key: string) => replacements[`{{${key}}}`] ?? '')
}

/** 上游事件触发时追加到本次任务消息里的唤醒信息。 */
export interface WorkerWakeNotice {
  /** 计划里的唤醒原因原文；空字符串表示未填写。 */
  reason: string
  /** 检测到唤醒的时间。 */
  at: Date
  /** self-wake 的唤醒来源：定时到点或上游 Worker 运行完成。 */
  source?: SelfWakeSignal
  /** job-done 的上游 job 完成信息。 */
  job?: JobDoneSignal
  /** 上游运行的 runId（仅等待上游 Worker 时可能有）。 */
  upstreamRunId?: string
}

/** 本地时间 YYYY-MM-DD HH:mm，和 task.md 的 {{date}} / {{time}} 保持一致。 */
function wakeTimeText(date: Date): string {
  const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  return `${day} ${time}`
}

function renderWakeNotice(wake: WorkerWakeNotice): string {
  const reason = wake.reason.replace(/\s+/g, ' ').trim()
  const lines = [
    '# 本次唤醒',
    '',
    `- 唤醒原因：${reason === '' ? '未填写唤醒原因' : reason}`,
    `- 触发时间：${wakeTimeText(wake.at)}`,
  ]
  if (wake.job !== undefined) {
    const signal = wake.job.signal === null ? '未声明' : wake.job.signal
    lines.push(`- 唤醒方式：上游 job ${wake.job.name} 完成（结果 ${wake.job.outcome}，信号 ${signal}，runId ${wake.job.runId}）`)
  } else if (wake.source?.mode === 'delay') {
    const at = Date.parse(wake.source.scheduledAt)
    const scheduledAt = Number.isFinite(at) ? wakeTimeText(new Date(at)) : wake.source.scheduledAt
    lines.push(`- 唤醒方式：定时唤醒（计划时间 ${scheduledAt}）`)
  } else if (wake.source?.mode === 'worker') {
    const runId = wake.upstreamRunId === undefined || wake.upstreamRunId === ''
      ? ''
      : `，runId ${wake.upstreamRunId}`
    lines.push(`- 唤醒方式：等待上游 Worker ${wake.source.after} 的运行（结果 ${wake.source.outcome}${runId}）`)
  }
  return lines.join('\n')
}

/**
 * 本次运行的 user 任务：有自定义输入时直接替换 task.md，没有时才渲染默认任务。
 * Worker.md 是系统提示词，始终保留，不参与替换。
 * self-wake 触发运行会在末尾追加“本次唤醒”说明；只改本次消息，不写回 task.md。
 */
export function renderWorkerTask(
  worker: WorkerDefinition,
  input = '',
  now: Date = new Date(),
  wake?: WorkerWakeNotice | undefined,
): string {
  const custom = input.trim()
  const task = custom === '' ? renderTask(worker, now) : custom
  if (wake === undefined) return task
  return `${task.trimEnd()}\n\n${renderWakeNotice(wake)}\n`
}

export function workerSystemPrompt(worker: WorkerDefinition): string {
  // Worker.md 是完整的系统提示词；交付物、任务读取方式等约定由它自己声明，运行时不再追加。
  return readFileSync(join(worker.directory, worker.systemPromptFile), 'utf8').trimEnd()
}

const AVATAR_FILES: readonly { ext: WorkerAvatarExtension; mime: string }[] = [
  { ext: 'png', mime: 'image/png' },
  { ext: 'jpg', mime: 'image/jpeg' },
  { ext: 'jpeg', mime: 'image/jpeg' },
  { ext: 'webp', mime: 'image/webp' },
  { ext: 'gif', mime: 'image/gif' },
  { ext: 'svg', mime: 'image/svg+xml' },
]

/** 找 Worker 目录里的头像文件；只认普通文件，符号链接跳过。 */
export function avatarFileOf(directory: string): WorkerAvatarFile | null {
  for (const item of AVATAR_FILES) {
    const path = join(directory, `worker.${item.ext}`)
    try {
      const stat = lstatSync(path)
      if (!stat.isFile()) continue
      if (
        item.ext === 'svg'
        && stat.size <= WORKER_AVATAR_SVG_MAX_BYTES
        && readFileSync(path, 'utf8') === LEGACY_DEFAULT_WORKER_AVATAR_SVG
      ) {
        // 旧版本自动生成的默认 SVG 不算用户头像；继续找其它格式。
        continue
      }
      return {
        ext: item.ext,
        mime: item.mime,
        version: `${Math.trunc(stat.mtimeMs)}:${stat.size}`,
      }
    } catch {
      // 文件不存在：继续看下一种格式。
    }
  }
  return null
}

/**
 * Worker 的运行目录（自主空间 = worker 自己的 workspace；项目空间 = 工作区根）。
 * 只决定会话 cwd：沙箱只包住走 ctx.fs 的文件工具和 shell，插件自定义工具（如记忆
 * 工具）在宿主进程里跑，不受这个目录约束。
 */
export function workerSpaceDir(worker: WorkerDefinition): string {
  return worker.space === 'project' ? worker.workspace : join(worker.directory, 'workspace')
}

export function ensureWorkerSpace(worker: WorkerDefinition): string {
  const dir = workerSpaceDir(worker)
  mkdirSync(dir, { recursive: true })
  return dir
}

/**
 * 自主空间把 worker 自己的 skills 同步到 <space>/.dsh/skills，让技能发现能看到；
 * 项目空间不动目录，Worker 用自己的 skills 目录，技能发现读不到时按 Worker.md 的指引读。
 */
export function syncWorkerSkills(worker: WorkerDefinition, spaceDir: string): void {
  if (worker.space !== 'autonomous') return
  const source = join(worker.directory, worker.skillsDir)
  if (!existsSync(source)) return
  cpSync(source, join(spaceDir, '.dsh', 'skills'), { recursive: true, force: true })
}

/** 相对工作区根的命令展示用路径。 */
export function relativeToWorkspace(worker: WorkerDefinition, path: string): string {
  return relative(worker.workspace, path)
}
