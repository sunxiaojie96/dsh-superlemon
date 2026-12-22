import test from 'node:test'
import assert from 'node:assert/strict'

import { toolNamesForMode } from '../src/host/agent/tool-mode.ts'

test('工具档位逐级收窄', () => {
  assert.equal(toolNamesForMode('off').size, 0)
  assert.deepEqual([...toolNamesForMode('read')].sort(), [
    'lemon_memory_get',
    'lemon_memory_list',
    'lemon_memory_search',
    'lemon_open_loops_focus',
  ])
  assert.deepEqual([...toolNamesForMode('write')].sort(), [
    'lemon_memory_create',
    'lemon_memory_expire',
    'lemon_memory_get',
    'lemon_memory_list',
    'lemon_memory_record',
    'lemon_memory_search',
    'lemon_memory_update',
    'lemon_open_loops_create',
    'lemon_open_loops_focus',
    'lemon_open_loops_move',
    'lemon_open_loops_review',
    'lemon_open_loops_update',
  ])
  const full = [...toolNamesForMode('full')].sort()
  assert.ok(full.includes('lemon_memory_remove'))
  assert.ok(full.includes('lemon_open_loops_remove'))
  assert.ok(full.includes('lemon_open_loops_close'))
  assert.equal(full.length, 15)
})
