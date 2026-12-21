/** 来源路径判断：URL、session id、本地 records 路径。 */

import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'

const URL_PREFIXES = ['http://', 'https://'] as const
const SESSION_RE = /^session-[^\s]+$/

export function isUrl(text: string): boolean {
  return URL_PREFIXES.some((prefix) => text.startsWith(prefix))
}

export function isSession(text: string): boolean {
  return SESSION_RE.test(text)
}

/** 返回 sources 中不存在的本地路径；URL/session 不检查。 */
export async function missingLocalSources(root: string, sources: readonly string[]): Promise<string[]> {
  const missing: string[] = []
  for (const source of sources) {
    if (isUrl(source) || isSession(source)) continue
    try {
      await stat(resolve(root, source))
    } catch {
      missing.push(source)
    }
  }
  return missing
}
