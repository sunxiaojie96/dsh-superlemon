/**
 * 后台调度进程（daemon）的通信协议与运行时路径。
 *
 * 宿主只负责连上、上报工作区和配置、转发请求；定时器、进程拉起和状态读写全部在
 * daemon 里。传输是 unix socket（Windows 用命名管道的同一套 net 写法），一行一个 JSON。
 *
 * 状态放在用户目录 `~/.dsh-superlemon/runtime/` 下，不碰 DSH 自己的 `~/.dsh`：
 * - `<profile>.sock`  daemon 的监听地址，也是单例的凭证
 * - `<profile>.log`   daemon 的 stdout/stderr
 */

import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** 协议版本：改了消息格式就加一，客户端会把旧 daemon 换掉。 */
export const PROTOCOL_VERSION = 2

/**
 * 构建标记：每次打包不同，用来发现“新插件配着旧 daemon”。
 * 测试环境里没有注入，退化成 dev。
 */
declare const __LEMON_BUILD__: string

export const BUILD_STAMP = typeof __LEMON_BUILD__ === 'string' ? __LEMON_BUILD__ : 'dev'

/** 单行上限：日志尾部可能有几十 KB，给足余量但不允许无限增长。 */
export const MAX_LINE_BYTES = 4 * 1024 * 1024

/** daemon 在最后一个宿主断开后等多久退出，期间有宿主连上就继续。 */
export const DEFAULT_IDLE_MS = 30_000

/** 退出前等运行中的任务结束的最长时间。 */
export const DEFAULT_DRAIN_MS = 60_000

export interface WatchdogRuntimePaths {
  /** `~/.dsh-superlemon/runtime` */
  root: string
  /** 监听地址（unix socket 路径或 Windows 命名管道） */
  socket: string
  /** daemon 日志 */
  log: string
}

/**
 * 运行时路径。
 *
 * 优先级：`LEMON_WATCHDOG_HOME` 显式指定 → 用户目录下的 `.dsh-superlemon`。
 * 文件名带 profile，不同 profile 各用各的 socket，免得配置不同的两个 profile 抢一个 daemon。
 * profile 优先读 `LEMON_WATCHDOG_PROFILE`：宿主主进程的 `process.env` 里没有 DSH_PROFILE
 * （它是 dsh-shell-env 给 shell 调用单独拼的），所以宿主会在拉起 daemon 时显式传进来。
 */
export function runtimePaths(env: NodeJS.ProcessEnv = process.env): WatchdogRuntimePaths {
  const home = env.LEMON_WATCHDOG_HOME?.trim() || join(homedir(), '.dsh-superlemon')
  const root = join(home, 'runtime')
  const profile = sanitizeSegment(env.LEMON_WATCHDOG_PROFILE ?? env.DSH_PROFILE ?? 'default')
  const log = join(root, `${profile}.log`)
  if (process.platform === 'win32') {
    return { root, log, socket: `\\\\.\\pipe\\dsh-superlemon-watchdog-${profile}` }
  }
  let socket = join(root, `${profile}.sock`)
  // sun_path 上限 104，macOS 是 103；超了换成固定长度的短名。
  if (Buffer.byteLength(socket) > 100) {
    socket = join(root, `w-${fingerprint(socket)}.sock`)
  }
  return { root, log, socket }
}

/** 建运行时目录；权限按 0700，socket 里可能有守护进程的控制信息。 */
export function ensureRuntimeDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    chmodSync(dir, 0o700)
  } catch {
    // Windows 上 chmod 不可用，忽略。
  }
}

export function sanitizeSegment(value: string): string {
  const clean = value.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 48)
  return clean === '' || clean === '.' || clean === '..' ? 'default' : clean
}

function fingerprint(value: string): string {
  return createHash('sha1').update(value).digest('hex').slice(0, 12)
}

export interface RequestMessage {
  id: number
  method: string
  params?: unknown
}

export interface ResponseMessage {
  id: number
  ok: boolean
  result?: unknown
  error?: string
}

/** daemon 主动推送：领导权变化。 */
export interface LeaderPush {
  type: 'leader'
  /** 当前这边是不是调度 leader。 */
  leader: boolean
}

export type ServerMessage = ResponseMessage | LeaderPush

/** 连上后第一条请求：声明身份、工作区与调度配置。 */
export interface HelloParams {
  /** 插件构建标记，和 daemon 不一致时换掉 daemon。 */
  build: string
  memoryDir: string
  workspaces: readonly string[]
  config: {
    maxConcurrent: number
    minAvailableMb: number
  }
}

export interface DaemonInfo {
  pid: number
  build: string
  protocol: number
  startedAt: string
  socket: string
  log: string
  /** 当前连着的宿主数（含自己）。 */
  clients: number
  /** 自己是不是调度 leader。 */
  leader: boolean
  /** 最后一个宿主断开后多久退出。 */
  idleMs: number
  /** daemon 进程的可执行文件路径；旧版本 daemon 不返回。 */
  execPath?: string | null
  /** daemon 入口脚本路径；文件被删掉说明是旧安装残留，需要换新进程。 */
  entryPath?: string | null
}

export interface WorkspacesParams {
  workspaces: readonly string[]
}

/** 一行一个 JSON：编码成 Buffer 便于直接写 socket。 */
export function encodeMessage(value: unknown): Buffer {
  return Buffer.from(`${JSON.stringify(value)}\n`, 'utf8')
}

/** 把 socket 收到的文本按行切开；单行过长时抛错，由调用方断开连接。 */
export class LineDecoder {
  private buffer = ''

  push(chunk: string): string[] {
    this.buffer += chunk
    const lines: string[] = []
    let index = this.buffer.indexOf('\n')
    while (index >= 0) {
      const line = this.buffer.slice(0, index).trim()
      this.buffer = this.buffer.slice(index + 1)
      if (line.length > MAX_LINE_BYTES) {
        this.buffer = ''
        throw new Error(`单行消息超过 ${MAX_LINE_BYTES} 字节`)
      }
      if (line !== '') lines.push(line)
      index = this.buffer.indexOf('\n')
    }
    // 还没收到换行：只限制「一行还没收完」的缓冲，一次收到很多短行不该误判。
    if (this.buffer.length > MAX_LINE_BYTES) {
      this.buffer = ''
      throw new Error(`单行消息超过 ${MAX_LINE_BYTES} 字节`)
    }
    return lines
  }
}
