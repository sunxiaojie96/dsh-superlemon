import test from 'node:test'
import assert from 'node:assert/strict'

import { findTermRanges } from '../src/client/token-debug/highlight.ts'

test('findTermRanges 标出所有检索词并跳过被长词包含的短词', () => {
  assert.deepEqual(findTermRanges('memory recall memory', ['memory', 'recall', 'mem']), [
    { start: 0, end: 6 },
    { start: 7, end: 13 },
    { start: 14, end: 20 },
  ])
})

test('findTermRanges 忽略大小写，保留中文原句位置', () => {
  assert.deepEqual(findTermRanges('Memory 分词检索', ['memory', '分词检索', '分词']), [
    { start: 0, end: 6 },
    { start: 7, end: 11 },
  ])
  assert.deepEqual(findTermRanges('帮我查一下分词检索的效果', ['分词检索', '分词', '检索']), [
    { start: 5, end: 9 },
  ])
})

test('findTermRanges 跳过重叠候选并处理空输入', () => {
  assert.deepEqual(findTermRanges('abcdef', ['abc', 'cde']), [{ start: 0, end: 3 }])
  assert.deepEqual(findTermRanges('', ['abc']), [])
  assert.deepEqual(findTermRanges('abc', []), [])
  assert.deepEqual(findTermRanges('abc', ['', '  ']), [])
})
