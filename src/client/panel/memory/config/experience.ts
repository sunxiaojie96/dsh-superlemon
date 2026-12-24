/**
 * 经验：只有 Active / Expired 两个状态；面板展示阅读数与更新时间。
 * 正文按 rules/experience/02-文件格式.md：概览 / 经验 / 适用范围 / 限制 / 变更记录。
 */

import { Archive, Eye, LayoutList, ListChecks, Pin } from 'lucide-react'
import type { ModuleConfig, ModuleItem } from '../model/types.ts'
import { hasFlag } from '../model/types.ts'

const items: readonly ModuleItem[] = [
  {
    id: 'E1',
    title: '限流API要控并发加退避',
    subtitle: '被 429 打回时，先降到并发 2，再加指数退避',
    statusLabelKey: 'modules.status.active',
    statusTone: 'success',
    filter: 'active',
    flags: ['pinned'],
    tags: ['编码/API请求', '采集任务', '并发', '退避'],
    rowMeta: ['阅读 82'],
    metrics: [{ labelKey: 'modules.metric.views', value: '82', tone: 'info' }],
    views: 82,
    sections: [
      {
        name: '经验',
        role: 'lead',
        text: '被 429 打回时，先把并发降到 2，再加指数退避；比单纯重试有效。',
      },
      {
        name: '适用范围',
        text: '短连接、按请求计费的接口；采集任务和批量查询都适用。',
      },
      {
        name: '限制',
        text: '长连接、流式接口不适用，退避会让重连更糟。',
      },
      {
        name: '变更记录',
        collapsed: true,
        text: [
          '- 2026-10-26 建为 E1（Active）。',
          '- 2026-12-01 流式接口出现反例，补「限制」。',
        ].join('\n'),
      },
    ],
    filePath: 'experience/Active/E1-限流API要控并发加退避.md',
    updated: '2026-12-01',
  },
  {
    id: 'E4',
    title: '日期比较用UTC日号',
    subtitle: '按本地时区解析会把跨月边界算错一天',
    statusLabelKey: 'modules.status.active',
    statusTone: 'success',
    filter: 'active',
    tags: ['编码/调试', '日期', '时区'],
    rowMeta: ['阅读 54'],
    metrics: [{ labelKey: 'modules.metric.views', value: '54', tone: 'info' }],
    views: 54,
    sections: [
      {
        name: '经验',
        role: 'lead',
        text: '只比日期时，把 YYYY-MM-DD 换成 UTC 日号再相减；不要用本地时区解析。',
      },
      {
        name: '适用范围',
        text: 'due / next_review 这类只有日期、没有时刻的比较。',
      },
      {
        name: '限制',
        text: '需要具体时刻的场景不适用；跨时区展示仍要另算。',
      },
      {
        name: '变更记录',
        collapsed: true,
        text: [
          '- 2026-12-02 建为 E4（Active）。',
          '- 2026-12-03 补跨月用例。',
        ].join('\n'),
      },
    ],
    filePath: 'experience/Active/E4-日期比较用UTC日号.md',
    updated: '2026-12-03',
  },
  {
    id: 'E3',
    title: '写记忆前先读当天记录',
    subtitle: '先看 records 再落文件，避免同一件事写两条',
    statusLabelKey: 'modules.status.active',
    statusTone: 'success',
    filter: 'active',
    tags: ['工作区/记忆系统', 'records', '写入'],
    rowMeta: ['阅读 96'],
    metrics: [{ labelKey: 'modules.metric.views', value: '96', tone: 'info' }],
    views: 96,
    sections: [
      {
        name: '经验',
        role: 'lead',
        text: '写经验/知识/认知之前，先读当天的 records；已经记过的只补来源，不重复建条。',
      },
      {
        name: '适用范围',
        text: '三条记忆体系的所有写入动作。',
      },
      {
        name: '限制',
        text: 'records 当天还没建时先建；跨天补记要回到对应日期。',
      },
      {
        name: '变更记录',
        collapsed: true,
        text: '- 2026-12-01 建为 E3（Active）。',
      },
    ],
    filePath: 'experience/Active/E3-写记忆前先读当天记录.md',
    updated: '2026-12-02',
  },
  {
    id: 'E5',
    title: '抓取403先换UA再降频',
    subtitle: '多数是 UA 被拦；换完仍 403 再降频',
    statusLabelKey: 'modules.status.active',
    statusTone: 'success',
    filter: 'active',
    tags: ['编码/API请求', '抓取', '403'],
    rowMeta: ['阅读 41'],
    metrics: [{ labelKey: 'modules.metric.views', value: '41', tone: 'info' }],
    views: 41,
    sections: [
      {
        name: '经验',
        role: 'lead',
        text: '抓取返回 403 时，先换浏览器 UA；换完还 403 再降频，别一上来就加代理。',
      },
      {
        name: '适用范围',
        text: '公开页面抓取；需要登录态的接口不适用。',
      },
      {
        name: '限制',
        text: '东财公告页要 cookie，换 UA 没用；这条只对普通页面成立。',
      },
      {
        name: '变更记录',
        collapsed: true,
        text: [
          '- 2026-12-01 建为 E5（Active）。',
          '- 2026-12-03 补东财公告页的限制。',
        ].join('\n'),
      },
    ],
    filePath: 'experience/Active/E5-抓取403先换UA再降频.md',
    updated: '2026-12-03',
  },
  {
    id: 'E2',
    title: '先跑小样本再全量',
    subtitle: '全量前先跑 20 条，确认字段和分页再放开',
    statusLabelKey: 'modules.status.active',
    statusTone: 'success',
    filter: 'active',
    tags: ['编码/调试', '采集', '验证'],
    rowMeta: ['阅读 63'],
    metrics: [{ labelKey: 'modules.metric.views', value: '63', tone: 'info' }],
    views: 63,
    sections: [
      {
        name: '经验',
        role: 'lead',
        text: '采集脚本全量前先跑 20 条小样本，确认字段、分页和去重都对，再放开。',
      },
      {
        name: '适用范围',
        text: '所有批量采集和批量写入。',
      },
      {
        name: '限制',
        text: '小样本要覆盖边界（空值、跨页），不能只取前 20 条。',
      },
      {
        name: '变更记录',
        collapsed: true,
        text: [
          '- 2026-10-20 建为 E2（Active）。',
          '- 2026-11-30 公告采集先跑小样本，发现总数口径错。',
        ].join('\n'),
      },
    ],
    filePath: 'experience/Active/E2-先跑小样本再全量.md',
    updated: '2026-11-30',
  },
  {
    id: 'E6',
    title: '晨报固定在整点调度',
    subtitle: '整点并发高，早起跑反而容易晚',
    statusLabelKey: 'modules.status.expired',
    statusTone: 'muted',
    filter: 'expired',
    tags: ['运维/调度', 'brief', 'cron'],
    rowMeta: ['阅读 18'],
    metrics: [{ labelKey: 'modules.metric.views', value: '18', tone: 'info' }],
    views: 18,
    banner: {
      tone: 'muted',
      titleKey: 'experience.banner.expired',
      text: '2026-11-30 过期：调度已改并行，整点反而和别的任务撞车。',
    },
    sections: [
      {
        name: '经验',
        role: 'lead',
        text: '晨报固定整点跑，读的人好记。',
      },
      {
        name: '适用范围',
        text: '单任务串行调度的晨报。',
      },
      {
        name: '限制',
        text: '多任务并行时整点是最挤的时候，应该错峰。',
      },
      {
        name: '变更记录',
        collapsed: true,
        text: [
          '- 2026-11-10 建为 E6（Active）。',
          '- 2026-11-30 移入 Expired，原因：调度已改并行。',
        ].join('\n'),
      },
    ],
    filePath: 'experience/Expired/E6-晨报固定在整点调度.md',
    updated: '2026-11-30',
  },
]

function rank(item: ModuleItem): number {
  if (hasFlag(item, 'pinned')) return 0
  if (item.filter === 'expired') return 2
  return 1
}

export const experienceConfig: ModuleConfig = {
  items,
  introKey: 'intro.experience',
  editor: 'experience',
  stats: (items) => [
    { labelKey: 'experience.stats.active', hintKey: 'experience.stats.active.hint', value: String(items.filter((item) => item.filter === 'active').length), icon: ListChecks },
    { labelKey: 'experience.stats.views', hintKey: 'experience.stats.views.hint', value: String(items.reduce((sum, item) => sum + (item.views ?? 0), 0)), icon: Eye },
    { labelKey: 'experience.stats.expired', hintKey: 'experience.stats.expired.hint', value: String(items.filter((item) => item.filter === 'expired').length), icon: Archive },
  ],
  filterGroups: [
    {
      items: [
        { id: 'all', labelKey: 'modules.filter.all', icon: LayoutList, match: () => true },
        { id: 'pinned', labelKey: 'modules.filter.pinned', icon: Pin, match: (item) => hasFlag(item, 'pinned') },
        { id: 'active', labelKey: 'modules.filter.active', icon: ListChecks, match: (item) => item.filter === 'active' },
        { id: 'expired', labelKey: 'modules.filter.expired', icon: Archive, match: (item) => item.filter === 'expired' },
      ],
    },
  ],
  sort: (a, b) => rank(a) - rank(b) || b.updated.localeCompare(a.updated),
}
