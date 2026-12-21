import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_THRESHOLD,
  scoreLoop,
  scoreParts,
  type OpenLoopScoreFacts,
} from '../src/shared/open-loops-scoring.ts'

const today = '2026-12-04'

function facts(patch: Partial<OpenLoopScoreFacts>): OpenLoopScoreFacts {
  return {
    id: 'OL-0001',
    group: 'C',
    updateTime: today,
    ...patch,
  }
}

test('W 低优先级、没有日期也能过首轮阈值', () => {
  const item = facts({ group: 'W', priority: '低' })
  assert.equal(scoreLoop(item, today), 28)
  assert.ok(scoreLoop(item, today) >= DEFAULT_THRESHOLD)
})

test('高优先级单独让 A/C 过线，B/D 仍需要日期', () => {
  assert.equal(scoreLoop(facts({ group: 'A', priority: '高' }), today), 28)
  assert.equal(scoreLoop(facts({ group: 'C', priority: '高' }), today), 25)
  assert.equal(scoreLoop(facts({ group: 'B', priority: '高' }), today), 23)
  assert.equal(scoreLoop(facts({ group: 'D', priority: '高' }), today), 22)
})

test('due 按天数平滑衰减，不再在 3/7 天跳变', () => {
  const inThreeDays = facts({ group: 'C', priority: '中', due: '2026-12-07' })
  const inFourDays = facts({ group: 'C', priority: '中', due: '2026-12-08' })
  assert.deepEqual(scoreParts(inThreeDays, today), [
    { key: 'base', value: 5 },
    { key: 'due', value: 28 },
    { key: 'priority', value: 10 },
  ])
  assert.equal(scoreLoop(inThreeDays, today), 43)
  assert.equal(scoreLoop(inFourDays, today), 39)
})

test('due 和 next_review 同时紧迫时只取较高的一项', () => {
  const item = facts({ group: 'A', priority: '高', due: today, nextReview: today })
  assert.equal(scoreLoop(item, today), 68)
  assert.deepEqual(scoreParts(item, today), [
    { key: 'base', value: 8 },
    { key: 'due', value: 40 },
    { key: 'priority', value: 20 },
  ])
})

test('过期 due 缓慢增长并封顶 60', () => {
  const item = facts({ group: 'A', priority: '高', due: '2026-11-04' })
  assert.deepEqual(
    scoreParts(item, today).find((part) => part.key === 'due'),
    { key: 'due', value: 60 },
  )
  assert.equal(scoreLoop(item, today), 88)
})

test('next_review 在 3 天内是平滑的小额加分', () => {
  assert.equal(scoreLoop(facts({ group: 'C', priority: '高', nextReview: '2026-12-07' }), today), 36)
  assert.equal(scoreLoop(facts({ group: 'C', priority: '高', nextReview: '2026-12-08' }), today), 33)
})

test('N 组固定 0 分', () => {
  assert.equal(scoreLoop(facts({ group: 'N', priority: '高', due: today }), today), 0)
})

test('陈旧加分最多 5 分', () => {
  const item = facts({ group: 'C', priority: '低', updateTime: '2026-11-01' })
  assert.deepEqual(
    scoreParts(item, today).find((part) => part.key === 'stale'),
    { key: 'stale', value: 5 },
  )
})
