/**
 * 脚本任务工具：创建、查看、校验、手动执行和读日志。
 *
 * 定位是“托管”：只负责按规范生成目录/定义、暴露调度器状态和运行结果；
 * 任务的修改和删除交给模型直接操作工作区文件。
 */

import type { Context } from '@deepseek-ai/cordis'

import { booleanArg, integerArg, recordOf, stringArg, stringListArg, text } from '../agent/tool-utils.ts'
import type { DshAgentServices, DshToolDefinition } from '../agent/contracts.ts'
import type { WatchdogTriggerKind } from '../../shared/watchdog.ts'
import type { JobOutcome } from '../../shared/trigger.ts'
import type { WatchdogControl } from './client.ts'
import { TOOL_PROMPTS } from '../tool-prompts.ts'
import type {
  WatchdogCheckReport,
  WatchdogCreateResult,
  WatchdogJobRow,
  WatchdogStatus,
} from '../../shared/watchdog.ts'

export function registerWatchdogTools(ctx: Context, service: WatchdogControl): void {
  ctx.inject(['tools'], (child) => {
    const tools = (child as unknown as DshAgentServices).tools
    if (tools === undefined) return
    child.effect(() => {
      const disposers = watchdogTools(service).map((tool) => tools.register(tool))
      return () => {
        for (const dispose of disposers) dispose()
      }
    })
  })
}

export function watchdogTools(service: WatchdogControl): DshToolDefinition[] {
  return [
    {
      name: 'lemon_work_job_list',
      description: TOOL_PROMPTS.lemon_work_job_list,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '可选：任务名（job 目录名）；给出时输出该任务的详情' },
          workspace: { type: 'string', description: '可选：工作区绝对路径；同名任务出现在多个工作区时用它指定' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'string' }, render: (_args, value) => text(String(value)) },
      execute: async (args) => {
        const input = recordOf(args)
        const name = stringArg(input, 'name')
        const workspace = stringArg(input, 'workspace')
        if (name === undefined) {
          const [rows, status] = await Promise.all([service.list(), service.status()])
          const errors = readErrorBlock(status)
          if (rows.length === 0) {
            return errors ?? '还没有配置任何脚本任务。在 <工作区>/.lemon/jobs/<名字>/job.yml 里添加，或先用 lemon_work_job_create 创建。'
          }
          const body = rows.map(formatJobRow).join('\n')
          return errors === null ? body : `${errors}\n\n${body}`
        }
        const [rows, status] = await Promise.all([service.list(), service.status()])
        const row = rows.find((candidate) => candidate.name === name && (workspace === undefined || candidate.workspace === workspace))
        if (row === undefined) {
          const errors = readErrorBlock(status)
          throw new Error(`没有名为 ${name} 的任务${errors === null ? '' : `\n${errors}`}`)
        }
        return formatJobDetail(row)
      },
    },
    {
      name: 'lemon_work_job_status',
      description: TOOL_PROMPTS.lemon_work_job_status,
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: { schema: { type: 'string' }, render: (_args, value) => text(String(value)) },
      execute: async () => {
        const status = await service.status()
        const rows = await service.list()
        return formatStatus(status, rows)
      },
    },
    {
      name: 'lemon_work_job_check',
      description: TOOL_PROMPTS.lemon_work_job_check,
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: { schema: { type: 'string' }, render: (_args, value) => text(String(value)) },
      execute: async () => {
        const [report, status] = await Promise.all([service.check(), service.status()])
        return formatCheck(report, status)
      },
    },
    {
      name: 'lemon_work_job_create',
      description: TOOL_PROMPTS.lemon_work_job_create,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '任务名（目录名，字母、数字、点、下划线和短横线）' },
          trigger: {
            type: 'string',
            enum: ['cron', 'file-change', 'worker-done', 'job-done'],
            description:
              '触发方式，默认 cron；file-change 监听文件/目录，worker-done 等上游 Worker 运行完成，job-done 等上游 job 运行完成',
          },
          schedule: { type: 'string', description: 'trigger 是 cron 时必填：5 段 cron 表达式，例如 "*/5 * * * *"' },
          watch: {
            type: 'object',
            description: 'trigger 是 file-change 时的监听配置',
            properties: {
              path: { type: 'string', description: '监听路径，相对于工作区根目录' },
              recursive: { type: 'boolean', description: '是否递归监听子目录，默认 false' },
              patterns: { type: 'array', items: { type: 'string' }, description: '可选：只关心匹配的文件 glob' },
              ignore: { type: 'array', items: { type: 'string' }, description: '可选：忽略匹配的文件/目录 glob' },
              settle_seconds: { type: 'number', description: '变化稳定多少秒后才触发，默认 60，范围 0-3600' },
            },
            required: ['path'],
            additionalProperties: false,
          },
          worker_done: {
            type: 'object',
            description: 'trigger 是 worker-done 时的配置：等哪个 Worker 运行完成',
            properties: {
              after: { type: 'string', description: '上游 Worker 名（同一工作区）' },
              on: {
                type: 'string',
                enum: ['success', 'failure', 'any'],
                description: '关心哪种结果，默认 success；success 含“无需处理”，failure 含超时/错误/中断',
              },
            },
            required: ['after'],
            additionalProperties: false,
          },
          job_done: {
            type: 'object',
            description: 'trigger 是 job-done 时的配置：等哪个 job 运行完成',
            properties: {
              after: { type: 'string', description: '上游 job 名（同一工作区）' },
              on: {
                type: 'string',
                description:
                  '关心哪种结果，默认 success；可写 success / failure / timeout / error / interrupted / unsuccessful / any，多个用逗号分隔',
              },
            },
            required: ['after'],
            additionalProperties: false,
          },
          description: { type: 'string', description: '可选：任务说明' },
          command: { type: 'string', description: '可选：不经过 shell 的命令；提供后默认不再生成 run.sh' },
          timeout_minutes: { type: 'number', description: '可选：超时分钟数，1-1440，默认 10' },
          create_script: { type: 'boolean', description: '可选：没有提供 command 时是否生成 run.sh，默认 true' },
          workspace: { type: 'string', description: '可选：工作区绝对路径；有多个工作区时必须指定' },
        },
        required: ['name'],
        additionalProperties: false,
      },
      output: { schema: { type: 'string' }, render: (_args, value) => text(String(value)) },
      execute: async (args) => {
        const input = recordOf(args)
        const rawTrigger = stringArg(input, 'trigger')
        if (rawTrigger !== undefined && !['cron', 'file-change', 'worker-done', 'job-done'].includes(rawTrigger)) {
          throw new Error('INVALID_ARGUMENT: trigger 只能是 cron / file-change / worker-done / job-done')
        }
        const watchInput = input.watch === undefined ? undefined : recordOf(input.watch)
        const watch = watchInput === undefined
          ? undefined
          : {
              path: stringArg(watchInput, 'path', true),
              recursive: booleanArg(watchInput, 'recursive', false),
              patterns: stringListArg(watchInput, 'patterns'),
              ignore: stringListArg(watchInput, 'ignore'),
              settleSeconds: integerArg(watchInput, 'settle_seconds', 60, 0, 3600),
            }
        const workerDoneInput = input.worker_done === undefined ? undefined : recordOf(input.worker_done)
        const workerDone = workerDoneInput === undefined
          ? undefined
          : {
              after: stringArg(workerDoneInput, 'after', true),
              on: stringArg(workerDoneInput, 'on') as 'success' | 'failure' | 'any' | undefined,
            }
        const jobDoneInput = input.job_done === undefined ? undefined : recordOf(input.job_done)
        const jobDone = jobDoneInput === undefined
          ? undefined
          : {
              after: stringArg(jobDoneInput, 'after', true),
              on: (() => {
                const raw = stringArg(jobDoneInput, 'on')
                if (raw === undefined) return undefined
                return raw.split(/[,，\s]+/).filter((item) => item !== '') as JobOutcome[]
              })(),
            }
        const result = await service.createJob({
          name: stringArg(input, 'name', true),
          trigger: rawTrigger as WatchdogTriggerKind | undefined,
          schedule: stringArg(input, 'schedule'),
          watch,
          workerDone,
          jobDone,
          description: stringArg(input, 'description'),
          command: stringArg(input, 'command'),
          timeoutMinutes: integerArg(input, 'timeout_minutes', 10, 1, 1440),
          createScript: booleanArg(input, 'create_script', true),
          workspace: stringArg(input, 'workspace'),
        })
        return formatCreate(result)
      },
    },
    {
      name: 'lemon_work_job_run',
      description: TOOL_PROMPTS.lemon_work_job_run,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '任务名（job 目录名）' },
          workspace: { type: 'string', description: '可选：工作区绝对路径；同名任务出现在多个工作区时用它指定' },
        },
        required: ['name'],
        additionalProperties: false,
      },
      output: { schema: { type: 'string' }, render: (_args, value) => text(String(value)) },
      execute: async (args) => {
        const input = recordOf(args)
        const name = stringArg(input, 'name', true)
        const workspace = stringArg(input, 'workspace')
        const result = await service.runManual(name, workspace)
        return `已触发任务 ${name}\nrunId：${result.runId}\n日志：${result.log}`
      },
    },
    {
      name: 'lemon_work_job_stop',
      description: TOOL_PROMPTS.lemon_work_job_stop,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '任务名（job 目录名）' },
          workspace: { type: 'string', description: '可选：工作区绝对路径；同名任务出现在多个工作区时用它指定' },
        },
        required: ['name'],
        additionalProperties: false,
      },
      output: { schema: { type: 'string' }, render: (_args, value) => text(String(value)) },
      execute: async (args) => {
        const input = recordOf(args)
        const name = stringArg(input, 'name', true)
        const result = await service.stopJob(name, stringArg(input, 'workspace'))
        return `已停止任务 ${name}（runId：${result.runId}），运行记录落为 interrupted。`
      },
    },
    {
      name: 'lemon_work_job_logs',
      description: TOOL_PROMPTS.lemon_work_job_logs,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '任务名（job 目录名）' },
          workspace: { type: 'string', description: '可选：工作区绝对路径' },
          lines: { type: 'number', description: '看最后多少行，默认 50，最多 500' },
        },
        required: ['name'],
        additionalProperties: false,
      },
      output: { schema: { type: 'string' }, render: (_args, value) => text(String(value)) },
      execute: async (args) => {
        const input = recordOf(args)
        const name = stringArg(input, 'name', true)
        const workspace = stringArg(input, 'workspace')
        const lines = integerArg(input, 'lines', 50, 1, 500)
        return await service.logs(name, workspace, lines)
      },
    },
  ]
}

function stamp(iso: string | null): string {
  if (iso === null) return '-'
  return new Date(iso).toLocaleString('zh-CN', { hour12: false })
}

function formatTriggerLine(row: WatchdogJobRow): string {
  const next = row.nextRunAt === null ? '' : `，下次 ${stamp(row.nextRunAt)}`
  if (row.trigger === 'cron') return `  调度：${row.schedule === '' ? '（无）' : row.schedule}${next}`
  if (row.trigger === 'file-change') {
    const watch = row.fileChange
    if (watch === null) return '  触发：file-change（watch 未配置）'
    // watch 缺路径时定义是坏的，别拿默认值补出“稳定 60s”这种看不出问题的展示。
    if (watch.path === '') return '  监听：（未配置）'
    const scope = watch.recursive ? '递归' : '一层'
    return `  监听：${watch.path}（${scope}，稳定 ${watch.settleSeconds}s 后触发）`
  }
  if (row.trigger === 'worker-done') {
    const worker = row.workerDone
    if (worker === null) return '  触发：worker-done（上游 Worker 未配置）'
    return `  触发：等待 Worker ${worker.after} 运行完成（${onLabel(worker.on)}）`
  }
  if (row.trigger === 'job-done') {
    const job = row.jobDone
    if (job === null) return '  触发：job-done（上游 job 未配置）'
    return `  触发：等待 job ${job.after} 运行完成（${job.on.map(jobOutcomeLabel).join(' / ')}）`
  }
  return `  触发：${row.trigger}${next}`
}

function formatJobRow(row: WatchdogJobRow): string {
  const flags: string[] = []
  if (!row.enabled) flags.push('已停用')
  if (row.running) flags.push('运行中')
  if (row.problems.length > 0) flags.push(`配置问题：${row.problems.join('；')}`)
  const command = row.command.length > 120 ? `${row.command.slice(0, 117)}...` : row.command
  return [
    `- ${row.name}${flags.length > 0 ? `（${flags.join('，')}）` : ''}`,
    `  工作区：${row.workspace}`,
    formatTriggerLine(row),
    `  上次：${row.lastRunAt === null ? '从未运行' : `${stamp(row.lastRunAt)} ${row.lastOutcome ?? ''}`}${row.lastNote === null ? '' : `（${row.lastNote}）`}`,
    `  命令：${command === '' ? '（空）' : command}`,
  ].join('\n')
}

function formatJobDetail(row: WatchdogJobRow): string {
  const lines: string[] = [
    `任务 ${row.name}`,
    `工作区：${row.workspace}`,
  ]
  if (row.description !== '') lines.push(`描述：${row.description}`)
  lines.push(`状态：${!row.enabled ? '已停用（job.yml 里 enabled: false）' : row.problems.length > 0 ? '有配置问题，不会运行' : '可运行'}`)
  lines.push(formatTriggerLine(row).trim())
  if (row.fileChange !== null && row.fileChange.path !== '') {
    lines.push(`递归：${row.fileChange.recursive ? '是' : '否'}`)
    lines.push(`匹配：${row.fileChange.patterns.length === 0 ? '全部文件' : row.fileChange.patterns.join('、')}`)
    lines.push(`忽略：${row.fileChange.ignore.length === 0 ? '无' : row.fileChange.ignore.join('、')}`)
    lines.push(`稳定窗口：${row.fileChange.settleSeconds} 秒`)
  }
  if (row.workerDone !== null) {
    lines.push(`上游 Worker：${row.workerDone.after}`)
    lines.push(`结果条件：${onLabel(row.workerDone.on)}`)
  }
  lines.push(`命令：${row.command === '' ? '（空）' : row.command}`)
  lines.push(`超时：${row.timeoutMinutes} 分钟`)
  lines.push(
    row.lastRunAt === null
      ? '上次：从未运行'
      : `上次：${stamp(row.lastRunAt)} ${row.lastOutcome ?? ''}${row.lastDurationMs === null ? '' : `，耗时 ${row.lastDurationMs}ms`}${row.lastNote === null ? '' : `（${row.lastNote}）`}`,
  )
  if (row.lastLog !== null) lines.push(`日志：${row.lastLog}`)
  if (row.problems.length > 0) {
    lines.push('问题：')
    for (const problem of row.problems) lines.push(`- ${problem}`)
  }
  return lines.join('\n')
}

function daemonLine(status: WatchdogStatus): string {
  const daemon = status.daemon
  if (daemon === undefined) return '后台进程：状态未知'
  if (!daemon.connected) return `后台进程：未连接${daemon.note === null ? '' : `（${daemon.note}）`}`
  const role = daemon.leader ? '本宿主是调度 leader' : '本宿主不是调度 leader，worker 定时调度交给别的宿主'
  return `后台进程：已连接，pid=${daemon.pid ?? '-'}，宿主 ${daemon.clients ?? '-'} 个，${role}${daemon.note === null ? '' : `；${daemon.note}`}`
}

function formatStatus(status: WatchdogStatus, rows: readonly WatchdogJobRow[]): string {
  const problemCount = rows.filter((row) => row.problems.length > 0).length
  const lines: string[] = [
    daemonLine(status),
    `调度器：${status.enabled ? '已启用' : '已停用'}，${status.armed ? '已启动' : '未启动'}`,
    `任务：${rows.length} 个${problemCount === 0 ? '' : `（其中 ${problemCount} 个有配置问题）`}`,
    `最近检查：${status.lastDispatchAt === null ? '还没检查过' : stamp(status.lastDispatchAt)}`,
  ]
  if (status.skipNote !== null) lines.push(`上次跳过：${status.skipNote}`)
  if (status.workspaces.length === 0) {
    lines.push('工作区：还没有可调度的 DSH 工作区')
  } else {
    lines.push('工作区：')
    for (const workspace of status.workspaces) {
      lines.push(`- ${workspace.workspace}${workspace.error === null ? '' : `（读取失败：${workspace.error}）`}`)
    }
  }
  if (status.running.length === 0) {
    lines.push('运行中：无')
  } else {
    lines.push('运行中：')
    for (const item of status.running) {
      lines.push(`- ${item.name}（${item.trigger}，${item.runId}，pid=${item.pid ?? '-'}，开始于 ${stamp(item.startedAt)}）`)
    }
  }
  return lines.join('\n')
}

function readErrorBlock(status: WatchdogStatus): string | null {
  const errors = status.workspaces.flatMap((workspace) => workspace.error === null ? [] : [workspace.error])
  if (errors.length === 0) return null
  return ['有些工作区的脚本任务读不到：', ...errors.map((error) => `- ${error}`)].join('\n')
}

function formatCheck(report: WatchdogCheckReport, status?: WatchdogStatus): string {
  const errors = status === undefined ? null : readErrorBlock(status)
  if (report.total === 0) return errors ?? '还没有配置任何脚本任务。'
  const lines: string[] = []
  if (errors !== null) lines.push(errors, '')
  lines.push(`检查了 ${report.total} 个任务：${report.ok} 个正常，${report.problems.length} 个有问题`)
  if (report.problems.length > 0) {
    lines.push('有问题：')
    for (const entry of report.problems) {
      lines.push(`- ${entry.name}（${entry.workspace}）`)
      for (const problem of entry.problems) lines.push(`  - ${problem}`)
    }
  }
  if (report.ok > 0) lines.push('正常：见 lemon_work_job_list 的任务列表。')
  return lines.join('\n')
}

function onLabel(on: 'success' | 'failure' | 'any'): string {
  if (on === 'success') return '成功或无需处理'
  if (on === 'failure') return '失败、超时或错误'
  return '任意结果'
}

function jobOutcomeLabel(outcome: JobOutcome): string {
  if (outcome === 'success') return '成功'
  if (outcome === 'failure') return '失败'
  if (outcome === 'timeout') return '超时'
  if (outcome === 'error') return '错误'
  return '中断'
}

function formatCreate(result: WatchdogCreateResult): string {
  const lines: string[] = [
    `已创建任务`,
    `目录：${result.directory}`,
    `定义：${result.yml}`,
  ]
  lines.push(result.script === null ? '脚本：（没有生成 run.sh）' : `脚本：${result.script}`)
  if (result.trigger === 'file-change') {
    lines.push('下次：等待文件变化')
  } else if (result.trigger === 'worker-done') {
    lines.push('下次：等待上游 Worker 运行完成')
  } else if (result.trigger === 'job-done') {
    lines.push('下次：等待上游 job 运行完成')
  } else {
    lines.push(`下次：${result.nextRunAt === null ? '（定义有问题，暂时不会触发）' : stamp(result.nextRunAt)}`)
  }
  lines.push('下一步：在任务目录里写完脚本后，先在工作区根直接跑一遍，再用 lemon_work_job_run 走一遍调度器，最后用 lemon_work_job_logs 看输出。')
  return lines.join('\n')
}
