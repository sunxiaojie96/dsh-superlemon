import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'

import {
  detectMemoryLayout,
  LemonMemoryService,
  selectWorkspaceOption,
} from '../src/host/lemon-memory-service.ts'
import { LEMON_MEMORY_CONTRIBUTION } from '../src/client/data/lemon-memory-remote.ts'
import { writeFixture } from '../src/host/file-base/core.ts'
import type { LemonMemoryWorkspaceOption } from '../src/shared/memory.ts'

const FIXTURE = join(process.cwd(), 'tests/fixtures/project')

test('LemonMemoryService 标记了全部 Remote 方法', () => {
  const markers = remoteMethods(Object.create(LemonMemoryService.prototype))
  assert.deepEqual(
    markers.map((marker) => marker.method).sort(),
    [
      'addUserSource',
      'appendRecord',
      'catalog',
      'confirmUserPattern',
      'createOpenLoop',
      'createRecord',
      'createUserCognition',
      'editRecord',
      'expireUserCognition',
      'getSettings',
      'linkRecord',
      'modelCatalog',
      'moveOpenLoop',
      'read',
      'removeEntry',
      'removeOpenLoop',
      'removeRecord',
      'removeRecordEntry',
      'retrievalRuns',
      'retrievalStatus',
      'reviewOpenLoop',
      'saveContext',
      'saveStatic',
      'searchEntries',
      'setWorkspaceActivation',
      'status',
      'tokenDebug',
      'unlinkRecord',
      'update',
      'updateOpenLoop',
      'updateUserCognition',
      'workspaceForSession',
      'workspaces',
    ],
  )
  assert.ok(markers.every((marker) => marker.invocation.kind === 'direct'))
})

test('lemonMemory Remote contribution 与宿主方法对齐', () => {
  assert.equal(LEMON_MEMORY_CONTRIBUTION.package, 'dsh-superlemon')
  const byMethod = new Map(
    LEMON_MEMORY_CONTRIBUTION.descriptors.map((descriptor) => [descriptor.method, descriptor]),
  )

  const status = byMethod.get('status')
  assert.ok(status)
  assert.equal(status.namespace, 'lemonMemory')
  assert.equal(status.service, 'lemonMemory')
  assert.deepEqual(status.parameters.map((parameter) => parameter.name), ['workspaceId'])
  assert.equal(status.parameters[0]?.acceptsUndefined, true)
  assert.equal(status.result.mode, 'strict')

  const workspaces = byMethod.get('workspaces')
  assert.ok(workspaces)
  assert.deepEqual(workspaces.parameters, [])

  const sessionWorkspace = byMethod.get('workspaceForSession')
  assert.ok(sessionWorkspace)
  assert.deepEqual(sessionWorkspace.parameters.map((parameter) => parameter.name), ['sessionId'])

  const tokenDebug = byMethod.get('tokenDebug')
  assert.ok(tokenDebug)
  assert.deepEqual(tokenDebug.parameters.map((parameter) => parameter.name), ['sessionId'])

  const catalog = byMethod.get('catalog')
  assert.ok(catalog)
  assert.deepEqual(catalog.parameters.map((parameter) => parameter.name), ['workspaceId'])
  assert.equal(catalog.parameters[0]?.acceptsUndefined, true)

  const searchEntries = byMethod.get('searchEntries')
  assert.ok(searchEntries)
  assert.deepEqual(searchEntries.parameters.map((parameter) => parameter.name), ['input', 'workspaceId'])
  assert.equal(searchEntries.parameters[1]?.acceptsUndefined, true)

  const read = byMethod.get('read')
  assert.ok(read)
  assert.deepEqual(read.parameters.map((parameter) => parameter.name), ['path', 'workspaceId'])
  assert.equal(read.parameters[1]?.acceptsUndefined, true)

  const update = byMethod.get('update')
  assert.ok(update)
  assert.deepEqual(
    update.parameters.map((parameter) => parameter.name),
    ['path', 'version', 'patch', 'workspaceId'],
  )
  assert.equal(update.parameters[3]?.acceptsUndefined, true)

  const getSettings = byMethod.get('getSettings')
  assert.ok(getSettings)
  assert.deepEqual(getSettings.parameters, [])

  const saveContext = byMethod.get('saveContext')
  assert.ok(saveContext)
  assert.deepEqual(saveContext.parameters.map((parameter) => parameter.name), ['context'])

  const saveStatic = byMethod.get('saveStatic')
  assert.ok(saveStatic)
  assert.deepEqual(saveStatic.parameters.map((parameter) => parameter.name), ['input'])

  const remove = byMethod.get('removeEntry')
  assert.ok(remove)
  assert.deepEqual(
    remove.parameters.map((parameter) => parameter.name),
    ['path', 'version', 'workspaceId'],
  )
  assert.equal(remove.parameters[2]?.acceptsUndefined, true)

  for (const method of [
    'createRecord',
    'appendRecord',
    'editRecord',
    'linkRecord',
    'unlinkRecord',
    'removeRecord',
    'removeRecordEntry',
    'createOpenLoop',
    'updateOpenLoop',
    'reviewOpenLoop',
    'removeOpenLoop',
    'moveOpenLoop',
    'createUserCognition',
    'updateUserCognition',
    'addUserSource',
    'confirmUserPattern',
    'expireUserCognition',
    'searchEntries',
  ]) {
    const item = byMethod.get(method)
    assert.ok(item, method)
    assert.deepEqual(item.parameters.map((parameter) => parameter.name), [
      'input',
      'workspaceId',
    ])
    assert.equal(item.parameters[1]?.acceptsUndefined, true)
  }
})

test('Remote 方法名避开命名空间服务自带的 remove', () => {
  const methods = LEMON_MEMORY_CONTRIBUTION.descriptors.map((descriptor) => descriptor.method)
  assert.ok(!methods.includes('remove'))
  assert.ok(methods.includes('removeEntry'))
})

test('selectWorkspaceOption：显式 id 优先，其次第一个有记忆库的', () => {
  const workspace = (id: string): LemonMemoryWorkspaceOption['workspace'] => ({
    id,
    title: id,
    root: `/tmp/${id}`,
  })
  const none: LemonMemoryWorkspaceOption = { workspace: workspace('none'), memoryRoot: null, activation: 'unconfigured' }
  const project: LemonMemoryWorkspaceOption = {
    workspace: workspace('project'),
    memoryRoot: '/tmp/project/.lemon/memory',
    activation: 'enabled',
  }
  const other: LemonMemoryWorkspaceOption = {
    workspace: workspace('other'),
    memoryRoot: '/tmp/other/.lemon/memory',
    activation: 'enabled',
  }
  const options = [none, project, other]

  assert.equal(selectWorkspaceOption(options, 'other')?.workspace.id, 'other')
  assert.equal(selectWorkspaceOption(options, 'none')?.workspace.id, 'none')
  assert.equal(selectWorkspaceOption(options)?.workspace.id, 'project')
  assert.equal(selectWorkspaceOption(options, 'missing')?.workspace.id, 'project')
  assert.equal(selectWorkspaceOption([none])?.workspace.id, 'none')
  assert.equal(selectWorkspaceOption([]), undefined)
})

test('detectMemoryLayout 识别标准 .lemon/memory 布局', async () => {
  const layout = await detectMemoryLayout(FIXTURE)
  assert.equal(layout.memoryRoot, join(FIXTURE, '.lemon', 'memory'))
})

test('detectMemoryLayout 识别 .lemon 直接包含模块目录的布局', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-memory-layout-'))
  try {
    await writeFixture(join(root, '.lemon', 'knowledge', 'Items', 'K1-x.md'), 'x')
    const layout = await detectMemoryLayout(root)
    assert.equal(layout.memoryRoot, join(root, '.lemon'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('detectMemoryLayout 没有 .lemon 时返回空', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-memory-empty-'))
  try {
    const layout = await detectMemoryLayout(root)
    assert.equal(layout.memoryRoot, null)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('detectMemoryLayout 不识别旧的 .memory 目录', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-memory-legacy-'))
  try {
    await writeFixture(join(root, '.memory', 'memory', 'knowledge', 'Items', 'K1-x.md'), 'x')
    const layout = await detectMemoryLayout(root)
    assert.equal(layout.memoryRoot, null)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
