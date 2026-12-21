/**
 * 知识 / 经验 / 用户认知三个模块共用的数据模型。
 *
 * 三套规则的正文骨架不同，但「列表要什么、详情要什么」是同构的：
 * 状态 + 两三个计数 + 按固定小节写的正文。
 * 所以用一份结构描述，渲染交给 MemoryModuleView。
 */

import type { LucideIcon } from 'lucide-react'
import type { UserDimension, UserKind } from '../../../../shared/user-cognition.ts'

export type Tone = 'default' | 'muted' | 'info' | 'success' | 'warning' | 'danger'

/** 详情顶部的一个指标格。 */
export interface ModuleMetric {
  labelKey: string
  value: string
  tone?: Tone
}

/** 正文小节；role 决定视觉权重，collapsed 用于追加型的日志节。 */
export interface ModuleSection {
  name: string
  text: string
  role?: 'lead' | 'note'
  collapsed?: boolean
}

export interface ModuleBanner {
  tone: Tone
  titleKey: string
  text: string
}

/** 经验只有正常/废弃，没有进度；保留 Banner 给废弃说明。 */
export interface ModuleItem {
  id: string
  title: string
  subtitle: string
  statusLabelKey: string
  statusTone: Tone
  /** 左栏筛选的主桶 id。 */
  filter: string
  /** 额外命中条件：pinned / attention / rule / base 等。 */
  flags?: readonly string[]
  tags: readonly string[]
  /** 列表第三行的紧凑信息，比如「正向 2 · 负向 0」。 */
  rowMeta?: readonly string[]
  metrics: readonly ModuleMetric[]
  banner?: ModuleBanner
  sections: readonly ModuleSection[]
  filePath: string
  updated: string
  /** 远端条目的当前版本，写回时带上去做并发校验。 */
  version?: string
  /** 远端计数；mock 数据可以不写。 */
  counts?: {
    positive: number
    negative: number
  }
  /** 顶部置顶原因，有就显示一行。 */
  pinnedReason?: string
  /** 来源列表；经验正文没有来源节，用它补一行。 */
  sources?: readonly string[]
  /** 用户认知的 kind / 维度 / 来源天数；其它模块没有。 */
  userKind?: UserKind
  dimension?: UserDimension
  sourceDays?: number
  /** 支持在详情里打开编辑弹窗。 */
  editable?: boolean
  /** 默认 true；用户认知这类不硬删除的条目显式写 false。 */
  deletable?: boolean
}

export interface ModuleStat {
  labelKey: string
  /** 副标题说明这个数字数的是什么；不传就不显示。 */
  hintKey?: string
  value: string
  icon: LucideIcon
}

export interface ModuleFilter {
  id: string
  labelKey: string
  icon?: LucideIcon
  /** 不写就按 item.filter === id 匹配。 */
  match?: (item: ModuleItem) => boolean
  /** 左栏是否显示提醒点。 */
  dot?: boolean
  /** 提醒点的颜色，默认 warning。 */
  dotTone?: Tone
}

export interface ModuleFilterGroup {
  labelKey?: string
  items: readonly ModuleFilter[]
}

export interface ModuleConfig {
  /** tab 内容顶部的一句作用说明。 */
  introKey: string
  /** 有值时，详情里的「编辑」打开统一弹窗。 */
  editor?: 'knowledge' | 'experience' | 'user'
  /** 指标按当前数据实时算，删条目后计数会跟着变。 */
  stats: (items: readonly ModuleItem[]) => readonly ModuleStat[]
  filterGroups: readonly ModuleFilterGroup[]
  items: readonly ModuleItem[]
  /** 「全部」视图的排序。 */
  sort: (a: ModuleItem, b: ModuleItem) => number
}

export function hasFlag(item: ModuleItem, flag: string): boolean {
  return item.flags !== undefined && item.flags.includes(flag)
}
