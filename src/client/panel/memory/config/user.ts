/**
 * 用户认知：五个维度 + Hypotheses / Observed 流转 + Expired。
 *
 * 条目从 `catalog.modules.userCognition` 映射，这里只保留筛选、统计和排序。
 */

import { Activity, Archive, Eye, EyeOff, Fingerprint, Heart, LayoutList, Lightbulb, ListChecks, Shield, Star, Wrench } from 'lucide-react'
import type { ModuleConfig, ModuleItem } from '../model/types.ts'
import { hasFlag } from '../model/types.ts'

const DIMENSIONS = new Set(['capabilities', 'preferences', 'constraints', 'behavior', 'blindSpot'])

function rank(item: ModuleItem): number {
  if (hasFlag(item, 'rule')) return 1
  if (item.filter === 'expired') return 5
  if (item.filter === 'hypotheses') return 4
  if (item.filter === 'observed') return 3
  return 2
}

export const userConfig: ModuleConfig = {
  items: [],
  introKey: 'intro.user',
  editor: 'user',
  stats: (items) => [
    { labelKey: 'user.stats.confirmed', hintKey: 'user.stats.confirmed.hint', value: String(items.filter((item) => DIMENSIONS.has(item.filter)).length), icon: ListChecks },
    { labelKey: 'user.stats.observed', hintKey: 'user.stats.observed.hint', value: String(items.filter((item) => item.filter === 'observed').length), icon: Eye },
    { labelKey: 'user.stats.hypothesis', hintKey: 'user.stats.hypothesis.hint', value: String(items.filter((item) => item.filter === 'hypotheses').length), icon: Fingerprint },
    { labelKey: 'user.stats.rules', hintKey: 'user.stats.rules.hint', value: String(items.filter((item) => hasFlag(item, 'rule')).length), icon: Star },
  ],
  filterGroups: [
    {
      items: [{ id: 'all', labelKey: 'modules.filter.all', icon: LayoutList, match: () => true }],
    },
    {
      labelKey: 'user.group.about',
      items: [
        { id: 'capabilities', labelKey: 'user.filter.capabilities', icon: Wrench, match: (item) => item.filter === 'capabilities' },
        { id: 'preferences', labelKey: 'user.filter.preferences', icon: Heart, match: (item) => item.filter === 'preferences' },
        { id: 'constraints', labelKey: 'user.filter.constraints', icon: Shield, match: (item) => item.filter === 'constraints' },
        { id: 'behavior', labelKey: 'user.filter.behavior', icon: Activity, match: (item) => item.filter === 'behavior' },
        { id: 'blindSpot', labelKey: 'user.filter.blindSpot', icon: EyeOff, match: (item) => item.filter === 'blindSpot' },
      ],
    },
    {
      labelKey: 'user.group.flow',
      items: [
        { id: 'observed', labelKey: 'user.filter.observed', icon: Eye, match: (item) => item.filter === 'observed', dot: true },
        { id: 'hypotheses', labelKey: 'user.filter.hypotheses', icon: Lightbulb, match: (item) => item.filter === 'hypotheses' },
      ],
    },
    {
      labelKey: 'user.group.archive',
      items: [{ id: 'expired', labelKey: 'modules.filter.expired', icon: Archive, match: (item) => item.filter === 'expired' }],
    },
  ],
  sort: (a, b) => rank(a) - rank(b) || b.updated.localeCompare(a.updated),
}
