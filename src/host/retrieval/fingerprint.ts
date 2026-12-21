/**
 * 记忆库指纹：递归扫 `.md`，用路径 + mtimeNs + ctimeNs + size + ino 生成哈希。
 *
 * 目的不是“内容哈希”，而是“这一版索引还能不能复用”：新增、删除、编辑、
 * 替换文件都会改路径或 stat；带 ctime/ino 是为了堵住“内容变了但 mtime
 * 和大小都没变”的写入（还原 mtime、rsync -t 等）。
 *
 * 实现与 `src/host/agent/tokenize/related.ts` 里的私有 fingerprintOf 同源。
 * 目前先放在检索模块内，避免动其它模块；后续抽到共享 helper 时两边共用。
 */

import { createHash } from 'node:crypto'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

export async function fingerprintOf(root: string): Promise<string> {
  const parts: string[] = []

  async function walk(dir: string): Promise<void> {
    let names: string[]
    try {
      names = await readdir(dir)
    } catch {
      return
    }

    for (const name of names.sort()) {
      if (name.startsWith('.')) continue
      const path = join(dir, name)
      let info
      try {
        info = await stat(path, { bigint: true })
      } catch {
        continue
      }
      if (info.isDirectory()) {
        await walk(path)
        continue
      }
      if (!name.endsWith('.md')) continue
      parts.push(`${path}:${info.mtimeNs}:${info.ctimeNs}:${info.size}:${info.ino}`)
    }
  }

  await walk(root)
  return createHash('sha256').update(parts.join('|')).digest('hex')
}
