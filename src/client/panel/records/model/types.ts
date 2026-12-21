/** 日记录：一天一个文件，标题 + 摘要 + 若干条 HH:MM 记录。 */

export interface RecordEntry {
  time: string
  title: string
  body: string
}

export interface DayRecord {
  date: string
  title: string
  summary: string
  tags: readonly string[]
  sessions: readonly string[]
  entries: readonly RecordEntry[]
}

/** 快照里的日记录摘要；详情按 path 懒加载。 */
export interface RecordListItem {
  date: string
  title: string
  summary: string
  tags: readonly string[]
  sessions: readonly string[]
  entryCount: number
  path: string
  version: string
}

/** 读完详情后的日记录，带上写回需要的 path/version。 */
export interface LoadedRecord extends DayRecord {
  path: string
  version: string
  entryCount: number
}
