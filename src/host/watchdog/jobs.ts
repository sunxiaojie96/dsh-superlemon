/**
 * 工作区脚本任务定义：定位目录、加载 `<workspace>/.lemon/jobs/<name>/job.yml`、
 * 校验字段并把命令拆成 argv（不经过 shell）。
 */

import { accessSync, constants, readdirSync, readFileSync, statSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join } from 'node:path'

import YAML from 'yaml'

import { DEFAULT_MEMORY_DIR } from '../memory/layout.ts'
import { watchdogDirs } from './paths.ts'
import { parseTrigger } from './triggers/index.ts'
import type { WatchdogTrigger } from './triggers/types.ts'

export { watchdogDirs } from './paths.ts'
export type { WatchdogDirs } from './paths.ts'

/** 脚本任务不支持 self-wake（那是 Worker 的触发方式）；job-done 读 watchdog ledger，脚本任务也支持。 */
export type WatchdogJobTrigger = Exclude<WatchdogTrigger, { kind: 'self-wake' }>

export interface WatchdogJob {
  readonly name: string
  readonly workspace: string
  readonly directory: string
  readonly description: string
  readonly command: string
  readonly argv: readonly string[]
  /** 触发方式；旧 job.yml 不写 trigger 时默认 cron。 */
  readonly trigger: WatchdogJobTrigger
  readonly timeoutMinutes: number
  readonly enabled: boolean
  readonly alertOnFailure: boolean
  /** 加载时发现的问题；非空表示任务不可运行。 */
  readonly problems: readonly string[]
}

export interface WorkspaceJobsLoad {
  jobs: WatchdogJob[]
  /** 读取任务目录失败的原因；目录不存在返回 null。 */
  error: string | null
}

/** 加载工作区内全部 job；目录不存在算空，其它读取错误如实返回，不伪装成“没有任务”。 */
export function loadWorkspaceJobsDetailed(
  workspace: string,
  memoryDir: string = DEFAULT_MEMORY_DIR,
): WorkspaceJobsLoad {
  const { jobs: jobsDir } = watchdogDirs(workspace, memoryDir)
  let names: string[]
  try {
    names = readdirSync(jobsDir)
  } catch (error) {
    if (isMissingError(error)) return { jobs: [], error: null }
    return { jobs: [], error: `无法读取脚本任务目录 ${jobsDir}：${errorMessage(error)}` }
  }
  const jobs: WatchdogJob[] = []
  for (const name of names.sort()) {
    if (name.startsWith('.') || !isValidJobName(name)) continue
    const directory = join(jobsDir, name)
    try {
      if (!statSync(directory).isDirectory()) continue
    } catch (error) {
      if (isMissingError(error)) continue
      jobs.push(invalidJob(name, workspace, directory, [`无法读取任务目录：${errorMessage(error)}`]))
      continue
    }
    let text: string
    try {
      text = readFileSync(join(directory, 'job.yml'), 'utf8')
    } catch (error) {
      const problem = isMissingError(error) ? '缺少 job.yml' : `无法读取 job.yml：${errorMessage(error)}`
      jobs.push(invalidJob(name, workspace, directory, [problem]))
      continue
    }
    jobs.push(parseJob(name, workspace, directory, text, memoryDir))
  }
  return { jobs, error: null }
}

/** 加载工作区内的全部 job 定义；目录不存在时返回空数组。 */
export function loadWorkspaceJobs(workspace: string, memoryDir: string = DEFAULT_MEMORY_DIR): WatchdogJob[] {
  return loadWorkspaceJobsDetailed(workspace, memoryDir).jobs
}

function isMissingError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
}

/** 任务是否可运行：启用且没有配置问题。 */
export function jobRunnable(job: WatchdogJob): boolean {
  return job.enabled && job.problems.length === 0
}

/** 把 command 拆成 argv：支持单/双引号与反斜杠转义，不展开变量。 */
export function tokenizeCommand(command: string): string[] {
  const argv: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let hasToken = false
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index] as string
    if (quote !== null) {
      if (char === '\\' && quote === '"') {
        const next = command[index + 1]
        if (next !== undefined) {
          current += next
          index += 1
          continue
        }
      }
      if (char === quote) {
        quote = null
        continue
      }
      current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      hasToken = true
      continue
    }
    if (char === '\\') {
      const next = command[index + 1]
      if (next !== undefined) {
        current += next
        index += 1
        hasToken = true
        continue
      }
      current += char
      hasToken = true
      continue
    }
    if (/\s/.test(char)) {
      if (hasToken) {
        argv.push(current)
        current = ''
        hasToken = false
      }
      continue
    }
    current += char
    hasToken = true
  }
  if (quote !== null) throw new Error(`command 里的引号没有闭合：${command}`)
  if (hasToken) argv.push(current)
  return argv
}

function parseJob(name: string, workspace: string, directory: string, text: string, memoryDir: string): WatchdogJob {
  const problems: string[] = []
  let raw: unknown
  try {
    raw = YAML.parse(text)
  } catch (error) {
    return invalidJob(name, workspace, directory, [`job.yml 解析失败：${errorMessage(error)}`])
  }
  if (!isRecord(raw)) return invalidJob(name, workspace, directory, ['job.yml 必须是对象'])

  const description = readString(raw, 'description', false, problems)
  const command = readString(raw, 'command', true, problems)
  const parsedTrigger = parseTrigger(raw, problems, workspace, memoryDir, new Date(), {
    allowJobDone: true,
    jobRuntimeDir: watchdogDirs(workspace, memoryDir).runtime,
  })
  const trigger: WatchdogJobTrigger =
    parsedTrigger.kind === 'self-wake'
      ? (() => {
          problems.push('self-wake 只用于 Worker，脚本任务不支持')
          return { kind: 'cron', schedule: '', cron: null } as const
        })()
      : parsedTrigger
  if (trigger.kind === 'job-done' && trigger.after === name) {
    problems.push('job_done.after 不能指向任务自己')
  }
  const timeout = readTimeout(raw, problems)
  const enabled = readBool(raw, 'enabled', true, problems)
  const alertOnFailure = readBool(raw, 'alert_on_failure', true, problems)

  let argv: string[] = []
  if (command !== null) {
    try {
      argv = tokenizeCommand(command)
    } catch (error) {
      problems.push(errorMessage(error))
    }
  }
  if (argv.length === 0) {
    problems.push('command 为空')
  } else if (!commandAvailable(argv, workspace)) {
    problems.push(`命令不存在或不可执行：${argv[0] as string}`)
  }

  return {
    name,
    workspace,
    directory,
    description: description ?? '',
    command: command ?? '',
    argv,
    trigger,
    timeoutMinutes: timeout,
    enabled,
    alertOnFailure,
    problems,
  }
}

function invalidJob(name: string, workspace: string, directory: string, problems: string[]): WatchdogJob {
  return {
    name,
    workspace,
    directory,
    description: '',
    command: '',
    argv: [],
    trigger: { kind: 'cron', schedule: '', cron: null },
    timeoutMinutes: 10,
    enabled: false,
    alertOnFailure: true,
    problems,
  }
}

function readString(
  raw: Record<string, unknown>,
  key: string,
  required: boolean,
  problems: string[],
): string | null {
  const value = raw[key]
  if (value === undefined || value === null) {
    if (required) problems.push(`${key} 必填`)
    return null
  }
  if (typeof value !== 'string' || value.trim() === '') {
    problems.push(`${key} 必须是非空字符串`)
    return null
  }
  return value
}

function readBool(raw: Record<string, unknown>, key: string, fallback: boolean, problems: string[]): boolean {
  const value = raw[key]
  if (value === undefined || value === null) return fallback
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true
    if (normalized === 'false' || normalized === '0' || normalized === 'no') return false
  }
  problems.push(`${key} 必须是布尔值`)
  return fallback
}

function readTimeout(raw: Record<string, unknown>, problems: string[]): number {
  const value = raw.timeout_minutes
  if (value === undefined || value === null) return 10
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    problems.push('timeout_minutes 必须是数字')
    return 10
  }
  if (value < 1 || value > 1440) {
    problems.push('timeout_minutes 必须在 1 到 1440 之间')
    return Math.min(1440, Math.max(1, value))
  }
  return value
}

function commandAvailable(argv: readonly string[], workspace: string): boolean {
  const first = argv[0]
  if (first === undefined) return false
  if (first.includes('/') || first.includes('\\')) {
    const target = isAbsolute(first) ? first : join(workspace, first)
    return isExecutableFile(target)
  }
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (dir !== '' && isExecutableFile(join(dir, first))) return true
  }
  return false
}

function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false
    if (process.platform === 'win32') return true
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function isValidJobName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) && name !== '.' && name !== '..' && !name.endsWith('.yml')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
