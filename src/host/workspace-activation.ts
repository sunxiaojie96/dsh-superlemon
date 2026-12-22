/**
 * 工作区启用表：全局设置文件是唯一的启用事实来源。
 *
 * 数据仍然留在各自工作区的 `<memoryDir>` 里；这里只决定某个工作区是否
 * 使用 Super Lemon。旧版本已经留下记忆或自动化数据的工作区视为已启用，
 * 并在第一次读取时补写进设置，避免升级后已有项目突然“消失”。
 */

import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'

import { DEFAULT_MEMORY_DIR, detectLayoutAtSync, hasMemorySync } from './memory/layout.ts'
import type { WorkspaceActivation, WorkspaceActivationState } from '../shared/workspace-activation.ts'

export const WORKSPACE_SETTINGS_VERSION = 1

interface StoredWorkspace {
  enabled: boolean
}

interface WorkspaceSettingsFile {
  version: 1
  workspaces: Record<string, StoredWorkspace>
}

type ReadResult =
  | { ok: true; exists: boolean; data: WorkspaceSettingsFile }
  | { ok: false; error: string }

const listeners = new Set<(path: string) => void>()

/** 全局目录默认 `~/.dsh-superlemon`；测试用 LEMON_WATCHDOG_HOME 整体隔离。 */
export function workspaceSettingsHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.LEMON_WATCHDOG_HOME?.trim() || join(homedir(), '.dsh-superlemon')
}

export function workspaceSettingsPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(workspaceSettingsHome(env), 'settings.json')
}

/** 把工作区路径规范成设置键：跟随符号链接，后续更换链接目标不会串库。 */
export function canonicalWorkspacePath(path: string): string {
  const absolute = resolve(path)
  try {
    return realpathSync(absolute)
  } catch {
    return absolute
  }
}

function emptyFile(): WorkspaceSettingsFile {
  return { version: WORKSPACE_SETTINGS_VERSION, workspaces: {} }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseSettings(text: string): WorkspaceSettingsFile | string {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return '设置文件不是有效的 JSON'
  }
  if (!isRecord(raw) || raw.version !== WORKSPACE_SETTINGS_VERSION || !isRecord(raw.workspaces)) {
    return '设置文件格式不符合当前版本'
  }
  const workspaces: Record<string, StoredWorkspace> = {}
  for (const [path, entry] of Object.entries(raw.workspaces)) {
    if (!isRecord(entry) || typeof entry.enabled !== 'boolean') {
      return `设置文件里的工作区记录无效：${path}`
    }
    workspaces[path] = { enabled: entry.enabled }
  }
  return { version: WORKSPACE_SETTINGS_VERSION, workspaces }
}

function readSettingsFile(file: string = workspaceSettingsPath()): ReadResult {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { ok: true, exists: false, data: emptyFile() }
    }
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  const parsed = parseSettings(text)
  if (typeof parsed === 'string') return { ok: false, error: parsed }
  return { ok: true, exists: true, data: parsed }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/**
 * 跨进程的短锁。读改写必须在锁里重读文件，否则两个宿主同时切换不同
 * 工作区时，后写的那个会把先写的覆盖掉。
 */
function withSettingsLock<T>(file: string, action: () => T): T {
  const home = dirname(file)
  mkdirSync(home, { recursive: true, mode: 0o700 })
  try {
    chmodSync(home, 0o700)
  } catch {
    // Windows 上没有可移植的 chmod，忽略即可。
  }
  const lock = `${file}.lock`
  const deadline = Date.now() + 3_000
  let held = false
  while (!held) {
    try {
      mkdirSync(lock, { mode: 0o700 })
      held = true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      try {
        // 持锁进程崩了会留下目录；超过十秒视为陈旧锁。
        if (Date.now() - statSync(lock).mtimeMs > 10_000) {
          rmSync(lock, { recursive: true, force: true })
          continue
        }
      } catch {
        continue
      }
      if (Date.now() >= deadline) {
        throw new Error(`等待工作区设置文件锁超时：${lock}`)
      }
      sleepSync(25)
    }
  }
  try {
    return action()
  } finally {
    rmSync(lock, { recursive: true, force: true })
  }
}

function writeSettingsFile(file: string, data: WorkspaceSettingsFile): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
  let fd: number | undefined
  try {
    fd = openSync(temporary, 'wx', 0o600)
    writeSync(fd, `${JSON.stringify(data, null, 2)}\n`)
    closeSync(fd)
    fd = undefined
    renameSync(temporary, file)
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        // 忽略关闭失败，保留原始写入错误。
      }
    }
    rmSync(temporary, { force: true })
    throw error
  }
}

/** 设置文件损坏时保留现场，下一次明确写入前先改名备份；读取绝不覆盖它。 */
function quarantineCorrupt(file: string): void {
  if (!existsSync(file)) return
  let backup = `${file}.corrupt-${Date.now()}`
  let n = 1
  while (existsSync(backup)) {
    backup = `${file}.corrupt-${Date.now()}-${n}`
    n += 1
  }
  renameSync(file, backup)
}

function readFreshOrThrow(file: string): WorkspaceSettingsFile {
  const result = readSettingsFile(file)
  if (result.ok) return result.data
  quarantineCorrupt(file)
  return emptyFile()
}

export function notifyWorkspaceActivation(path: string): void {
  for (const listener of listeners) listener(path)
}

export function onWorkspaceActivationChange(listener: (path: string) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function isDirectorySync(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * 工作区目录消失后把明确的启用记录改成停用。只翻转原来的 enabled:true，
 * 不删除记录或任何数据；目录以后重新出现也保持关闭，等用户手动开启。
 */
function disableMissingWorkspaceSync(canonical: string): boolean {
  const file = workspaceSettingsPath()
  const initial = readSettingsFile(file)
  if (!initial.ok || initial.data.workspaces[canonical]?.enabled !== true) return false
  if (isDirectorySync(canonical)) return false
  let changed = false
  try {
    withSettingsLock(file, () => {
      const loaded = readSettingsFile(file)
      if (!loaded.ok) return
      if (loaded.data.workspaces[canonical]?.enabled !== true || isDirectorySync(canonical)) return
      loaded.data.workspaces[canonical] = { enabled: false }
      writeSettingsFile(file, loaded.data)
      changed = true
    })
  } catch {
    return false
  }
  if (changed) notifyWorkspaceActivation(canonical)
  return changed
}

/**
 * 批量关闭那些设置里仍为启用、但目录已经不存在的记录，避免它们一直留在
 * 自动化和 daemon 的候选列表里。返回本次实际翻转的路径。
 */
export function disableMissingWorkspacesSync(): string[] {
  const file = workspaceSettingsPath()
  const initial = readSettingsFile(file)
  if (!initial.ok) return []
  const candidates = Object.entries(initial.data.workspaces)
    .filter(([path, entry]) => entry.enabled && !isDirectorySync(path))
    .map(([path]) => path)
  if (candidates.length === 0) return []
  const disabled: string[] = []
  try {
    withSettingsLock(file, () => {
      const loaded = readSettingsFile(file)
      if (!loaded.ok) return
      for (const path of candidates) {
        const stored = loaded.data.workspaces[path]
        if (stored?.enabled !== true || isDirectorySync(path)) continue
        loaded.data.workspaces[path] = { enabled: false }
        disabled.push(path)
      }
      if (disabled.length > 0) writeSettingsFile(file, loaded.data)
    })
  } catch {
    return []
  }
  for (const path of disabled) notifyWorkspaceActivation(path)
  return disabled
}

export interface RegisteredWorkspaceSnapshot {
  readonly id: string
  readonly path: string
}

export interface WorkspaceRegistrationObserverOptions {
  /** 连续多少次对账仍看不到该工作区才关闭；默认 2，避开列表刷新时的瞬时缺口。 */
  confirmations?: number
}

export interface WorkspaceRegistrationObserver {
  /** 喂入当前 profile 的普通工作区快照，返回本次因此关掉的路径。 */
  observe(items: readonly RegisteredWorkspaceSnapshot[]): string[]
}

/**
 * DSH 删除工作区只删注册记录，默认保留目录，因此单靠目录存在性识别不了。
 * 观察器只在同一个宿主生命周期内比较前后快照：一个 id 消失且没有别的 id
 * 仍指向同一路径，连续确认后才停用这个路径。首次快照只登记，不关闭任何东西。
 */
export function createWorkspaceRegistrationObserver(
  memoryDir: string = DEFAULT_MEMORY_DIR,
  options: WorkspaceRegistrationObserverOptions = {},
): WorkspaceRegistrationObserver {
  const confirmations = Math.max(1, Math.floor(options.confirmations ?? 2))
  let previous = new Map<string, string>()
  const pending = new Map<string, number>()
  return {
    observe(items) {
      const current = new Map<string, string>()
      const paths = new Set<string>()
      for (const item of items) {
        current.set(item.id, item.path)
        paths.add(item.path)
      }
      for (const [id, path] of previous) {
        if (current.has(id) || paths.has(path) || pending.has(path)) continue
        pending.set(path, 0)
      }
      const disabled: string[] = []
      for (const [path, seen] of [...pending]) {
        if (paths.has(path)) {
          pending.delete(path)
          continue
        }
        const count = seen + 1
        if (count < confirmations) {
          pending.set(path, count)
          continue
        }
        const activation = getWorkspaceActivationSync(path, memoryDir)
        if (!activation.enabled) {
          pending.delete(path)
          continue
        }
        const result = setWorkspaceActivationSync(path, false, memoryDir)
        if (result.state === 'disabled') {
          disabled.push(path)
          pending.delete(path)
        }
      }
      previous = current
      return disabled
    },
  }
}

/** 写入一条明确选择。启用前先保证数据目录可创建，失败则不改设置。 */
export function setWorkspaceActivationSync(
  path: string,
  enabled: boolean,
  memoryDir: string = DEFAULT_MEMORY_DIR,
): WorkspaceActivation {
  const canonical = canonicalWorkspacePath(path)
  if (!isDirectorySync(canonical)) {
    disableMissingWorkspaceSync(canonical)
    return { path: canonical, state: 'missing', enabled: false, diagnostic: '工作区目录已不存在' }
  }
  const target = canonical
  if (enabled) ensureWorkspaceMemoryDirSync(target, memoryDir)
  const file = workspaceSettingsPath()
  try {
    withSettingsLock(file, () => {
      const data = readFreshOrThrow(file)
      data.workspaces[target] = { enabled }
      writeSettingsFile(file, data)
    })
  } catch (error) {
    return {
      path: target,
      state: 'error',
      enabled: false,
      diagnostic: error instanceof Error ? error.message : String(error),
    }
  }
  notifyWorkspaceActivation(target)
  return { path: target, state: enabled ? 'enabled' : 'disabled', enabled }
}

/** 新建或打开工作区时准备记忆目录；已有数据原样保留。 */
export function ensureWorkspaceMemoryDirSync(path: string, memoryDir: string = DEFAULT_MEMORY_DIR): string {
  const root = join(path, memoryDir, 'memory')
  mkdirSync(root, { recursive: true })
  return root
}

function hasLegacyUsage(path: string, memoryDir: string): boolean {
  if (detectLayoutAtSync(path, memoryDir) !== null) return true
  const base = join(path, memoryDir)
  return ['jobs', 'workers', 'watchdog', '.runtime'].some((name) => existsSync(join(base, name)))
    || existsSync(join(path, '.lemon', 'jobs'))
    || existsSync(join(path, '.lemon', 'workers'))
}

function migrationWrite(path: string): void {
  const file = workspaceSettingsPath()
  try {
    withSettingsLock(file, () => {
      const loaded = readSettingsFile(file)
      if (!loaded.ok) return
      if (loaded.data.workspaces[path] !== undefined) return
      loaded.data.workspaces[path] = { enabled: true }
      writeSettingsFile(file, loaded.data)
    })
  } catch {
    // 设置目录只读时仍按旧数据启用；下一次可写时再补记录。
  }
}

export interface WorkspaceActivationOptions {
  /** 旧数据自动登记；读取时可关掉，测试也有明确入口。默认开启。 */
  migrate?: boolean
}

/**
 * 读取一个工作区的启用状态。旧数据自动登记只在没有记录时生效，
 * 明确关闭过的（即使留着数据）永远不会被重新启用。
 */
export function getWorkspaceActivationSync(
  path: string,
  memoryDir: string = DEFAULT_MEMORY_DIR,
  options: WorkspaceActivationOptions = {},
): WorkspaceActivation {
  const canonical = canonicalWorkspacePath(path)
  if (!isDirectorySync(canonical)) {
    disableMissingWorkspaceSync(canonical)
    return { path: canonical, state: 'missing', enabled: false, diagnostic: '工作区目录已不存在' }
  }
  const loaded = readSettingsFile()
  if (!loaded.ok) {
    return { path: canonical, state: 'error', enabled: false, diagnostic: loaded.error }
  }
  const stored = loaded.data.workspaces[canonical]
  if (stored !== undefined) {
    return { path: canonical, state: stored.enabled ? 'enabled' : 'disabled', enabled: stored.enabled }
  }
  if (hasLegacyUsage(canonical, memoryDir)) {
    if (options.migrate !== false) migrationWrite(canonical)
    return { path: canonical, state: 'enabled', enabled: true }
  }
  return { path: canonical, state: 'unconfigured', enabled: false }
}

/**
 * 把会话 cwd 归到真正持有启用开关的工作区。
 * Worker 的自主空间位于工作区的数据目录下，不能把它当成一个独立工作区。
 */
export function workspaceRootForPath(cwd: string, memoryDir: string = DEFAULT_MEMORY_DIR): string {
  const canonical = canonicalWorkspacePath(cwd)
  let current = canonical
  while (true) {
    const parent = dirname(current)
    const data = resolve(parent, memoryDir)
    if (canonical === data || canonical.startsWith(`${data}${sep}`)) return canonicalWorkspacePath(parent)
    if (parent === current) return canonical
    current = parent
  }
}

export function isWorkspaceEnabledSync(
  path: string | undefined,
  memoryDir: string = DEFAULT_MEMORY_DIR,
): boolean {
  if (path === undefined || path.trim() === '') return false
  return getWorkspaceActivationSync(path, memoryDir).enabled
}

/** 提示词、上下文注入用：已启用且工作区里确实有记忆库才生效。 */
export function isMemoryActiveSync(
  path: string | undefined,
  memoryDir: string = DEFAULT_MEMORY_DIR,
): boolean {
  if (!isWorkspaceEnabledSync(path, memoryDir)) return false
  return hasMemorySync(path, memoryDir)
}

/** Agent 已经启用但目录还没建时，第一次真正访问就补建；禁用工作区永不创建。 */
export function ensureEnabledMemoryRootSync(
  path: string | undefined,
  memoryDir: string = DEFAULT_MEMORY_DIR,
): string | null {
  if (path === undefined || !isWorkspaceEnabledSync(path, memoryDir)) return null
  const canonical = canonicalWorkspacePath(path)
  const root = detectLayoutAtSync(canonical, memoryDir)
  if (root !== null) return root
  return ensureWorkspaceMemoryDirSync(canonical, memoryDir)
}

export function activationErrorCode(state: WorkspaceActivationState): string {
  switch (state) {
    case 'disabled':
      return 'WORKSPACE_DISABLED'
    case 'unconfigured':
      return 'WORKSPACE_UNCONFIGURED'
    case 'missing':
      return 'WORKSPACE_MISSING'
    case 'error':
      return 'WORKSPACE_SETTINGS_ERROR'
    default:
      return 'WORKSPACE_DISABLED'
  }
}

export function activationDiagnostic(activation: WorkspaceActivation): string {
  if (activation.diagnostic !== undefined) return activation.diagnostic
  switch (activation.state) {
    case 'disabled':
      return '当前工作区已关闭 Super Lemon；可在面板的工作区列表中重新启用'
    case 'unconfigured':
      return '当前工作区尚未启用 Super Lemon；可在面板的工作区列表中启用'
    case 'missing':
      return '当前工作区目录已不存在'
    case 'error':
      return '读取工作区启用设置失败'
    default:
      return '当前工作区未启用 Super Lemon'
  }
}
