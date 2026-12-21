/**
 * 宿主侧 JSON 状态文件的读写。
 *
 * 状态文件都是「一个工作区一个聚合文件、单个写者」：Worker 的调度/会话状态和
 * 脚本任务（watchdog）的调度状态各占一份。这里只统一两件容易写错的事：
 * 读失败不抛错（由调用方决定兜底），写走同目录临时文件再改名，避免留下半截文件。
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export interface StateFileRead {
  /** 文件不存在或读不了。 */
  missing: boolean
  /** 能解析时的内容；文件不存在或不是合法 JSON 时为 null。 */
  value: unknown
}

/** 读状态文件；不存在、读不了、JSON 坏了都只返回标记，由调用方处理。 */
export function readStateFile(file: string): StateFileRead {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return { missing: true, value: null }
  }
  try {
    return { missing: false, value: JSON.parse(text) as unknown }
  } catch {
    return { missing: false, value: null }
  }
}

/** 原子写状态文件：同目录临时文件写完再改名。调用方不需要先建目录。 */
export function writeStateFile(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.tmp-${process.pid}`
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  renameSync(temp, file)
}

/**
 * 把读不懂的状态文件改名留证，下一次写会重建。
 * 保留原文件比直接覆盖更容易事后查问题；改名失败就算了，按空状态继续。
 */
export function markStateBroken(file: string): void {
  try {
    renameSync(file, `${file}.broken-${Date.now()}`)
  } catch {
    // 文件可能已被删掉或没有权限；状态按空处理即可。
  }
}
