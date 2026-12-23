/**
 * 发版元数据校验与 GitHub Release 说明提取。
 * 只读取仓库文件并校验版本是否一致，不访问网络、不修改发布元数据。
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const PACKAGE_NAME = 'dsh-superlemon'
const STABLE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const USAGE = '用法：node scripts/release.mjs <check|notes> --tag v0.0.2 [--root 目录] [--out 文件]'

class ReleaseError extends Error {}

function readJson(root, file) {
  let source
  try {
    source = readFileSync(resolve(root, file), 'utf8')
  } catch (error) {
    throw new ReleaseError(`无法读取 ${file}：${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    return JSON.parse(source)
  } catch (error) {
    throw new ReleaseError(`${file} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
  }
}

function readText(root, file) {
  try {
    return readFileSync(resolve(root, file), 'utf8')
  } catch (error) {
    throw new ReleaseError(`无法读取 ${file}：${error instanceof Error ? error.message : String(error)}`)
  }
}

function assertCalendarDate(date, version) {
  const time = Date.parse(`${date}T00:00:00Z`)
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== date) {
    throw new ReleaseError(`CHANGELOG.md 中 ${version} 的日期无效：${date}`)
  }
}

function extractReleaseNotes(changelog, version) {
  const lines = changelog.replace(/\r\n/g, '\n').split('\n')
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const heading = new RegExp(`^## \\[${escaped}\\] - (\\d{4}-\\d{2}-\\d{2})$`)
  const matches = []
  for (let index = 0; index < lines.length; index += 1) {
    const match = heading.exec(lines[index] ?? '')
    if (match !== null) matches.push({ index, date: match[1] })
  }
  if (matches.length === 0) {
    throw new ReleaseError(`CHANGELOG.md 缺少 "## [${version}] - YYYY-MM-DD" 段落`)
  }
  if (matches.length > 1) {
    throw new ReleaseError(`CHANGELOG.md 中 ${version} 的段落出现了 ${matches.length} 次`)
  }

  const match = matches[0]
  let end = lines.length
  for (let index = match.index + 1; index < lines.length; index += 1) {
    if (/^#{1,2}\s/.test(lines[index] ?? '')) {
      end = index
      break
    }
  }
  const notes = lines.slice(match.index + 1, end).join('\n').trim()
  if (notes.length === 0) throw new ReleaseError(`CHANGELOG.md 中 ${version} 没有发布说明`)
  assertCalendarDate(match.date, version)
  return { date: match.date, notes }
}

function loadRelease(root, tag) {
  if (tag === undefined || tag.length === 0) throw new ReleaseError('缺少版本标签 --tag vX.Y.Z')
  if (!tag.startsWith('v')) throw new ReleaseError(`版本标签必须以 v 开头：${tag}`)
  const version = tag.slice(1)
  if (!STABLE_VERSION.test(version)) {
    throw new ReleaseError(`版本标签必须使用稳定语义化版本 vX.Y.Z：${tag}`)
  }

  const pkg = readJson(root, 'package.json')
  if (pkg.name !== PACKAGE_NAME) {
    throw new ReleaseError(`package.json 的包名应为 ${PACKAGE_NAME}，实际为 ${String(pkg.name)}`)
  }
  if (pkg.version !== version) {
    throw new ReleaseError(`标签 ${tag} 与 package.json 版本 ${String(pkg.version)} 不一致`)
  }
  if (pkg.private === true) throw new ReleaseError('package.json 标记了 private，不能发布到 npm')
  if (typeof pkg.repository !== 'object' || pkg.repository === null || typeof pkg.repository.url !== 'string') {
    throw new ReleaseError('package.json 缺少 repository.url，npm provenance 校验需要它')
  }

  const lock = readJson(root, 'package-lock.json')
  if (lock.version !== version) {
    throw new ReleaseError(`package-lock.json 顶层版本 ${String(lock.version)} 与 ${version} 不一致，请用 npm 更新 lockfile`)
  }
  if (lock.packages?.['']?.version !== version) {
    throw new ReleaseError(`package-lock.json 的 packages[""].version 与 ${version} 不一致，请用 npm 更新 lockfile`)
  }

  const { date, notes } = extractReleaseNotes(readText(root, 'CHANGELOG.md'), version)
  return { version, date, notes }
}

try {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    strict: true,
    options: {
      tag: { type: 'string' },
      root: { type: 'string', default: DEFAULT_ROOT },
      out: { type: 'string' },
    },
  })
  const command = positionals[0]
  if (positionals.length !== 1 || (command !== 'check' && command !== 'notes')) {
    throw new ReleaseError(USAGE)
  }
  const root = resolve(values.root)
  const release = loadRelease(root, values.tag)
  if (command === 'check') {
    console.log(`发布元数据校验通过：${PACKAGE_NAME}@${release.version}（${release.date}）`)
  } else if (values.out !== undefined) {
    writeFileSync(resolve(values.out), `${release.notes}\n`, 'utf8')
  } else {
    process.stdout.write(`${release.notes}\n`)
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`发布检查失败：${message}`)
  process.exitCode = 1
}
