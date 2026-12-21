/**
 * 插件自带 skill 的注册。
 *
 * skill 源码在 `skills/<name>/SKILL.md`，构建时由 scripts/build.mjs
 * 复制到 `dist/skills/`。这里从 `__dirname/skills` 读取并注册成 runtime
 * skill；插件卸载时由 Cordis effect 自动注销。
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import type { Context } from '@deepseek-ai/cordis'
import { parse as parseYaml } from 'yaml'

interface SkillResourceBase {
  kind: 'directory'
  path: string
}

interface SkillRegistration {
  name: string
  description: string
  whenToUse?: string
  content: string
  path?: string
  source: string
  resourceBase?: SkillResourceBase
}

interface SkillService {
  register(skill: SkillRegistration): () => void
}

interface SkillFrontmatter {
  name?: unknown
  description?: unknown
  whenToUse?: unknown
}

/** 把 SKILL.md 拆成 frontmatter + 正文；正文不含 YAML 头。 */
function readSkill(file: string): SkillRegistration {
  const text = readFileSync(file, 'utf8')
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  if (match === null) {
    throw new Error('SKILL.md 缺少 frontmatter（--- name/description ---）')
  }

  const raw = parseYaml(match[1] ?? '') as SkillFrontmatter | null
  if (raw === null || typeof raw !== 'object') {
    throw new Error('SKILL.md 的 frontmatter 不是对象')
  }
  if (typeof raw.name !== 'string' || raw.name.trim() === '') {
    throw new Error('SKILL.md 的 name 必须是非空字符串')
  }
  if (typeof raw.description !== 'string' || raw.description.trim() === '') {
    throw new Error('SKILL.md 的 description 必须是非空字符串')
  }

  const skill: SkillRegistration = {
    name: raw.name.trim(),
    description: raw.description.trim(),
    content: text.slice(match[0].length).trim(),
    path: file,
    source: 'runtime',
    resourceBase: { kind: 'directory', path: dirname(file) },
  }
  if (typeof raw.whenToUse === 'string' && raw.whenToUse.trim() !== '') {
    skill.whenToUse = raw.whenToUse.trim()
  }
  return skill
}

/**
 * 扫描 `__dirname/skills/*\/SKILL.md` 并逐个注册。
 *
 * 单个 skill 坏掉只跳过它，不影响插件其它功能；skills 目录不存在时
 * 直接返回（例如源码调试、尚未构建产物）。
 */
export function registerBundledSkills(
  ctx: Context,
  root: string = join(__dirname, 'skills'),
): void {
  const skills = ctx.get('skills') as SkillService | undefined
  if (skills === undefined) return

  if (!existsSync(root)) return

  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const file = join(root, entry.name, 'SKILL.md')
    if (!existsSync(file)) continue

    try {
      const skill = readSkill(file)
      ctx.effect(() => skills.register(skill))
    } catch (error) {
      ctx.logger?.warn?.(`dsh-superlemon: 跳过 skill ${entry.name}`, error)
    }
  }
}
