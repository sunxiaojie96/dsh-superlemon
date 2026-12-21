/** Open-loops 数据模型：一条未决条目对应记忆库 open-loops 目录下的一个 Markdown 文件。 */

import type { OpenLoopGroup, OpenLoopPriority } from '../../../../shared/open-loops.ts'

/** 七个组：N 是长期关注，不算未决条目。组别和优先级以共享契约为准，避免和宿主漂移。 */
export type LoopGroup = OpenLoopGroup

/** 重要性；不表示紧急，紧急由 due 表达。 */
export type LoopPriority = OpenLoopPriority

/** 正文按 `## 节名` 切开后的一节。 */
export interface LoopSectionData {
  name: string
  text: string
}

/**
 * 打分、排序、日期徽标和列表行只需要这些字段。
 *
 * 字段缺失表示文件里没写这一行，不要用空串或 undefined 占位，交给渲染层判断。
 */
export interface LoopFacts {
  id: string
  title: string
  group: LoopGroup
  reporter?: string
  /** 列表第二行：宿主按组取的预览句；N 组直接用 summary。 */
  preview: string
  priority?: LoopPriority
  due?: string
  dueReason?: string
  nextReview?: string
  createTime: string
  updateTime: string
  tags: readonly string[]
}

/** 快照里的摘要：列表和打分够用，详情按 path 懒加载。 */
export interface LoopListItem extends LoopFacts {
  path: string
  version: string
}

/** 读完详情：多了正文、文件头摘要，以及写回需要的 path/version。 */
export interface LoadedLoop extends LoopFacts {
  /** 文件头里的 summary；列表第二行的 preview 是宿主按组算的，不是它。 */
  summary: string
  body: string
  path: string
  version: string
}

/** 左栏的分组筛选，'all' 表示不筛。 */
export type LoopFilter = LoopGroup | 'all'

/** 列表的排序方式；默认按分数，「最该看」的顺序就是分数序。 */
export type LoopSort = 'review' | 'due' | 'score' | 'updated'
