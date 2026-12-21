import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { registerBundledSkills } from '../src/host/skills.ts'

interface RegisteredSkill {
  name: string
  description: string
  whenToUse?: string
  content: string
  path?: string
  source: string
  resourceBase?: { kind: string; path: string }
}

function makeContext(registered: RegisteredSkill[]): unknown {
  return {
    get(name: string) {
      if (name !== 'skills') return undefined
      return {
        register(skill: RegisteredSkill) {
          registered.push(skill)
          return () => {}
        },
      }
    },
    effect(callback: () => () => void) {
      callback()
    },
    logger: { warn() {} },
  }
}

test('bundled skills：解析 frontmatter、注册并带资源目录', () => {
  const root = mkdtempSync(join(tmpdir(), 'lemon-skill-'))
  try {
    const dir = join(root, 'demo')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'SKILL.md')
    writeFileSync(
      file,
      ['---', 'name: demo-skill', 'description: 演示技能', 'whenToUse: 演示时使用', '---', '', '# Demo', '', '正文'].join('\n'),
    )

    const registered: RegisteredSkill[] = []
    registerBundledSkills(makeContext(registered) as never, root)

    assert.equal(registered.length, 1)
    const skill = registered[0]!
    assert.equal(skill.name, 'demo-skill')
    assert.equal(skill.description, '演示技能')
    assert.equal(skill.whenToUse, '演示时使用')
    assert.equal(skill.source, 'runtime')
    assert.equal(skill.path, file)
    assert.deepEqual(skill.resourceBase, { kind: 'directory', path: dir })
    assert.equal(skill.content.startsWith('# Demo'), true)
    assert.equal(skill.content.includes('name: demo-skill'), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('bundled skills：坏 skill 跳过，不影响其它 skill', () => {
  const root = mkdtempSync(join(tmpdir(), 'lemon-skill-'))
  try {
    mkdirSync(join(root, 'bad'), { recursive: true })
    writeFileSync(join(root, 'bad', 'SKILL.md'), '没有 frontmatter')
    mkdirSync(join(root, 'good'), { recursive: true })
    writeFileSync(
      join(root, 'good', 'SKILL.md'),
      ['---', 'name: good-skill', 'description: 可用', '---', '', '# Good'].join('\n'),
    )

    const registered: RegisteredSkill[] = []
    registerBundledSkills(makeContext(registered) as never, root)
    assert.deepEqual(registered.map((skill) => skill.name), ['good-skill'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('bundled skills：没有 skills 服务时静默跳过', () => {
  const registered: RegisteredSkill[] = []
  const ctx = {
    get() {
      return undefined
    },
    effect() {
      throw new Error('不应注册')
    },
    logger: { warn() {} },
  }
  assert.doesNotThrow(() => registerBundledSkills(ctx as never, '/does/not/matter'))
  assert.equal(registered.length, 0)
})
