/** 关系运行图的文案。 */

export const relationZh: Record<string, string> = {
  'tabs.relation': '关系运行图',

  'rel.title': '关系运行图',
  'rel.count': '{nodes} 个节点 · {edges} 条连线',
  'rel.problem': '{n} 处关系异常',
  'rel.warning': '{n} 处提醒',
  'rel.healthy': '关系正常',
  'rel.refresh': '刷新',
  'rel.loading': '正在读取任务关系…',
  'rel.error': '读取失败',
  'rel.retry': '重试',
  'rel.empty': '还没有 Worker 或 Job',
  'rel.emptyHint': '先建一个脚本任务或 Worker，再回来看它们之间的触发关系。',
  'rel.more': '还有 {n} 处…',
  'rel.running': '运行中',
  'rel.disabled': '已停用',
  'rel.clear': '取消选中',
  'rel.openSchedule': '到时间轴查看',
  'rel.openWorker': '打开 Worker',
  'rel.openJob': '打开脚本任务',

  'rel.legend.relation': '触发关系',
  'rel.legend.problem': '异常',
  'rel.legend.back': '回边 / 自环',
  'rel.legend.live': '正在触发',

  'rel.orphans': '未连线 {n} 个',

  'rel.workspace': '工作区',
  'rel.trigger': '触发',
  'rel.state': '状态',
  'rel.next': '下次',
  'rel.last': '上次',
  'rel.zoomIn': '放大',
  'rel.zoomOut': '缩小',
  'rel.resetView': '重置视图',
  'rel.node.job': 'Job',
  'rel.node.worker': 'Worker',


  'rel.issue.missing': '{down} 依赖的{up}不存在',
  'rel.issue.disabled': '{down} 依赖的{up}已停用，这条线永远等不到',
  'rel.issue.self': '{down} 依赖自己',
  'rel.issue.cycle': '{down} 处在循环依赖里，会互相等死',
  'rel.issue.lane': '{down} 本身有问题：{detail}',
  'rel.issue.detail': '{down} 本身有问题：{detail}',
}

export const relationEn: Record<string, string> = {
  'tabs.relation': 'Relation graph',

  'rel.title': 'Relation graph',
  'rel.count': '{nodes} nodes · {edges} links',
  'rel.problem': '{n} broken links',
  'rel.warning': '{n} warnings',
  'rel.healthy': 'All relations healthy',
  'rel.refresh': 'Refresh',
  'rel.loading': 'Reading task relations…',
  'rel.error': 'Failed to read',
  'rel.retry': 'Retry',
  'rel.empty': 'No workers or jobs yet',
  'rel.emptyHint': 'Create a script job or a worker to see how they trigger each other.',
  'rel.more': '{n} more…',
  'rel.running': 'Running',
  'rel.disabled': 'Disabled',
  'rel.clear': 'Clear selection',
  'rel.openSchedule': 'Open timeline',
  'rel.openWorker': 'Open Worker',
  'rel.openJob': 'Open job',

  'rel.legend.relation': 'Trigger',
  'rel.legend.problem': 'Broken',
  'rel.legend.back': 'Back edge / loop',
  'rel.legend.live': 'Triggering now',

  'rel.orphans': '{n} unlinked',

  'rel.workspace': 'Workspace',
  'rel.trigger': 'Trigger',
  'rel.state': 'State',
  'rel.next': 'Next',
  'rel.last': 'Last',
  'rel.zoomIn': 'Zoom in',
  'rel.zoomOut': 'Zoom out',
  'rel.resetView': 'Reset view',
  'rel.node.job': 'Job',
  'rel.node.worker': 'Worker',


  'rel.issue.missing': '{down} waits for {up}, which does not exist',
  'rel.issue.disabled': '{down} waits for {up}, which is disabled and will never fire',
  'rel.issue.self': '{down} depends on itself',
  'rel.issue.cycle': '{down} is part of a dependency cycle',
  'rel.issue.lane': '{down} has a problem: {detail}',
  'rel.issue.detail': '{down} has a problem: {detail}',
}
