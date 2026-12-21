/**
 * open-loops 七组的文件格式定义。
 *
 * 这里只放「文件长什么样」的纯数据：目录、字段要求、正文节、日志节和预览节。
 * 客户端文案、评分、排序策略不放在这里，避免文件格式和界面策略混在一起。
 */

export type OpenLoopGroup = 'N' | 'A' | 'B' | 'C' | 'D' | 'W' | 'S'

export type OpenLoopPriority = '高' | '中' | '低'

export const OPEN_LOOP_GROUPS: readonly OpenLoopGroup[] = ['W', 'A', 'C', 'B', 'D', 'S', 'N']

export interface OpenLoopGroupSpec {
  code: OpenLoopGroup
  folder: string
  sections: readonly string[]
  logSection: string
  /** null 表示列表预览直接用 summary。 */
  previewSection: string | null
  priorityRequired: boolean
  dueAllowed: boolean
  nextReviewAllowed: boolean
  nextReviewRequired: boolean
  reporterAllowed: boolean
  reporterRequired: boolean
  /** S 的 due 是历史，next_review 可以晚于它。 */
  nextReviewAfterDue: boolean
  overdueAllowed: boolean
}

export const OPEN_LOOP_SPECS: Record<OpenLoopGroup, OpenLoopGroupSpec> = {
  N: {
    code: 'N',
    folder: 'N-当前关注',
    sections: ['终极目标', '当前状态', '当前问题', '下一步计划', '修改记录'],
    logSection: '修改记录',
    previewSection: null,
    priorityRequired: false,
    dueAllowed: false,
    nextReviewAllowed: true,
    nextReviewRequired: false,
    reporterAllowed: false,
    reporterRequired: false,
    nextReviewAfterDue: false,
    overdueAllowed: false,
  },
  A: {
    code: 'A',
    folder: 'A-等待决策',
    sections: ['决定事项', '背景信息', '可选方案', '解决思路', '完成条件', '失效条件', '变动记录'],
    logSection: '变动记录',
    previewSection: '决定事项',
    priorityRequired: true,
    dueAllowed: true,
    nextReviewAllowed: true,
    nextReviewRequired: true,
    reporterAllowed: false,
    reporterRequired: false,
    nextReviewAfterDue: false,
    overdueAllowed: true,
  },
  B: {
    code: 'B',
    folder: 'B-等外部',
    sections: ['等待原因', '触发条件', '条件成熟建议执行方法', '变动记录'],
    logSection: '变动记录',
    previewSection: '等待原因',
    priorityRequired: true,
    dueAllowed: true,
    nextReviewAllowed: true,
    nextReviewRequired: false,
    reporterAllowed: false,
    reporterRequired: false,
    nextReviewAfterDue: false,
    overdueAllowed: true,
  },
  C: {
    code: 'C',
    folder: 'C-我的活',
    sections: ['任务', '背景', '下一步', '完成条件', '卡点', '变动记录'],
    logSection: '变动记录',
    previewSection: '下一步',
    priorityRequired: true,
    dueAllowed: true,
    nextReviewAllowed: true,
    nextReviewRequired: false,
    reporterAllowed: false,
    reporterRequired: false,
    nextReviewAfterDue: false,
    overdueAllowed: true,
  },
  D: {
    code: 'D',
    folder: 'D-信息缺口',
    sections: ['缺口信息', '影响范围', '修改记录'],
    logSection: '修改记录',
    previewSection: '缺口信息',
    priorityRequired: true,
    dueAllowed: true,
    nextReviewAllowed: true,
    nextReviewRequired: false,
    reporterAllowed: false,
    reporterRequired: false,
    nextReviewAfterDue: false,
    overdueAllowed: true,
  },
  W: {
    code: 'W',
    folder: 'W-Worker上报',
    sections: ['卡住的事', '证据', '需求', '影响', '变动记录'],
    logSection: '变动记录',
    previewSection: '需求',
    priorityRequired: true,
    dueAllowed: true,
    nextReviewAllowed: true,
    nextReviewRequired: false,
    reporterAllowed: true,
    reporterRequired: true,
    nextReviewAfterDue: false,
    overdueAllowed: true,
  },
  S: {
    code: 'S',
    folder: 'S-已搁置',
    sections: ['事项', '搁置原因', '重启条件', '变动记录'],
    logSection: '变动记录',
    previewSection: '事项',
    priorityRequired: true,
    dueAllowed: true,
    nextReviewAllowed: true,
    nextReviewRequired: false,
    reporterAllowed: false,
    reporterRequired: false,
    nextReviewAfterDue: true,
    overdueAllowed: false,
  },
}

export function isOpenLoopGroup(value: unknown): value is OpenLoopGroup {
  return typeof value === 'string' && value in OPEN_LOOP_SPECS
}
