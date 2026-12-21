import test from 'node:test'
import assert from 'node:assert/strict'

import { relevanceScore } from '../src/shared/query.ts'

test('相关性匹配：拉丁词按词边界，不因子串误命中', () => {
  const query = '我想看看 @dsh-superlemon/ 做了什么东西？'
  assert.equal(
    relevanceScore(
      query,
      '有明确deadline才做完\n没 deadline 的项目会一直往后拖，直到有人催。',
      ['执行与习惯/时间管理', 'deadline'],
    ),
    0,
  )
  assert.equal(
    relevanceScore(
      query,
      '整文件SHA256前缀至少8位\n记忆文件用整文件内容的 SHA-256 做版本校验。',
      ['工作区/记忆系统', 'SHA256', '版本', '文件'],
    ),
    0,
  )
  assert.ok(
    relevanceScore(
      query,
      'dsh-superlemon 的实现要点与已知缺口\ndsh-superlemon 是本地 DSH 插件。',
      ['dsh插件', '记忆系统', '代码审查'],
    ) > 0,
  )
})

test('相关性匹配：中文按 2-gram，命中越多分越高', () => {
  const query = '你觉得它的工程实现怎么样？'
  const u12 = relevanceScore(
    query,
    '职业是全栈开发，主要是前端开发工程师，业余做投研\n他的职业是全栈开发，业余做投研；既能做工程实现，也关注投资研究。',
    ['职业/开发', '投研'],
  )
  const u1 = relevanceScore(
    query,
    '会React和TypeScript\n会写 React 组件和 TypeScript；不做工程化脚手架。',
    ['编码/调试', 'React', 'TypeScript'],
  )
  assert.ok(u12 > u1)
  assert.ok(u1 > 0)
})

test('相关性匹配：空查询或无交集返回 0', () => {
  assert.equal(relevanceScore('', '任意文本'), 0)
  assert.equal(relevanceScore('zzzz', '任意文本'), 0)
  assert.equal(relevanceScore('hi', '有明确deadline才做完'), 0)
})
