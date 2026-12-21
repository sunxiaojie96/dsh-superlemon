import test from 'node:test'
import assert from 'node:assert/strict'

import { LEMON_REMOTE_CONTRIBUTION } from '../src/client/data/lemon-remote.ts'

/**
 * `RemoteNamespaceService` 自带的成员不能作为 Remote 方法名。
 *
 * 例如 `remove` 是网关用来卸载方法的原型方法；一旦 descriptor 也叫
 * `remove`，`$mount` 会在校验阶段拒绝整个 contribution，导致同一个包下
 * 的 lemonMemory / lemonWatchdog / lemonWorker 全部不可用。
 */
const RESERVED_BY_NAMESPACE_SERVICE = new Set([
  'ctx',
  'empty',
  'invokeRemote',
  'methods',
  'name',
  'namespace',
  'install',
  'remove',
])

test('Remote descriptor 方法名不与 namespace service 冲突', () => {
  for (const descriptor of LEMON_REMOTE_CONTRIBUTION.descriptors) {
    assert.equal(
      RESERVED_BY_NAMESPACE_SERVICE.has(descriptor.method),
      false,
      `${descriptor.namespace}/${descriptor.method} 与 RemoteNamespaceService 成员重名`,
    )
  }
})
