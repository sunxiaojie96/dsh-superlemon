/** 追加当天日记录；工具和 close 共用。 */

import { ConflictError, NotFoundError } from '../file-base/errors.ts'
import { RecordsStore } from '../memory/records.ts'
import type { RecordMutationResult } from '../memory/records.ts'
import { localDate } from '../memory/validation.ts'

export interface DailyRecordInput {
  title: string
  body: string
  date?: string | undefined
  at?: string | undefined
}

export interface DailyRecordResult {
  date: string
  result: RecordMutationResult
}

/** 没有当天文件时先建再追加；返回实际日期和写入结果。 */
export async function appendDailyRecord(
  root: string,
  input: DailyRecordInput,
): Promise<DailyRecordResult> {
  const date = input.date ?? localDate(new Date())
  const store = new RecordsStore(root)
  const append = (): Promise<RecordMutationResult> =>
    store.append({
      date,
      topic: input.title,
      body: input.body,
      ...(input.at === undefined ? {} : { at: input.at }),
    })

  let result: RecordMutationResult
  try {
    result = await append()
  } catch (error) {
    if (!(error instanceof NotFoundError)) throw error
    const summary =
      input.body
        .split('\n')
        .map((line) => line.trim())
        .find((line) => line !== '') ?? input.title
    try {
      await store.create({
        date,
        title: date,
        summary: summary.slice(0, 120),
        tags: ['日记录'],
      })
    } catch (createError) {
      if (!(createError instanceof ConflictError)) throw createError
    }
    result = await append()
  }

  return { date, result }
}
