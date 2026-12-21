import test from 'node:test'
import assert from 'node:assert/strict'

import {
  dismissNotice,
  getNotices,
  notify,
  resetNotices,
  subscribeNotices,
} from '../src/client/ui/notify.ts'

test('notify：入队、去重、限长、关闭、自动消失', async () => {
  resetNotices()
  let emissions = 0
  const stop = subscribeNotices(() => {
    emissions += 1
  })

  const first = notify('hello')
  assert.ok(first > 0)
  assert.equal(getNotices().length, 1)
  assert.equal(getNotices()[0]?.text, 'hello')

  // 连续相同文案 + 同 tone 不重复追加
  assert.equal(notify('hello'), first)
  assert.equal(getNotices().length, 1)

  // 不同 tone 可以再来一条
  notify('hello', { tone: 'warning' })
  assert.equal(getNotices().length, 2)

  // 最多同时 3 条，旧的被挤掉
  notify('a')
  notify('b')
  notify('c')
  assert.equal(getNotices().length, 3)
  assert.equal(getNotices()[2]?.text, 'c')

  // 手动关闭
  dismissNotice(getNotices()[2]?.id ?? 0)
  assert.equal(getNotices().length, 2)

  // 空文案忽略
  assert.equal(notify('   '), 0)
  assert.equal(getNotices().length, 2)

  stop()

  // 自动消失
  resetNotices()
  notify('auto', { holdMs: 10 })
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(getNotices().length, 0)
  assert.ok(emissions > 0)
  resetNotices()
})
