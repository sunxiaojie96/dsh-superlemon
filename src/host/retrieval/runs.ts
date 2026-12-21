/** 最近的检索运行记录；只驻留内存，给客户端展示抽词/拆词状态用。 */

import { randomUUID } from 'node:crypto'
import type { LemonRetrievalRun } from '../../shared/retrieval.ts'

const MAX_RUNS = 50

let runs: LemonRetrievalRun[] = []

export function startRetrievalRun(
  sessionId: string,
  turn: number,
  query: string,
  mode: 'model' | 'lexical',
  timeoutMs?: number,
): LemonRetrievalRun {
  const run: LemonRetrievalRun = {
    id: randomUUID(),
    sessionId,
    turn,
    query,
    mode,
    startedAt: Date.now(),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  }
  runs = [...runs.slice(-(MAX_RUNS - 1)), run]
  return run
}

export function finishRetrievalRun(
  id: string,
  patch: Partial<Omit<LemonRetrievalRun, 'id' | 'sessionId' | 'startedAt' | 'finishedAt'>>,
): void {
  const index = runs.findIndex((run) => run.id === id)
  const run = runs[index]
  if (run === undefined) return
  runs = runs.map((item, current) =>
    current === index ? { ...run, ...patch, finishedAt: Date.now() } : item,
  )
}

export function getRetrievalRun(): LemonRetrievalRun | null {
  return runs[runs.length - 1] ?? null
}

export function listRetrievalRuns(): LemonRetrievalRun[] {
  return runs
}
