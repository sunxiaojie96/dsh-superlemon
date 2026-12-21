/**
 * 知识：Items / Expired 两个状态，正负使用次数，负向到 3 必须处理。
 * 内容按 rules/knowledge/02-文件格式.md 的十一节顺序写。
 */

import { Archive, CircleAlert, CircleCheck, LayoutList, ListChecks, Pin, Star } from 'lucide-react'
import type { ModuleConfig, ModuleItem } from '../model/types.ts'
import { hasFlag } from '../model/types.ts'

const items: readonly ModuleItem[] = [
  {
    id: 'K1',
    title: '东财接口单次最多返回100条',
    subtitle: 'page_size 传 500 也只回 100；翻页要按 100 设',
    statusLabelKey: 'modules.status.active',
    statusTone: 'success',
    filter: 'items',
    flags: ['pinned'],
    tags: ['编码/API请求', 'AKShare', '东财', '分页'],
    rowMeta: ['正向 2', '负向 0'],
    metrics: [
      { labelKey: 'modules.metric.positive', value: '2', tone: 'success' },
      { labelKey: 'modules.metric.negative', value: '0' },
      { labelKey: 'modules.metric.views', value: '37' },
    ],
    sections: [
      {
        name: '机制和事实',
        role: 'lead',
        text: '东财公告接口的 page_size 参数最大只生效 100：传 500 也只返回 100 条，要按 100 翻页。',
      },
      {
        name: '适用条件',
        text: 'AKShare 1.12 及以上；公告列表接口；2026-11 实测。',
      },
      {
        name: '局限性',
        text: '只验证了公告列表，没验证逐笔成交；total 字段仍按实际总数返回，不能拿返回条数当总量。',
      },
      {
        name: '依据来源',
        text: [
          '- 2026-11-12 实测：page_size 传 500，东财接口只返回 100 条；记录 records/202611/2026-11-12.md。',
          '- 官方文档：AKShare 接口说明页，2026-11 版，没写上限。',
        ].join('\n'),
      },
      {
        name: '使用记录',
        text: '- 采集公告，按 K1 设 page_size=100 翻页，跑通。+1（来源为 records/202611/2026-11-13.md）',
      },
      {
        name: '修改记录',
        collapsed: true,
        text: '- 2026-11-12 建 K1。',
      },
    ],
    filePath: 'knowledge/Items/K1-东财接口单次最多返回100条.md',
    updated: '2026-11-12',
  },
  {
    id: 'K4',
    title: '微信模板消息一天最多1000条',
    subtitle: '按应用计额度；超过直接拒绝，不排队',
    statusLabelKey: 'modules.status.active',
    statusTone: 'success',
    filter: 'items',
    flags: ['attention'],
    tags: ['编码/API请求', '微信', '推送', '额度'],
    rowMeta: ['正向 2', '负向 3'],
    metrics: [
      { labelKey: 'modules.metric.positive', value: '2', tone: 'success' },
      { labelKey: 'modules.metric.negative', value: '3', tone: 'danger' },
      { labelKey: 'modules.metric.views', value: '48' },
    ],
    banner: {
      tone: 'danger',
      titleKey: 'knowledge.banner.attention',
      text: '下一次 Worker 运行必须处理：改适用范围或移入 Expired，不能挂着。',
    },
    sections: [
      {
        name: '机制和事实',
        role: 'lead',
        text: '微信模板消息按应用计额度，一天 1000 条；超过直接拒绝，不排队，也不会自动补发。',
      },
      {
        name: '适用条件',
        text: '服务号模板消息；2026-11 之前的额度规则。',
      },
      {
        name: '局限性',
        text: '2026-12 起改成按用户订阅次数计，旧结论只在老应用上成立；新应用不能按 1000 条排期。',
      },
      {
        name: '依据来源',
        text: '- 2026-11-18 压测：第 1001 条返回 45009；记录 records/202611/2026-11-18.md。',
      },
      {
        name: '使用记录',
        text: [
          '- 按 1000 条估算推送量，第 1001 条被拒。−1（来源为 records/202611/2026-11-25.md）',
          '- 12 月又按旧额度估，实际只能发 200 条。−1（来源为 records/202612/2026-12-01.md）',
          '- 第三次仍按 1000 条排期，失败。−1（来源为 records/202612/2026-12-02.md）',
        ].join('\n'),
      },
      {
        name: '修改记录',
        collapsed: true,
        text: '- 2026-11-18 建 K4。\n- 2026-12-02 负向到 3 次，标记待处理。',
      },
    ],
    filePath: 'knowledge/Items/K4-微信模板消息一天最多1000条.md',
    updated: '2026-12-02',
  },
  {
    id: 'K2',
    title: '复权价要用 adj_factor 还原',
    subtitle: '接口 close 是不复权价；除权日因子变了，缓存要失效',
    statusLabelKey: 'modules.status.active',
    statusTone: 'success',
    filter: 'items',
    tags: ['市场与行业/数据', '复权', 'adj_factor'],
    rowMeta: ['正向 5', '负向 1'],
    metrics: [
      { labelKey: 'modules.metric.positive', value: '5', tone: 'success' },
      { labelKey: 'modules.metric.negative', value: '1', tone: 'warning' },
      { labelKey: 'modules.metric.views', value: '64' },
    ],
    sections: [
      {
        name: '机制和事实',
        role: 'lead',
        text: '东财的复权价要用前复权因子 adj_factor 自己还原；接口给的 close 是不复权价。',
      },
      {
        name: '适用条件',
        text: '日线、周线都适用；adj_factor 缺失时不能用 0 代替。',
      },
      {
        name: '局限性',
        text: '除权当天因子会变，历史缓存要跟着失效；分钟线没有对应因子。',
      },
      {
        name: '依据来源',
        text: '- 2026-11-10 对比 3 只除权股，按因子还原后和行情软件一致；记录 records/202611/2026-11-10.md。',
      },
      {
        name: '使用记录',
        text: [
          '- 复权价计算，按 K2 还原，跑通。+1（来源为 records/202611/2026-11-15.md）',
          '- 用在分钟线上，没找到分钟级因子，失败。−1（来源为 records/202611/2026-11-20.md）',
        ].join('\n'),
      },
      {
        name: '修改记录',
        collapsed: true,
        text: '- 2026-11-10 建 K2。',
      },
    ],
    filePath: 'knowledge/Items/K2-复权价要用-adj_factor-还原.md',
    updated: '2026-11-20',
  },
  {
    id: 'K3',
    title: 'Slot 贡献随声明自动回收',
    subtitle: 'inject 撤掉贡献就没了；重新声明会再跑一次注册',
    statusLabelKey: 'modules.status.active',
    statusTone: 'success',
    filter: 'items',
    tags: ['编码/插件', 'DSH', 'slot'],
    rowMeta: ['正向 3', '负向 0'],
    metrics: [
      { labelKey: 'modules.metric.positive', value: '3', tone: 'success' },
      { labelKey: 'modules.metric.negative', value: '0' },
      { labelKey: 'modules.metric.views', value: '21' },
    ],
    sections: [
      {
        name: '机制和事实',
        role: 'lead',
        text: 'ctx.slots.inject 注册的贡献跟着声明走：声明撤掉，贡献自动移除；重新声明会再跑一次注册。',
      },
      {
        name: '适用条件',
        text: 'DSH 0.2.2-rc.5；slots / locale 服务可用时。',
      },
      {
        name: '局限性',
        text: '只覆盖 UI 贡献；服务注册仍要自己管 disposer。',
      },
      {
        name: '依据来源',
        text: '- 2026-12-02 实测：注释掉 inject 后侧边栏入口消失，恢复后重新出现；记录 records/202612/2026-12-02.md。',
      },
      {
        name: '使用记录',
        text: '- 写记忆面板时按 K3 用 inject，热更新后入口正常。+1（来源为 records/202612/2026-12-03.md）',
      },
      {
        name: '修改记录',
        collapsed: true,
        text: '- 2026-12-02 建 K3。',
      },
    ],
    filePath: 'knowledge/Items/K3-Slot-贡献随声明自动回收.md',
    updated: '2026-12-02',
  },
  {
    id: 'K6',
    title: 'A股年报披露截止4月30日',
    subtitle: '一季报同日截止；延期要单独看公告',
    statusLabelKey: 'modules.status.active',
    statusTone: 'success',
    filter: 'items',
    flags: ['pinned'],
    tags: ['市场与行业/财报', 'A股', '披露'],
    rowMeta: ['正向 4', '负向 0'],
    metrics: [
      { labelKey: 'modules.metric.positive', value: '4', tone: 'success' },
      { labelKey: 'modules.metric.negative', value: '0' },
      { labelKey: 'modules.metric.views', value: '29' },
    ],
    sections: [
      {
        name: '机制和事实',
        role: 'lead',
        text: 'A 股年报法定披露截止日是次年 4 月 30 日；一季报同日截止。',
      },
      {
        name: '适用条件',
        text: '沪深两市；北交所同样适用。',
      },
      {
        name: '局限性',
        text: '特殊情况可申请延期，延期公告要单独看，不能按 4-30 一刀切。',
      },
      {
        name: '依据来源',
        text: '- 公开规则：《上市公司信息披露管理办法》，2025 修订版。',
      },
      {
        name: '使用记录',
        text: '- 排 4 月财报提醒，按 4-30 设截止，符合。+1（来源为 records/202604/2026-04-28.md）',
      },
      {
        name: '修改记录',
        collapsed: true,
        text: '- 2026-04-20 建 K6。\n- 2026-11-28 置顶：每次排期都要先看。',
      },
    ],
    filePath: 'knowledge/Items/K6-A股年报披露截止4月30日.md',
    updated: '2026-11-28',
  },
  {
    id: 'K5',
    title: '3003端口支持HTTP/2',
    subtitle: '明文端口只到 HTTP/1.1；并发上不去',
    statusLabelKey: 'modules.status.expired',
    statusTone: 'muted',
    filter: 'expired',
    tags: ['编码/网络', 'HTTP2', 'port'],
    rowMeta: ['正向 1', '负向 2'],
    metrics: [
      { labelKey: 'modules.metric.positive', value: '1' },
      { labelKey: 'modules.metric.negative', value: '2', tone: 'danger' },
      { labelKey: 'modules.metric.views', value: '12' },
    ],
    banner: {
      tone: 'muted',
      titleKey: 'knowledge.banner.expired',
      text: '2026-12-20 废弃：接口下线，整条事实不再成立。',
    },
    sections: [
      {
        name: '机制和事实',
        role: 'lead',
        text: '3003 端口走明文 HTTP/1.1，不支持 HTTP/2；压测时并发上不去。',
      },
      {
        name: '适用条件',
        text: '2026-10 之前的 App 直连方案。',
      },
      {
        name: '局限性',
        text: '只在 staging 验证过，生产没有对照。',
      },
      {
        name: '依据来源',
        text: '- 2026-10-15 curl --http2 返回降级；记录 records/202610/2026-10-15.md。',
      },
      {
        name: '修改记录',
        collapsed: true,
        text: '- 2026-10-15 建 K5。\n- 2026-12-20 移入 Expired，原因：接口下线。',
      },
    ],
    filePath: 'knowledge/Expired/K5-3003端口支持HTTP2.md',
    updated: '2026-12-20',
  },
]

function rank(item: ModuleItem): number {
  if (hasFlag(item, 'pinned')) return 0
  if (hasFlag(item, 'attention')) return 1
  if (item.filter === 'expired') return 3
  return 2
}

export const knowledgeConfig: ModuleConfig = {
  items,
  introKey: 'intro.knowledge',
  editor: 'knowledge',
  stats: (items) => [
    { labelKey: 'knowledge.stats.active', hintKey: 'knowledge.stats.active.hint', value: String(items.filter((item) => item.filter === 'items').length), icon: ListChecks },
    { labelKey: 'knowledge.stats.pinned', hintKey: 'knowledge.stats.pinned.hint', value: String(items.filter((item) => hasFlag(item, 'pinned')).length), icon: Star },
    { labelKey: 'knowledge.stats.attention', hintKey: 'knowledge.stats.attention.hint', value: String(items.filter((item) => hasFlag(item, 'attention')).length), icon: CircleAlert },
    { labelKey: 'knowledge.stats.expired', hintKey: 'knowledge.stats.expired.hint', value: String(items.filter((item) => item.filter === 'expired').length), icon: Archive },
  ],
  filterGroups: [
    {
      items: [
        { id: 'all', labelKey: 'modules.filter.all', icon: LayoutList, match: () => true },
        { id: 'pinned', labelKey: 'modules.filter.pinned', icon: Pin, match: (item) => hasFlag(item, 'pinned') },
        { id: 'attention', labelKey: 'knowledge.filter.attention', icon: CircleAlert, match: (item) => hasFlag(item, 'attention'), dot: true, dotTone: 'danger' },
        { id: 'items', labelKey: 'modules.filter.active', icon: CircleCheck, match: (item) => item.filter === 'items' },
        { id: 'expired', labelKey: 'modules.filter.expired', icon: Archive, match: (item) => item.filter === 'expired' },
      ],
    },
  ],
  sort: (a, b) => rank(a) - rank(b) || b.updated.localeCompare(a.updated),
}
