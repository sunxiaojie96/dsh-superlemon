/**
 * Open-loops 的纯数据换算：快照摘要 → 列表项、详情 → 带正文的记录。
 *
 * 组件和 hooks 只消费这里的结果，不直接碰 Remote 的 wire 形状。
 */

import type { LemonMemoryEntryDetail, LemonMemoryEntrySummary } from '../../../../shared/memory.ts'
import { isOpenLoopGroup } from '../../../../shared/open-loops.ts'
import type { OpenLoopGroup } from '../../../../shared/open-loops.ts'
import type { LoadedLoop, LoopListItem } from './types.ts'

/** 宿主一定给 group；退一步用 status（也是组别），再不行归到长期关注。 */
function groupOf(entry: { group?: OpenLoopGroup; status: string }): OpenLoopGroup {
  if (entry.group !== undefined) return entry.group
  return isOpenLoopGroup(entry.status) ? entry.status : 'N'
}

export function toListItem(summary: LemonMemoryEntrySummary): LoopListItem {
  return {
    id: summary.id,
    title: summary.title,
    group: groupOf(summary),
    ...(summary.reporter === undefined ? {} : { reporter: summary.reporter }),
    preview: summary.preview,
    ...(summary.priority === undefined ? {} : { priority: summary.priority }),
    ...(summary.due === undefined ? {} : { due: summary.due }),
    ...(summary.dueReason === undefined ? {} : { dueReason: summary.dueReason }),
    ...(summary.nextReview === undefined ? {} : { nextReview: summary.nextReview }),
    createTime: summary.createTime,
    updateTime: summary.updateTime,
    tags: summary.tags,
    path: summary.path,
    version: summary.version,
  }
}

export function toLoaded(detail: LemonMemoryEntryDetail): LoadedLoop {
  const summary = detail.meta.summary
  return {
    ...toListItem(detail),
    // 宿主把 summary 放在 meta 里；万一没有就退回预览句，保证编辑弹窗有初值。
    summary: typeof summary === 'string' ? summary : detail.preview,
    body: detail.body,
  }
}
