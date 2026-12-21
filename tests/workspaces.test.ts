import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { findMemoryRoot } from '../src/host/memory/layout.ts'
import { isWorkerSpacePath } from '../src/host/workspaces.ts'

test('isWorkerSpacePath 只认 Worker 的自治空间', () => {
  assert.equal(isWorkerSpacePath('/p/.lemon/workers/digest/workspace', '.lemon'), true)
  assert.equal(isWorkerSpacePath('/p/.lemon/workers/digest/workspace/sub', '.lemon'), false)
  assert.equal(isWorkerSpacePath('/p/.lemon/workers/digest', '.lemon'), false)
  assert.equal(isWorkerSpacePath('/p/.lemon/workspace', '.lemon'), false)
  assert.equal(isWorkerSpacePath('/p/.lemon/workers/workspace', '.lemon'), false)
  assert.equal(isWorkerSpacePath('/p/lemon/workers/digest/workspace/.lemon/workers/x/workspace', '.lemon'), true)
})

test('isWorkerSpacePath 跟随配置的 memoryDir', () => {
  assert.equal(isWorkerSpacePath('/p/.memory/workers/x/workspace', '.memory'), true)
  assert.equal(isWorkerSpacePath('/p/.memory/workers/x/workspace', '.lemon'), false)
  assert.equal(isWorkerSpacePath('/p/project/workspace', '.lemon'), false)
})

test('Worker 自治空间向上找到项目的记忆库', async () => {
  const project = mkdtempSync(join(tmpdir(), 'lemon-memory-root-'))
  try {
    mkdirSync(join(project, '.lemon', 'memory'), { recursive: true })
    const workerSpace = join(project, '.lemon', 'workers', 'digest', 'workspace')
    mkdirSync(workerSpace, { recursive: true })
    assert.equal(await findMemoryRoot(workerSpace, '.lemon'), join(project, '.lemon', 'memory'))
  } finally {
    rmSync(project, { recursive: true, force: true })
  }
})
