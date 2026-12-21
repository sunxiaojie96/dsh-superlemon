/**
 * daemon 的入口：由宿主按需拉起，最后一个宿主断开后自己退出。
 *
 * 这个文件被单独打成一个 ESM 入口（dist/watchdog-daemon.js），运行时只用 Node 内置
 * 模块，不依赖 DSH 宿主——所以它能活过任何一个宿主的关闭。
 *
 * 环境变量：
 * - LEMON_WATCHDOG_HOME      运行时目录（默认 ~/.dsh-superlemon）
 * - LEMON_WATCHDOG_PROFILE   用来区分 desktop / web 等 profile；宿主拉起时显式传入，
 *                            独立启动时退回 DSH_PROFILE，都没有就写 default
 * - LEMON_WATCHDOG_LOG       日志文件；宿主拉起时传绝对路径，独立启动时默认写到
 *                            <LEMON_WATCHDOG_HOME>/runtime/<profile>.log
 * - LEMON_WATCHDOG_IDLE_MS   最后一个宿主断开后等多久退出，默认 30 秒
 * - LEMON_WATCHDOG_DRAIN_MS  退出前等运行中的任务结束，默认 60 秒
 */

import { closeSync, mkdirSync, openSync, renameSync, rmSync, statSync, writeSync } from 'node:fs'
import { dirname } from 'node:path'
import { format } from 'node:util'

import { WatchdogDaemon } from './server.ts'
import { DEFAULT_DRAIN_MS, DEFAULT_IDLE_MS, ensureRuntimeDir, runtimePaths } from '../protocol.ts'

/** 本地时间带时区偏移，比如 2026-12-08 11:21:20+08:00。 */
function stamp(now = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  const offset = -now.getTimezoneOffset()
  const zone = `${offset >= 0 ? '+' : '-'}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}${zone}`
}

/** 每行都带时间：日志是追加写的，没有时间就分不清是哪次执行留下的。 */
function withStamp(text: string): string {
  return text
    .split('\n')
    .map((line) => `[${stamp()}] ${line}`)
    .join('\n')
}

const paths = runtimePaths()
const logPath = process.env.LEMON_WATCHDOG_LOG?.trim() || paths.log
const LOG_LIMIT_BYTES = 4 * 1024 * 1024

let logFd: number | null = null
let logBytes = 0

function openLog(): number | null {
  try {
    mkdirSync(dirname(logPath), { recursive: true })
    const fd = openSync(logPath, 'a')
    // 接着上次的大小算，否则进程重启后轮转计数归零，旧的大文件会一直涨。
    logBytes = statSync(logPath).size
    return fd
  } catch {
    return null
  }
}

logFd = openLog()

/** 日志超过上限就轮转一份带时间戳的旧文件；失败不影响写日志。 */
function rotate(): void {
  if (logFd === null) return
  try {
    closeSync(logFd)
  } catch {
    // ignore
  }
  try {
    rmSync(`${logPath}.1`, { force: true })
    renameSync(logPath, `${logPath}.1`)
  } catch {
    // 轮转失败就继续追加原来的文件。
  }
  logFd = openLog()
}

function emit(text: string, toStdout: boolean): void {
  const line = `${withStamp(text)}\n`
  if (logFd !== null) {
    try {
      writeSync(logFd, line)
      logBytes += Buffer.byteLength(line)
      if (logBytes > LOG_LIMIT_BYTES) rotate()
    } catch {
      // 写文件失败时退回终端。
      logFd = null
    }
  }
  // 沙箱/前台调试时同时打到终端；宿主拉起的后台进程没有 TTY，只写文件。
  if (logFd === null || (toStdout ? process.stdout.isTTY : process.stderr.isTTY)) {
    const stream = toStdout ? process.stdout : process.stderr
    stream.write(line)
  }
}

console.log = (...args: unknown[]): void => {
  emit(format(...args), true)
}
console.error = (...args: unknown[]): void => {
  emit(format(...args), false)
}

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name]
  const value = raw === undefined ? Number.NaN : Number(raw)
  return Number.isFinite(value) && value >= 0 ? Math.trunc(value) : fallback
}

async function main(): Promise<void> {
  ensureRuntimeDir(paths.root)
  const daemon = new WatchdogDaemon({
    socket: paths.socket,
    log: logPath,
    idleMs: intEnv('LEMON_WATCHDOG_IDLE_MS', DEFAULT_IDLE_MS),
    drainMs: intEnv('LEMON_WATCHDOG_DRAIN_MS', DEFAULT_DRAIN_MS),
  })

  const state = await daemon.listen()
  if (state === 'already-running') {
    console.log('[daemon] 已经有实例在运行，本次启动直接退出')
    process.exit(0)
  }

  process.on('SIGTERM', () => void daemon.shutdown('SIGTERM'))
  process.on('SIGINT', () => void daemon.shutdown('SIGINT'))
  process.on('uncaughtException', (error) => {
    console.error('[daemon] 未捕获的异常', error)
  })
  process.on('unhandledRejection', (error) => {
    console.error('[daemon] 未处理的 Promise', error)
  })

  daemon.start()
  // 拉起来之后一直没人连上（比如宿主刚启动就退了），按 idle 超时收掉。
  daemon.scheduleIdleStop()
}

await main()
