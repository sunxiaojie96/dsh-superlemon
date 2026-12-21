/** 模块间跳转：从泳道 key 还原列表行名。 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { focusRowName } from '../src/client/panel/open-tab.ts'

test('focusRowName: Worker 泳道 key 取出名字', () => {
  assert.equal(focusRowName('worker:/ws\u0000repo-audit'), 'repo-audit')
})

test('focusRowName: 脚本任务泳道 key 取出名字', () => {
  assert.equal(focusRowName('job:/ws\u0000nightly-digest'), 'nightly-digest')
})

test('focusRowName: 脚本任务列表自己的 key 也认', () => {
  assert.equal(focusRowName('/ws|build-watch'), 'build-watch')
})

test('focusRowName: 裸名字原样返回', () => {
  assert.equal(focusRowName('morning-brief'), 'morning-brief')
})
