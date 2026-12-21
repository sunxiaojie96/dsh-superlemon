import test from 'node:test'
import assert from 'node:assert/strict'
import { RemoteError, type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'

import {
  createDesktopFilesClient,
  type DesktopFilesRemote,
  type DesktopFilesOpenRequest,
  type NativeFileApplication,
} from '../src/client/data/desktop-files-client.ts'

const APPLICATIONS: readonly NativeFileApplication[] = [
  { id: 'preview', name: 'Preview', default: true, icon: 'data:image/png;base64,AA==' },
  { id: 'paint', name: 'Paint', default: false, icon: null },
]

function failure(message: string): RemoteResult<never> {
  return {
    ok: false,
    error: new RemoteError('gateway/internal', message, {}),
  }
}

function remote(overrides: Partial<DesktopFilesRemote> = {}): DesktopFilesRemote {
  return {
    canOpen: async () => ({ ok: true, value: true }),
    applications: async () => ({ ok: true, value: APPLICATIONS }),
    open: async () => ({ ok: true, value: { opened: true } }),
    ...overrides,
  }
}

test('桌面文件客户端：未注入 remote 时 canOpen 为 false，其余操作明确报错', async () => {
  const client = createDesktopFilesClient(() => undefined)
  assert.equal(await client.canOpen(), false)
  await assert.rejects(client.open('/tmp/a.txt'), /桌面文件服务不可用/)
  await assert.rejects(client.applications('/tmp/a.txt'), /桌面文件服务不可用/)
  await assert.rejects(client.reveal('/tmp/a.txt'), /桌面文件服务不可用/)
})

test('桌面文件客户端：包装 canOpen / applications / open / reveal 的远程调用', async () => {
  const opens: DesktopFilesOpenRequest[] = []
  const client = createDesktopFilesClient(() =>
    remote({
      open: async (request) => {
        opens.push(request)
        return { ok: true, value: null }
      },
    }),
  )

  assert.equal(await client.canOpen(), true)
  const apps = await client.applications('/tmp/a.txt')
  assert.deepEqual(apps, APPLICATIONS)

  await client.open('/tmp/a.txt')
  await client.open('/tmp/a.txt', 'paint')
  await client.reveal('/tmp/a.txt')
  assert.deepEqual(opens, [
    { path: '/tmp/a.txt' },
    { path: '/tmp/a.txt', application: 'paint' },
    { path: '/tmp/a.txt', action: 'reveal' },
  ])
})

test('桌面文件客户端：canOpen 失败或远端结果失败时返回 false，其他错误继续抛出', async () => {
  let canOpenFailed = createDesktopFilesClient(() =>
    remote({
      canOpen: async () => failure('nope'),
    }),
  )
  assert.equal(await canOpenFailed.canOpen(), false)

  canOpenFailed = createDesktopFilesClient(() =>
    remote({
      canOpen: async () => {
        throw new Error('transport failed')
      },
    }),
  )
  assert.equal(await canOpenFailed.canOpen(), false)

  const openFailure = createDesktopFilesClient(() =>
    remote({
      open: async () => failure('file not found'),
    }),
  )
  await assert.rejects(openFailure.open('/tmp/missing.txt'), /file not found/)
  await assert.rejects(openFailure.reveal('/tmp/missing.txt'), /file not found/)

  const applicationsFailure = createDesktopFilesClient(() =>
    remote({
      applications: async () => failure('unsupported file type'),
    }),
  )
  await assert.rejects(applicationsFailure.applications('/tmp/a.txt'), /unsupported file type/)
})
