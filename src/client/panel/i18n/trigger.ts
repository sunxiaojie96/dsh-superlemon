/**
 * 触发方式的文案（时间轴 / 关系图 / 编辑器共用）。
 */

export const triggerZh: Record<string, string> = {
  'trigger.kind.cron': '定时',
  'trigger.kind.manual': '手动',
  'trigger.kind.fileChange': '文件变化',
  'trigger.kind.workerDone': 'worker 执行',
  'trigger.kind.jobDone': 'job 执行',
  'trigger.kind.selfWake': '自唤醒',

  'trigger.on.success': '成功',
  'trigger.on.failure': '失败',
  'trigger.on.timeout': '超时',
  'trigger.on.error': '错误',
  'trigger.on.interrupted': '中断',
  'trigger.on.ready': '可继续',
  'trigger.on.idle': '无事可做',
  'trigger.on.unsuccessful': '未成功',
  'trigger.on.any': '任意结果',

  'trigger.or': '或',
  'trigger.compose': '{kind}{on}',
  'trigger.upstream.job': '上游 Job「{name}」',
  'trigger.upstream.worker': '上游 Worker「{name}」',
  'trigger.upstream.trigger': '{upstream}· {condition}时触发',
  'trigger.upstream.triggerAny': '{upstream}· 完成时触发',
  'trigger.upstream.waiting': '等待{upstream}完成（{condition}）',
  'trigger.upstream.waitingAny': '等待{upstream}完成',
}

export const triggerEn: Record<string, string> = {
  'trigger.kind.cron': 'cron',
  'trigger.kind.manual': 'manual',
  'trigger.kind.fileChange': 'file change',
  'trigger.kind.workerDone': 'worker run',
  'trigger.kind.jobDone': 'job run',
  'trigger.kind.selfWake': 'self-wake',

  'trigger.on.success': 'succeeded',
  'trigger.on.failure': 'failed',
  'trigger.on.timeout': 'timed out',
  'trigger.on.error': 'errored',
  'trigger.on.interrupted': 'interrupted',
  'trigger.on.ready': 'ready',
  'trigger.on.idle': 'idle',
  'trigger.on.unsuccessful': 'unsuccessful',
  'trigger.on.any': 'any result',

  'trigger.or': ' or ',
  'trigger.compose': '{kind} · {on}',
  'trigger.upstream.job': 'upstream job "{name}"',
  'trigger.upstream.worker': 'upstream worker "{name}"',
  'trigger.upstream.trigger': '{upstream} · {condition}',
  'trigger.upstream.triggerAny': '{upstream} · on completion',
  'trigger.upstream.waiting': 'Waiting for {upstream} to finish ({condition})',
  'trigger.upstream.waitingAny': 'Waiting for {upstream} to finish',
}
