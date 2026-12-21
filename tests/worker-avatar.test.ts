import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'

import { WorkerService } from '../src/host/worker/service.ts'
import { loadWorkspaceWorkers, workersDir } from '../src/host/worker/workers.ts'
import { LEGACY_DEFAULT_WORKER_AVATAR_SVG } from '../src/host/worker/default-avatar.ts'

const CONFIG = { enabled: true }
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII='

function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lemon-worker-avatar-'))
  mkdirSync(join(dir, '.lemon', 'memory', 'user'), { recursive: true })
  return dir
}

function serviceFor(ws: string): WorkerService {
  return new WorkerService({} as Context, {
    workspaces: () => [ws],
    memoryDir: '.lemon',
    config: CONFIG,
  })
}

function avatarFiles(directory: string): string[] {
  return readdirSync(directory).filter((name) => /^worker\.(png|jpg|jpeg|webp|gif|svg)$/i.test(name)).sort()
}

test('创建 Worker 不再生成默认头像，avatar() 报没有文件头像', () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    const created = service.create({ name: 'default-avatar', schedule: '', memory: 'read' })
    assert.equal(existsSync(join(created.directory, 'worker.svg')), false)
    const row = service.list()[0]
    assert.ok(row !== undefined)
    assert.equal(row.avatarFile, null)
    assert.equal(avatarFiles(created.directory).length, 0)
    assert.throws(() => service.avatar('default-avatar'), /没有文件头像/)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('上传 PNG 替换头像，只留一个 worker.* 文件', () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    service.create({ name: 'uploader', schedule: '', memory: 'read' })
    const directory = join(workersDir(ws), 'uploader')
    const row = service.uploadAvatar('uploader', ws, PNG)
    assert.equal(row.avatarFile?.ext, 'png')
    assert.deepEqual(avatarFiles(directory), ['worker.png'])
    const result = service.avatar('uploader')
    assert.equal(result.mime, 'image/png')
    const bytes = Buffer.from(result.dataUrl.split(',')[1] ?? '', 'base64')
    assert.deepEqual([...bytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47])
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('上传校验：假 PNG、带 script 的 SVG、超大内容都拒绝', () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    service.create({ name: 'invalid-avatar', schedule: '', memory: 'read' })
    assert.throws(
      () => service.uploadAvatar('invalid-avatar', ws, 'data:image/png;base64,QUJD'),
      /不匹配/,
    )
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    const badSvg = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
    assert.throws(() => service.uploadAvatar('invalid-avatar', ws, badSvg), /不匹配/)
    const huge = Buffer.alloc(2 * 1024 * 1024 + 1, 1)
    const hugeUrl = `data:image/png;base64,${huge.toString('base64')}`
    assert.throws(() => service.uploadAvatar('invalid-avatar', ws, hugeUrl), /太大/)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('头像符号链接被跳过，仍回退到普通文件', () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    service.create({ name: 'symlink-avatar', schedule: '', memory: 'read' })
    const directory = join(workersDir(ws), 'symlink-avatar')
    const outside = join(ws, 'outside.png')
    writeFileSync(outside, Buffer.from(PNG.split(',')[1] ?? '', 'base64'))
    symlinkSync(outside, join(directory, 'worker.png'))
    const row = service.list()[0]
    assert.equal(row?.avatarFile, null)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('resetAvatar 删掉文件头像；有内置 id 时保留 id', () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    service.create({ name: 'reset-default', schedule: '', memory: 'read' })
    service.uploadAvatar('reset-default', ws, PNG)
    const reset = service.resetAvatar('reset-default', ws)
    assert.equal(reset.avatarFile, null)
    assert.equal(reset.avatar, '')
    assert.equal(avatarFiles(join(workersDir(ws), 'reset-default')).length, 0)

    service.create({ name: 'reset-built-in', schedule: '', memory: 'read' })
    service.update('reset-built-in', { avatar: 'lemon' }, ws)
    service.uploadAvatar('reset-built-in', ws, PNG)
    const builtIn = service.resetAvatar('reset-built-in', ws)
    assert.equal(builtIn.avatar, 'lemon')
    assert.equal(builtIn.avatarFile, null)
    assert.equal(existsSync(join(workersDir(ws), 'reset-built-in', 'worker.png')), false)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('选择推荐头像并保存会替换上传的文件头像，未改头像时保留文件头像', async () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    const created = service.create({ name: 'picker', schedule: '', memory: 'read' })
    service.uploadAvatar('picker', ws, PNG)
    // 只改其它配置时 patchFromDraft 也会带上当前 avatar id，此时不应动文件头像。
    let row = await service.update('picker', { avatar: '', description: 'keep upload' }, ws)
    assert.equal(row.avatarFile?.ext, 'png')
    assert.equal(avatarFiles(created.directory).length, 1)

    row = await service.update('picker', { avatar: 'lemon', description: 'pick recommended' }, ws)
    assert.equal(row.avatar, 'lemon')
    assert.equal(row.avatarFile, null)
    assert.equal(avatarFiles(created.directory).length, 0)
    assert.throws(() => service.avatar('picker'), /没有文件头像/)

    service.uploadAvatar('picker', ws, PNG)
    row = await service.update('picker', { avatar: 'rose' }, ws)
    assert.equal(row.avatar, 'rose')
    assert.equal(row.avatarFile, null)
    assert.equal(avatarFiles(created.directory).length, 0)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('avatarFileOf 按 png > jpg > ... 取第一个普通文件', () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    service.create({ name: 'priority', schedule: '', memory: 'read' })
    const directory = join(workersDir(ws), 'priority')
    writeFileSync(join(directory, 'worker.jpg'), Buffer.from(PNG.split(',')[1] ?? '', 'base64'))
    writeFileSync(join(directory, 'worker.png'), Buffer.from(PNG.split(',')[1] ?? '', 'base64'))
    writeFileSync(join(directory, 'worker.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><circle cx="1" cy="1" r="1"/></svg>')
    const worker = loadWorkspaceWorkers(ws).find((item) => item.name === 'priority')
    assert.equal(worker?.avatarFile?.ext, 'png')
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('旧版本自动生成的默认 SVG 不当作头像，自定义 SVG 仍然生效', () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    service.create({ name: 'legacy-default', schedule: '', memory: 'read' })
    const directory = join(workersDir(ws), 'legacy-default')
    const legacyPath = join(directory, 'worker.svg')
    writeFileSync(legacyPath, LEGACY_DEFAULT_WORKER_AVATAR_SVG)
    let worker = loadWorkspaceWorkers(ws).find((item) => item.name === 'legacy-default')
    assert.equal(worker?.avatarFile, null)
    assert.throws(() => service.avatar('legacy-default'), /没有文件头像/)

    const customSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>'
    writeFileSync(legacyPath, customSvg)
    worker = loadWorkspaceWorkers(ws).find((item) => item.name === 'legacy-default')
    assert.equal(worker?.avatarFile?.ext, 'svg')
    assert.equal(worker?.avatarFile?.mime, 'image/svg+xml')
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('definition() 读取 Worker 定义文件，缺失 Worker 时报错', () => {
  const ws = workspace()
  try {
    const service = serviceFor(ws)
    const created = service.create({ name: 'definition-reader', schedule: '', memory: 'read' })
    const expected = readFileSync(join(created.directory, 'Worker.md'), 'utf8')
    const result = service.definition('definition-reader', ws)
    assert.equal(result.file, 'Worker.md')
    assert.equal(result.content, expected)
    assert.throws(() => service.definition('missing-worker', ws), /没有名为 missing-worker/)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})
