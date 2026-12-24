/**
 * Remote summary / detail → 面板的 ModuleItem。
 *
 * 列表只依赖 summary（宿主已经给了 preview、状态），
 * 详情按需 read 后再补 sections、废弃原因、最后核对。
 */

import type {
  LemonMemoryEntryDetail,
  LemonMemoryEntrySummary,
} from '../../../../shared/memory.ts'
import { USER_SECTION_ORDER } from '../../../../shared/user-cognition.ts'
import type { UserDimension, UserKind, UserStatus } from '../../../../shared/user-cognition.ts'
import { fill, shortDate } from '../../utils/format.ts'
import type { ModuleBanner, ModuleItem, ModuleMetric, ModuleSection } from './types.ts'

type Translate = (key: string) => string

const KNOWLEDGE_SECTIONS = [
  '概览',
  '机制和事实',
  '概念和原理',
  '关键特征',
  '适用条件',
  '局限性',
  '争议与未解决问题',
  '关联知识',
  '依据来源',
  '修改记录',
] as const

const EXPERIENCE_SECTIONS = ['概览', '经验', '适用范围', '限制', '变更记录'] as const

const USER_KIND_LABEL: Record<UserKind, string> = {
  fact: 'user.kind.fact',
  rule: 'user.kind.rule',
  pattern: 'user.kind.pattern',
}

const USER_DIMENSION_LABEL: Record<UserDimension, string> = {
  capabilities: 'user.filter.capabilities',
  preferences: 'user.filter.preferences',
  constraints: 'user.filter.constraints',
  behavior: 'user.filter.behavior',
  blind_spot: 'user.filter.blindSpot',
}

const USER_DIMENSION_FILTER: Record<UserDimension, string> = {
  capabilities: 'capabilities',
  preferences: 'preferences',
  constraints: 'constraints',
  behavior: 'behavior',
  blind_spot: 'blindSpot',
}

function userStatusMeta(status: UserStatus): {
  labelKey: string
  tone: ModuleItem['statusTone']
  filter: string | null
} {
  if (status === 'observed') {
    return { labelKey: 'modules.status.observed', tone: 'warning', filter: 'observed' }
  }
  if (status === 'hypothesis') {
    return { labelKey: 'modules.status.hypothesis', tone: 'info', filter: 'hypotheses' }
  }
  if (status === 'expired') {
    return { labelKey: 'modules.status.expired', tone: 'muted', filter: 'expired' }
  }
  return { labelKey: 'modules.status.confirmed', tone: 'default', filter: null }
}

function knowledgeStatus(status: string): { labelKey: string; tone: ModuleItem['statusTone']; filter: string } {
  if (status === 'expired') {
    return { labelKey: 'modules.status.expired', tone: 'muted', filter: 'expired' }
  }
  return { labelKey: 'modules.status.active', tone: 'success', filter: 'items' }
}

function experienceStatus(status: string): { labelKey: string; tone: ModuleItem['statusTone']; filter: string } {
  if (status === 'expired') {
    return { labelKey: 'modules.status.expired', tone: 'muted', filter: 'expired' }
  }
  return { labelKey: 'modules.status.active', tone: 'success', filter: 'active' }
}

function metaText(detail: LemonMemoryEntryDetail, key: string): string | undefined {
  const value = detail.meta[key]
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

function buildSections(
  detail: LemonMemoryEntryDetail,
  order: readonly string[],
  lead: string,
  log: string,
): ModuleSection[] {
  return order.flatMap((name) => {
    const text = detail.sections[name]
    if (text === undefined || text === '') return []
    return [
      {
        name,
        text,
        ...(name === lead ? { role: 'lead' as const } : {}),
        ...(name === log ? { collapsed: true } : {}),
      },
    ]
  })
}

export function knowledgeItem(summary: LemonMemoryEntrySummary, t: Translate): ModuleItem {
  const status = knowledgeStatus(summary.status)
  const views = summary.views ?? 0
  const metrics: ModuleMetric[] = [
    { labelKey: 'modules.metric.views', value: String(views), tone: 'info' },
    { labelKey: 'modules.metric.updated', value: shortDate(summary.updateTime) },
  ]

  return {
    id: summary.id,
    title: summary.title,
    subtitle: summary.preview || summary.title,
    statusLabelKey: status.labelKey,
    statusTone: status.tone,
    filter: status.filter,
    flags: summary.pinned ? ['pinned'] : [],
    tags: summary.tags,
    rowMeta: [`${t('modules.metric.views')} ${views}`],
    metrics,
    sections: [],
    filePath: summary.path,
    updated: summary.updateTime,
    version: summary.version,
    views,
    ...(summary.pinnedReason === undefined ? {} : { pinnedReason: summary.pinnedReason }),
    sources: summary.sources,
    editable: summary.status !== 'expired',
    deletable: true,
  }
}

export function experienceItem(summary: LemonMemoryEntrySummary, t: Translate): ModuleItem {
  const status = experienceStatus(summary.status)
  const views = summary.views ?? 0
  const metrics: ModuleMetric[] = [
    { labelKey: 'modules.metric.views', value: String(views), tone: 'info' },
    { labelKey: 'modules.metric.updated', value: shortDate(summary.updateTime) },
  ]

  return {
    id: summary.id,
    title: summary.title,
    subtitle: summary.preview || summary.title,
    statusLabelKey: status.labelKey,
    statusTone: status.tone,
    filter: status.filter,
    flags: summary.pinned ? ['pinned'] : [],
    tags: summary.tags,
    rowMeta: [`${t('modules.metric.views')} ${views}`],
    metrics,
    sections: [],
    filePath: summary.path,
    updated: summary.updateTime,
    version: summary.version,
    views,
    ...(summary.pinnedReason === undefined ? {} : { pinnedReason: summary.pinnedReason }),
    sources: summary.sources,
    editable: summary.status !== 'expired',
    deletable: true,
  }
}

export function withKnowledgeDetail(
  item: ModuleItem,
  detail: LemonMemoryEntryDetail,
  t: Translate,
): ModuleItem {
  let banner: ModuleBanner | undefined
  if (detail.status === 'expired') {
    const at = metaText(detail, 'expired_at')
    const reason = metaText(detail, 'expired_reason')
    banner = {
      tone: 'muted',
      titleKey: 'knowledge.banner.expired',
      text: [at, reason].filter((value): value is string => value !== undefined).join(' · '),
    }
  }
  const views = detail.views ?? item.views ?? 0

  return {
    ...item,
    title: detail.title,
    subtitle: detail.preview || detail.title,
    tags: detail.tags,
    sources: detail.sources,
    filePath: detail.path,
    updated: detail.updateTime,
    version: detail.version,
    views,
    metrics: [
      { labelKey: 'modules.metric.views', value: String(views), tone: 'info' },
      { labelKey: 'modules.metric.updated', value: shortDate(detail.updateTime) },
    ],
    rowMeta: [`${t('modules.metric.views')} ${views}`],
    sections: buildSections(detail, KNOWLEDGE_SECTIONS, '概览', '修改记录'),
    ...(banner === undefined ? {} : { banner }),
  }
}

export function withExperienceDetail(
  item: ModuleItem,
  detail: LemonMemoryEntryDetail,
  t: Translate,
): ModuleItem {
  let banner: ModuleBanner | undefined
  if (detail.status === 'expired') {
    const at = metaText(detail, 'expired_at')
    const reason = metaText(detail, 'expired_reason')
    const superseded = metaText(detail, 'superseded_by')
    banner = {
      tone: 'muted',
      titleKey: 'experience.banner.expired',
      text: [at, reason, superseded === undefined ? undefined : `被 ${superseded} 替代`]
        .filter((value): value is string => value !== undefined)
        .join(' · '),
    }
  }
  const views = detail.views ?? item.views ?? 0

  return {
    ...item,
    title: detail.title,
    subtitle: detail.preview || detail.title,
    tags: detail.tags,
    sources: detail.sources,
    filePath: detail.path,
    updated: detail.updateTime,
    version: detail.version,
    views,
    metrics: [
      { labelKey: 'modules.metric.views', value: String(views), tone: 'info' },
      { labelKey: 'modules.metric.updated', value: shortDate(detail.updateTime) },
    ],
    rowMeta: [`${t('modules.metric.views')} ${views}`],
    sections: buildSections(detail, EXPERIENCE_SECTIONS, '概览', '变更记录'),
    ...(banner === undefined ? {} : { banner }),
  }
}

export function userItem(summary: LemonMemoryEntrySummary, t: Translate): ModuleItem {
  const status = summary.userStatus ?? (summary.status as UserStatus)
  const kind = summary.kind ?? 'fact'
  const dimension = summary.dimension ?? 'behavior'
  const meta = userStatusMeta(status)
  const kindLabel = t(USER_KIND_LABEL[kind])
  const dimensionLabel = t(USER_DIMENSION_LABEL[dimension])
  const sourceCount = summary.sourceCount ?? 0
  const sourceDays = summary.sourceDays ?? 0
  const sourcesValue = fill(t('user.sourcesValue'), sourceCount, sourceDays)
  const metrics: ModuleMetric[] = [
    { labelKey: 'modules.metric.kind', value: kindLabel, tone: 'info' },
    { labelKey: 'modules.metric.dimension', value: dimensionLabel },
    {
      labelKey: 'modules.metric.sources',
      value: sourcesValue,
      ...(status === 'observed' ? { tone: 'warning' as const } : status === 'hypothesis' ? { tone: 'info' as const } : {}),
    },
  ]

  return {
    id: summary.id,
    title: summary.title,
    subtitle: summary.preview || summary.title,
    statusLabelKey: meta.labelKey,
    statusTone: meta.tone,
    filter: meta.filter ?? USER_DIMENSION_FILTER[dimension],
    flags: kind === 'rule' ? ['rule'] : [],
    tags: summary.tags,
    rowMeta: [kindLabel, sourcesValue],
    metrics,
    sections: [],
    filePath: summary.path,
    updated: summary.updateTime,
    version: summary.version,
    sourceCount,
    userKind: kind,
    dimension,
    sourceDays,
    editable: status !== 'expired',
    deletable: true,
  }
}

export function withUserDetail(
  item: ModuleItem,
  detail: LemonMemoryEntryDetail,
  t: Translate,
): ModuleItem {
  const kind = detail.kind ?? item.userKind ?? 'fact'
  const status = detail.userStatus ?? (detail.status as UserStatus)
  const sourceDays = detail.sourceDays ?? item.sourceDays ?? 0
  const sourceCount = detail.sourceCount ?? item.sourceCount ?? 0
  const lead = USER_SECTION_ORDER[kind][0] ?? '说明'

  let banner: ModuleBanner | undefined
  if (status === 'expired') {
    const at = metaText(detail, 'expired_at')
    const reason = metaText(detail, 'expired_reason')
    banner = {
      tone: 'muted',
      titleKey: 'user.banner.expired',
      text: [at, reason].filter((value): value is string => value !== undefined).join(' · '),
    }
  } else if (status === 'observed') {
    banner = {
      tone: 'warning',
      titleKey: 'user.banner.observed',
      text: fill(t('user.banner.observedText'), sourceDays),
    }
  } else if (status === 'hypothesis') {
    banner = {
      tone: 'info',
      titleKey: 'user.banner.hypothesis',
      text: fill(t('user.banner.hypothesisText'), sourceDays),
    }
  } else if (kind === 'rule') {
    banner = {
      tone: 'info',
      titleKey: 'user.banner.rule',
      text: t('user.banner.ruleText'),
    }
  }

  return {
    ...item,
    title: detail.title,
    subtitle: detail.preview || detail.title,
    tags: detail.tags,
    filePath: detail.path,
    updated: detail.updateTime,
    version: detail.version,
    sourceCount,
    userKind: kind,
    sourceDays,
    sections: buildSections(detail, USER_SECTION_ORDER[kind], lead, '变更记录'),
    ...(banner === undefined ? {} : { banner }),
  }
}
