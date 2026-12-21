import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { detectLayoutAt, findMemoryRoot, normalizeMemoryDir } from '../src/host/memory/layout.ts'

test('normalizeMemoryDir 默认 .lemon，并拒绝路径片段', () => {
  assert.equal(normalizeMemoryDir(undefined), '.lemon')
  assert.equal(normalizeMemoryDir('  '), '.lemon')
  assert.equal(normalizeMemoryDir(' .lemon '), '.lemon')
  assert.equal(normalizeMemoryDir('.lemon'), '.lemon')
  assert.equal(normalizeMemoryDir('memory'), 'memory')
  for (const bad of ['.', '..', 'a/b', 'a\\b']) {
    assert.throws(() => normalizeMemoryDir(bad), /记忆目录必须是一个目录名/)
  }
})

test('detectLayoutAt 读取配置的目录名', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-superlemon-dir-'))
  try {
    await mkdir(join(root, '.lemon', 'memory', 'knowledge'), { recursive: true })
    await mkdir(join(root, 'brain', 'memory', 'knowledge'), { recursive: true })
    assert.equal(await detectLayoutAt(root), join(root, '.lemon', 'memory'))
    assert.equal(await detectLayoutAt(root, 'brain'), join(root, 'brain', 'memory'))
    assert.equal(await detectLayoutAt(root, 'missing'), null)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('findMemoryRoot 向上查找时使用配置的目录名', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-superlemon-find-'))
  try {
    const nested = join(root, 'packages', 'app')
    await mkdir(nested, { recursive: true })
    await mkdir(join(root, 'brain', 'memory', 'knowledge'), { recursive: true })
    assert.equal(await findMemoryRoot(nested, 'brain'), join(root, 'brain', 'memory'))
    assert.equal(await findMemoryRoot(nested, 'brain', 1), null)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
