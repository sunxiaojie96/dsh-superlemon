import type {
  LemonMemorySearchInput,
  LemonMemorySearchResult,
} from '../../../shared/memory.ts'

export type PanelSearchFn = (
  input: LemonMemorySearchInput,
) => Promise<LemonMemorySearchResult>

export interface PanelSearchState {
  /** null 表示尚未拿到当前查询的命中；空数组表示确实没有命中或搜索失败。 */
  hitIds: readonly string[] | null
  loading: boolean
  error: string | null
  retry: () => void
}

/**
 * 按宿主给出的相关度顺序取回当前快照里仍可见的条目。
 *
 * accept 只做左栏范围过滤（状态、月份、分组等），不能重新排序；
 * 快照里已经没有的命中直接跳过，避免宿主索引与面板短暂不同步时显示幽灵条目。
 */
export function selectRankedItems<T>(
  items: readonly T[],
  hitIds: readonly string[] | null,
  getId: (item: T) => string,
  accept?: (item: T) => boolean,
): T[] {
  if (hitIds === null) return []
  const byId = new Map<string, T>()
  for (const item of items) {
    const id = getId(item)
    if (!byId.has(id)) byId.set(id, item)
  }
  const selected: T[] = []
  for (const id of hitIds) {
    const item = byId.get(id)
    if (item === undefined) continue
    if (accept !== undefined && !accept(item)) continue
    selected.push(item)
  }
  return selected
}
