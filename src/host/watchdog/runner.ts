/**
 * 执行一条 job 命令：直接 spawn（不经过 shell），cwd 固定为工作区根，
 * 输出直接写进日志文件；超时杀掉整个进程组。
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { isJobSignal, type JobSignal } from '../../shared/trigger.ts'

export type ScriptOutcome = 'success' | 'failure' | 'timeout' | 'error'

export interface RunScriptOptions {
  readonly argv: readonly string[]
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
  readonly logFile: string
  readonly timeoutMs: number
  /** 脚本声明业务信号的文件；不传表示不读取信号。 */
  readonly signalFile?: string
}

export interface ScriptResult {
  readonly outcome: ScriptOutcome
  readonly exitCode: number | null
  readonly signal: string | null
  readonly durationMs: number
  readonly note: string | null
  /** 成功退出时脚本声明的业务信号；没声明或非成功运行为 null。 */
  readonly jobSignal?: JobSignal | null
}

export interface ScriptExecution {
  readonly child: ChildProcess
  readonly promise: Promise<ScriptResult>
}

export function runScript(options: RunScriptOptions): ScriptExecution {
  const argv = options.argv
  const first = argv[0]
  if (first === undefined) throw new Error('没有可执行的命令')

  const startedAt = Date.now()
  mkdirSync(dirname(options.logFile), { recursive: true })
  const fd = openSync(options.logFile, 'a')
  let child: ChildProcess
  try {
    child = spawn(first, argv.slice(1) as string[], {
      cwd: options.cwd,
      env: options.env,
      // 独立进程组：超时时能连子进程一起杀掉，宿主重启后子进程也能继续跑完。
      detached: process.platform !== 'win32',
      stdio: ['ignore', fd, fd],
    })
  } finally {
    closeSync(fd)
  }

  const promise = new Promise<ScriptResult>((resolve) => {
    let settled = false
    let timer: NodeJS.Timeout | null = null
    const finish = (
      outcome: ScriptOutcome,
      exitCode: number | null,
      signal: string | null,
      note: string | null = null,
      jobSignal: JobSignal | null = null,
    ): void => {
      if (settled) return
      settled = true
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      resolve({ outcome, exitCode, signal, durationMs: Date.now() - startedAt, note, jobSignal })
    }

    child.once('error', (error) => {
      finish('error', null, null, error.message)
    })
    child.once('close', (code, signal) => {
      if (code === 0) {
        finish('success', code, signal, null, readJobSignal(options.signalFile))
      } else {
        finish('failure', code, signal)
      }
    })
    timer = setTimeout(() => {
      killChild(child)
      finish('timeout', null, null, `超过 ${Math.round(options.timeoutMs / 1000)} 秒，已杀掉进程组`)
    }, Math.max(1, options.timeoutMs))
  })

  return { child, promise }
}

/** 读脚本写下的业务信号；文件不存在、内容非法或读取失败都按“未声明”处理。 */
export function readJobSignal(file: string | undefined): JobSignal | null {
  if (file === undefined || file === '') return null
  try {
    const value = readFileSync(file, 'utf8').trim()
    return isJobSignal(value) ? value : null
  } catch {
    return null
  }
}

export function killChild(child: ChildProcess): void {
  const pid = child.pid
  if (pid === undefined) return
  try {
    if (process.platform === 'win32') child.kill('SIGKILL')
    else process.kill(-pid, 'SIGKILL')
  } catch {
    try {
      child.kill('SIGKILL')
    } catch {
      // 已经退出了。
    }
  }
}
