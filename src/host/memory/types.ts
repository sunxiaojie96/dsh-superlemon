/** memory 业务层共享类型。 */

export interface DocumentView {
  path: string
  meta: Record<string, unknown>
  body: string
  version: string
}

export interface MutationResult {
  path: string
  version: string | null
  changed: boolean
  created?: boolean
}

export interface FieldErrorData {
  field: string
  message: string
}

export interface EntrySummaryBase {
  id: string
  title: string
  status: string
  tags: string[]
  sources: string[]
  path: string
  version: string
  createTime: string
  updateTime: string
  pinned: boolean
  pinnedReason?: string
  preview: string
}

export interface EntryViewBase extends EntrySummaryBase {
  meta: Record<string, unknown>
  sections: Record<string, string>
  body: string
}
