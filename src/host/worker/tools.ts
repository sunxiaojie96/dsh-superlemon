/**
 * Worker 的管理工具：查看、校验、创建、删除、手动运行、读运行记录。
 *
 * 和脚本任务工具一样只做托管：定义的修改/删除由模型直接改 Worker 目录，
 * 这里只生成最小可用的初始文件和暴露调度状态。
 */

import type { Context } from '@deepseek-ai/cordis'

import { booleanArg, integerArg, nullableStringArg, recordOf, stringArg, stringListArg, text } from '../agent/tool-utils.ts'
import type { DshAgentServices, DshToolDefinition } from '../agent/contracts.ts'
import { workspacePathForAgent } from '../agent/workspace.ts'
import { DEFAULT_MEMORY_DIR } from '../memory/layout.ts'
import { workspaceRegistryFromContext } from '../workspace-directory.ts'
import type {
  WorkerCheckProblem,
  WorkerCheckReport,
  WorkerConversationInput,
  WorkerCreateResult,
  WorkerDeliverablesResult,
  WorkerRow,
  WorkerRunRecord,
  WorkerRunsResult,
  WorkerStatus,
  WorkerWakeRequest,
} from '../../shared/worker.ts'
import { WORKER_TASK_INPUT_LIMIT } from '../../shared/worker.ts'
import type { JobDoneCondition } from '../../shared/trigger.ts'
import type { WorkerService } from './service.ts'
import { lemonWorkerName } from './marker.ts'
import { workersDir } from './workers.ts'
import { TOOL_PROMPTS } from '../tool-prompts.ts'

export function registerWorkerTools(ctx: Context, service: WorkerService, memoryDir: string = DEFAULT_MEMORY_DIR): void {
  ctx.inject(['tools'], (child) => {
    const tools = (child as unknown as DshAgentServices).tools
    if (tools === undefined) return
    child.effect(() => {
      const disposers = workerTools(service).map((tool) => tools.register({
        ...tool,
        execute: (args, exec) => tool.execute(args, {
          ...exec,
          memoryDir,
          workspaceRegistry: workspaceRegistryFromContext(ctx),
        }),
      }))
      return () => {
        for (const dispose of disposers) dispose()
      }
    })
  })
}

export function workerTools(service: WorkerService): DshToolDefinition[] {
  return [
    {
      name: 'lemon_work_worker_list',
      description: TOOL_PROMPTS.lemon_work_worker_list,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '可选：Worker 名（目录名）；给出时输出该 Worker 的完整定义' },
          workspace: { type: 'string', description: '可选：已启用工作区的绝对路径；只返回该工作区的 Worker。不传时返回所有已启用工作区；停用或未知的工作区会报错' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'string' }, render: (_args, value) => text(String(value)) },
      execute: async (args) => {
        const input = recordOf(args)
        const name = stringArg(input, 'name')
        const workspace = stringArg(input, 'workspace')
        const status = service.status()
        const rows = service.list()
        const starts = runningStarts(status)
        if (workspace !== undefined && !service.hasWorkspace(workspace)) {
          throw new Error(`没有找到已启用的工作区：${workspace}。请在 Super Lemon 面板顶部的工作区菜单或设置 →「工作区」里确认它存在，并打开它的启用开关；已从 DSH 移除的工作区需要先重新添加。`)
        }
        if (name !== undefined) {
          const row = rows.find((candidate) => candidate.name === name && (workspace === undefined || candidate.workspace === workspace))
          if (row === undefined) throw new Error(`没有名为 ${name} 的 Worker`)
          return formatWorkerDetail(row, starts.get(workerKey(row)))
        }
        const scopedRows = workspace === undefined ? rows : rows.filter((row) => row.workspace === workspace)
        const report = service.check()
        const scopedKeys = new Set(scopedRows.map(workerKey))
        const problems = report.problems.filter((item) => scopedKeys.has(workerKey(item)))
        const scopedReport = {
          total: scopedRows.length,
          ok: scopedRows.length - problems.length,
          problems,
        }
        const emptyMessage = workspace === undefined
          ? undefined
          : `工作区 ${workspace} 下还没有配置任何 Worker。先建一个：${workspace}/.lemon/workers/<名字>/worker.yml。`
        return formatWorkerList(status, scopedRows, starts, scopedReport, emptyMessage)
      },
    },
    {
      name: 'lemon_work_worker_create',
      description: TOOL_PROMPTS.lemon_work_worker_create,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Worker 名（目录名，字母/数字/点/下划线/短横线）' },
          description: { type: 'string', description: '可选：一句话说明这个 Worker 做什么' },
          trigger: { type: 'string', enum: ['cron', 'file-change', 'worker-done', 'job-done', 'self-wake'], description: '可选：触发方式，默认 cron' },
          schedule: { type: 'string', description: '可选：cron 表达式（5 段，如 0 9 * * *）；trigger 为 cron 时使用，留空表示只手动运行' },
          worker_done: {
            type: 'object',
            description: '可选：trigger 为 worker-done 时必填；等上游 Worker 运行结束后运行',
            properties: {
              after: { type: 'string', description: '上游 Worker 名（同工作区）' },
              on: { type: 'string', enum: ['success', 'failure', 'any'], description: '可选：结果条件，默认 success' },
            },
            required: ['after'],
            additionalProperties: false,
          },
          job_done: {
            type: 'object',
            description: '可选：trigger 为 job-done 时必填；等上游脚本 job 的下一次完成',
            properties: {
              after: { type: 'string', description: '上游 job 名（同工作区）' },
              on: {
                oneOf: [
                  { type: 'string', enum: ['success', 'failure', 'timeout', 'error', 'interrupted', 'ready', 'idle', 'unsuccessful', 'any'] },
                  { type: 'array', items: { type: 'string', enum: ['success', 'failure', 'timeout', 'error', 'interrupted', 'ready', 'idle', 'unsuccessful', 'any'] } },
                ],
                description: '可选：结果（success/failure/timeout/error/interrupted）、业务信号（ready 可继续 / idle 无事可做）或 unsuccessful/any，默认 success；success 也匹配带 ready/idle 信号的成功运行；可写字符串或数组，多个条件为“或”',
              },
            },
            required: ['after'],
            additionalProperties: false,
          },
          watch: {
            type: 'object',
            description: '可选：trigger 为 file-change 时必填；监听文件变化',
            properties: {
              path: { type: 'string', description: '相对工作区的文件或目录' },
              recursive: { type: 'boolean', description: '可选：是否递归监听子目录，默认 false' },
              patterns: { type: 'array', items: { type: 'string' }, description: '可选：只监听匹配这些 glob 的文件' },
              ignore: { type: 'array', items: { type: 'string' }, description: '可选：忽略匹配这些 glob 的文件' },
              settle_seconds: { type: 'integer', minimum: 0, maximum: 3600, description: '可选：稳定多少秒后触发，默认 60' },
            },
            required: ['path'],
            additionalProperties: false,
          },
          initial_wake: {
            type: 'object',
            description: '可选：仅 trigger 为 self-wake 时使用；创建后的第一次唤醒计划。不传则先保持未安排，需手动运行一次或在 Worker 里设置',
            properties: {
              after_seconds: { type: 'integer', minimum: 60, maximum: 2592000, description: '多少秒后唤醒（最小 60，最大 30 天）' },
              after_worker: { type: 'string', description: '等这个上游 Worker 下一次完成' },
              on: { type: 'string', enum: ['success', 'failure', 'any'], description: '可选：after_worker 的结果条件，默认 success' },
              expires_in_seconds: { type: 'integer', minimum: 60, maximum: 2592000, description: '可选：after_worker 的等待上限，默认 7 天' },
              reason: { type: 'string', description: '可选：为什么在这个时间醒来，最多 200 字' },
            },
            additionalProperties: false,
          },
          conversation: {
            type: 'object',
            description: '可选：会话复用；不传则每次新建会话。复用会接上同一个 dsh-agent 会话；会话已归档、达到上限或接不上时自动新建。',
            properties: {
              reuse: { type: 'boolean', description: '是否复用会话，默认 false' },
              max_age_hours: { type: 'integer', minimum: 1, maximum: 8760, description: '可选：会话最长使用小时数；不传表示不限' },
              max_runs: { type: 'integer', minimum: 1, maximum: 100000, description: '可选：同一会话最多运行次数；不传表示不限' },
              on_failure: { type: 'string', enum: ['reuse', 'fresh'], description: '可选：失败后下一次 reuse/fresh，默认 reuse' },
            },
            additionalProperties: false,
          },
          workspace: { type: 'string', description: '可选：工作区绝对路径；只有一个工作区时可省略' },
          space: { type: 'string', enum: ['autonomous', 'project'], description: '可选：执行空间，默认 autonomous（Worker 自己的 workspace/）' },
          timeout_minutes: { type: 'integer', minimum: 1, maximum: 1440, description: '可选：单次运行上限，默认 30 分钟' },
          memory: { type: 'string', enum: ['read', 'readwrite', 'off'], description: '可选：记忆权限，默认 read（只读）' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'string' }, render: (_args, value) => text(String(value)) },
      execute: async (args) => {
        const input = recordOf(args)
        const name = stringArg(input, 'name', true)
        const initialWake = optionalRecord(input, 'initial_wake')
        const result = service.create({
          name,
          description: stringArg(input, 'description'),
          trigger: parseTriggerKind(nullableStringArg(input, 'trigger')),
          schedule: nullableStringArg(input, 'schedule') ?? undefined,
          workerDone: parseWorkerDone(optionalRecord(input, 'worker_done')),
          jobDone: parseJobDone(optionalRecord(input, 'job_done')),
          watch: parseWatch(optionalRecord(input, 'watch')),
          initialWake: initialWake === undefined ? undefined : parseWakeRequest(initialWake),
          conversation: parseConversationInput(optionalRecord(input, 'conversation')),
          workspace: stringArg(input, 'workspace'),
          space: parseSpace(stringArg(input, 'space')),
          timeoutMinutes: integerArg(input, 'timeout_minutes', 30, 1, 1440),
          memory: parseMemory(stringArg(input, 'memory')),
        })
        return formatCreate(result)
      },
    },
    {
      name: 'lemon_work_worker_delete',
      description: TOOL_PROMPTS.lemon_work_worker_delete,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Worker 名' },
          workspace: { type: 'string', description: '可选：工作区绝对路径' },
        },
        required: ['name'],
        additionalProperties: false,
      },
      output: { schema: { type: 'string' }, render: (_args, value) => text(String(value)) },
      execute: async (args) => {
        const input = recordOf(args)
        const name = stringArg(input, 'name', true)
        const result = await service.remove(name, stringArg(input, 'workspace'))
        return [
          `已删除 Worker：${name}`,
          `目录：${result.directory}`,
          result.workspaceDeleted
            ? '工作区记录：已删除，相关会话会显示在「未分组」'
            : '工作区记录：没有独立的工作区记录',
          '会话记录保留。',
        ].join('\n')
      },
    },
    {
      name: 'lemon_work_worker_run',
      description: TOOL_PROMPTS.lemon_work_worker_run,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Worker 名' },
          workspace: { type: 'string', description: '可选：工作区绝对路径' },
          task: {
            type: 'string',
            minLength: 1,
            maxLength: WORKER_TASK_INPUT_LIMIT,
            description:
              '可选：本次运行的任务，替换 task.md。正常调用不要传，Worker 会执行自己的默认任务；只有临时改任务时才用。',
          },
        },
        required: ['name'],
        additionalProperties: false,
      },
      output: { schema: { type: 'string' }, render: (_args, value) => text(String(value)) },
      execute: async (args) => {
        const input = recordOf(args)
        const name = stringArg(input, 'name', true)
        const task = stringArg(input, 'task')?.trim() ?? ''
        if (task.length > WORKER_TASK_INPUT_LIMIT) {
          throw new Error(`task 太长：最多 ${WORKER_TASK_INPUT_LIMIT} 字，实际 ${task.length} 字`)
        }
        const result = await service.run(name, stringArg(input, 'workspace'), task)
        const record = result.record
        const lines = [
          `Worker ${name} 运行结束：${record.outcome}`,
          `run: ${record.runId}`,
          record.sessionId === '' ? '' : `session: ${record.sessionId}`,
          `记录：${result.file}`,
          '',
          `${runLabel(record)}：${record.text}`,
        ]
        if (record.reply !== '' && record.reply !== record.text) lines.push('', `模型回复：${record.reply}`)
        return lines.filter((line) => line !== '').join('\n')
      },
    },
    {
      name: 'lemon_work_worker_stop',
      description: TOOL_PROMPTS.lemon_work_worker_stop,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Worker 名' },
          workspace: { type: 'string', description: '可选：工作区绝对路径' },
        },
        required: ['name'],
        additionalProperties: false,
      },
      output: { schema: { type: 'string' }, render: (_args, value) => text(String(value)) },
      execute: async (args) => {
        const input = recordOf(args)
        const name = stringArg(input, 'name', true)
        const result = await service.stopRun(name, stringArg(input, 'workspace'))
        const run = result.runId === null ? '' : `（run ${result.runId}）`
        return `已请求停止 Worker ${name}${run}，运行记录会落为 canceled。`
      },
    },
    {
      name: 'lemon_work_worker_run_history',
      description: TOOL_PROMPTS.lemon_work_worker_run_history,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Worker 名' },
          workspace: { type: 'string', description: '可选：工作区绝对路径' },
          limit: { type: 'integer', minimum: 1, maximum: 100, description: '返回条数，默认 10' },
        },
        required: ['name'],
        additionalProperties: false,
      },
      output: { schema: { type: 'string' }, render: (_args, value) => text(String(value)) },
      execute: async (args) => {
        const input = recordOf(args)
        const name = stringArg(input, 'name', true)
        const limit = integerArg(input, 'limit', 10, 1, 100)
        return formatRuns(service.runs(name, stringArg(input, 'workspace'), limit))
      },
    },
    {
      name: 'lemon_work_worker_deliverables',
      description: TOOL_PROMPTS.lemon_work_worker_deliverables,
      parameters: {
        type: 'object',
        properties: {
          worker: { type: 'string', description: '可选：只看这个 Worker；不传则每个 Worker 各取最近一次' },
          limit: { type: 'integer', minimum: 1, maximum: 20, description: '可选：条数，默认 5；不传 worker 时限制 Worker 数，传了则限制该 Worker 的运行数' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'string' }, render: (_args, value) => text(String(value)) },
      execute: async (args, exec) => {
        const input = recordOf(args)
        const worker = stringArg(input, 'worker')
        const limit = integerArg(input, 'limit', 5, 1, 20)
        const agent = exec.agent
        if (agent === undefined) {
          return formatDeliverables(service.deliverables({ worker, limit, cwd: undefined }))
        }
        const workspace = workspacePathForAgent(agent, exec.memoryDir, exec.workspaceRegistry)
        if (workspace === null) {
          throw new Error('WORKSPACE_UNAVAILABLE: 无法确定当前会话所属的工作区，因此不能查看交付物')
        }
        return formatDeliverables(service.deliverables({
          worker,
          limit,
          workspace,
        }))
      },
    },
  ]
}

/**
 * self-wake Worker 自己安排下一次唤醒的工具。
 *
 * 它不进入全局工具表，只在 self-wake Worker 的 agent 作用域里注册，
 * 因此主会话和其他类型的 Worker 看不到这个工具。
 */
export function workerWakeTool(service: Pick<WorkerService, 'wake'>): DshToolDefinition {
  return {
    name: 'lemon_work_worker_wake',
    description: TOOL_PROMPTS.lemon_work_worker_wake,
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '可选：Worker 名；默认调用者自己，且只能是自己' },
        workspace: { type: 'string', description: '可选：工作区绝对路径' },
        after_seconds: { type: 'integer', minimum: 60, maximum: 2592000, description: '多少秒后唤醒（最小 60，最大 30 天）' },
        after_worker: { type: 'string', description: '等这个上游 Worker 下一次完成（同工作区，不能是自己）' },
        on: { type: 'string', enum: ['success', 'failure', 'any'], description: '可选：after_worker 的结果条件，默认 success' },
        expires_in_seconds: { type: 'integer', minimum: 60, maximum: 2592000, description: '可选：after_worker 的等待上限，默认 7 天' },
        reason: { type: 'string', maxLength: 200, description: '可选：为什么在这个时间醒来，会追加到下一次运行的任务消息里' },
        cancel: { type: 'boolean', description: '可选：取消当前唤醒；不能和 after_seconds / after_worker 同时使用' },
      },
      additionalProperties: false,
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(String(value)) },
    execute: async (args, exec) => {
      const input = recordOf(args)
      const caller = lemonWorkerName(exec.agent)
      if (caller === undefined) throw new Error('只有 self-wake Worker 能设置自己的唤醒')
      const requestedName = stringArg(input, 'name')
      if (requestedName !== undefined && requestedName !== caller) {
        throw new Error('只能设置自己的唤醒')
      }
      const request = parseWakeRequest(input)
      const row = service.wake(requestedName ?? caller, stringArg(input, 'workspace'), request)
      return formatWake(row)
    },
  }
}

/** 列表里的一行：启用/触发/运行或上次结果/问题/下次时间。 */
export function formatWorkerRow(row: WorkerRow, startedAt?: string, problemCount: number = row.problems.length): string {
  const parts = [
    row.enabled ? row.name : `${row.name}（已停用）`,
    triggerText(row),
    row.running ? runningText(startedAt) : lastLine(row),
    problemCount > 0 ? `问题 ${problemCount}` : '',
    row.nextRunAt === null ? '' : `下次 ${localTime(row.nextRunAt)}`,
  ].filter((part) => part !== '')
  return parts.join(' · ')
}

export function formatWorkerList(
  status: WorkerStatus,
  rows: readonly WorkerRow[],
  starts: Map<string, string>,
  report: WorkerCheckReport,
  emptyMessage?: string,
): string {
  const running = rows.filter((row) => row.running).length
  const summary = [
    `共 ${rows.length} 个 Worker`,
    `运行中 ${running}`,
    report.problems.length === 0 ? '未发现问题' : `${report.problems.length} 个有问题`,
  ]
  const lines = [
    `Worker 调度：${status.enabled ? '已启用' : '已停用（不会按计划运行）'}${status.started ? '' : ' · 调度器未启动'}`,
    summary.join(' · '),
    '',
  ]
  if (rows.length === 0) {
    lines.push(
      emptyMessage ??
        '还没有配置任何 Worker。先建一个：<工作区>/.lemon/workers/<名字>/worker.yml。' +
          '如果已经放了 Worker 文件，请确认所属工作区已在 DSH 中登记并在 Super Lemon 中启用、目录仍然存在。',
    )
    return lines.join('\n')
  }
  const problemCounts = new Map(report.problems.map((item) => [workerKey(item), item.problems.length]))
  for (const row of rows) lines.push(formatWorkerRow(row, starts.get(workerKey(row)), problemCounts.get(workerKey(row)) ?? 0))
  if (report.problems.length > 0) {
    lines.push('', '需要处理的问题：')
    for (const entry of report.problems) {
      lines.push(`- ${entry.workspace}/${entry.name}`)
      for (const problem of entry.problems) lines.push(indent(`${kindText(problem.kind)}：${problem.message}`))
    }
  }
  return lines.join('\n')
}

function runningStarts(status: WorkerStatus): Map<string, string> {
  return new Map(status.running.map((item) => [workerKey(item), item.startedAt]))
}

/** 工作区路径里不会出现 \u0000，用它拼 key 只是避免拼接歧义。 */
function workerKey(item: { workspace: string; name: string }): string {
  return `${item.workspace}\u0000${item.name}`
}

function durationText(ms: number): string {
  if (ms < 1000) return '<1s'
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return rest === 0 ? `${minutes}m` : `${minutes}m${rest}s`
}

function runningText(startedAt: string | undefined): string {
  if (startedAt === undefined || startedAt === '') return '运行中'
  const since = Date.parse(startedAt)
  if (Number.isNaN(since)) return '运行中'
  const seconds = Math.max(0, Math.floor((Date.now() - since) / 1000))
  if (seconds < 60) return `运行中 ${seconds}s`
  return `运行中 ${Math.floor(seconds / 60)}m${seconds % 60 === 0 ? '' : `${seconds % 60}s`}`
}

function lastLine(row: WorkerRow): string {
  if (row.lastOutcome === null) return '未运行'
  const when = row.lastRunAt === null ? '' : `${localTime(row.lastRunAt)} `
  return `${when}${row.lastOutcome}${row.lastDurationMs === null ? '' : ` ${durationText(row.lastDurationMs)}`}`
}

export function formatWorkerDetail(row: WorkerRow, startedAt?: string): string {
  const lines = [
    `Worker：${row.name}（${row.workspace}）`,
    `目录：${workersDir(row.workspace)}/${row.name}`,
    `描述：${row.description === '' ? '（无）' : row.description}`,
    `状态：${row.enabled ? '已启用' : '已停用'}${row.problems.length > 0 ? `，${row.problems.length} 个定义问题` : ''}`,
    `触发：${triggerText(row)}`,
    `下次运行：${nextRunText(row)}`,
    `执行空间：${row.space === 'autonomous' ? '自主（Worker 自己的 workspace/）' : '项目（工作区根目录）'}`,
    `模型：${modelText(row)}`,
    `权限：${row.permission}；记忆：${row.memory}；单次上限：${row.timeoutMinutes} 分钟`,
    `会话：${conversationText(row)}`,
    `上次运行：${lastLine(row)}`,
    row.lastNote === null || row.lastNote === '' ? '' : `上次模型备注：${row.lastNote}`,
    row.running ? `当前：${runningText(startedAt)}` : '',
  ]
  if (row.problems.length > 0) {
    lines.push('', '定义问题：', ...row.problems.map((problem) => `- ${problem}`))
  }
  return lines.filter((line) => line !== '').join('\n')
}

function modelText(row: WorkerRow): string {
  const model = row.model === null ? '默认模型' : `${row.model.provider}/${row.model.model}`
  return row.agentPreset === '' ? model : `${model} · 预设 ${row.agentPreset}`
}

function kindText(kind: WorkerCheckProblem['kind']): string {
  return kind === 'config' ? '定义' : '运行'
}

function formatCreate(result: WorkerCreateResult): string {
  return [
    `已创建 Worker：${result.directory}`,
    `配置：${result.yml}`,
    `任务：${result.task}`,
    result.trigger === 'cron' && result.nextRunAt !== null
      ? `下次运行：${localTime(result.nextRunAt)}`
      : result.trigger === 'cron'
        ? '计划：未设置（只能手动运行）'
        : result.trigger === 'worker-done'
          ? '触发：等待上游 Worker 运行完成'
          : result.trigger === 'job-done'
            ? '触发：等待上游脚本 job 完成'
            : result.trigger === 'self-wake'
            ? result.nextRunAt === null
              ? '触发：自主唤醒（当前未安排；运行一次或传 initial_wake）'
              : `触发：自主唤醒，${localTime(result.nextRunAt)}`
            : '触发：等待监听路径变化',
    '',
    '接下来把 Worker.md 改成人设、task.md 改成要做的事；skills/ 里可以放这个 Worker 自己的技能。',
  ].join('\n')
}

function formatRuns(result: WorkerRunsResult): string {
  if (result.runs.length === 0) {
    return result.skipped === 0
      ? `还没有运行记录：${result.path}`
      : `没有可解析的运行记录（跳过 ${result.skipped} 条坏行）：${result.path}`
  }
  const lines = [
    `运行记录（显示 ${result.runs.length}/${result.total} 条，最近的在前）：${result.path}`,
    result.skipped === 0 ? '' : `有 ${result.skipped} 条无法解析的记录被跳过。`,
    '',
  ]
  result.runs.forEach((run, index) => {
    const duration = run.durationMs === null ? '' : ` ${durationText(run.durationMs)}`
    lines.push(`${index + 1}. ${localTime(run.ts)} ${run.outcome}${duration} · ${run.trigger} · ${run.runId}`)
    if (run.sessionId !== '') {
      const mode = run.conversationMode === 'reuse' ? '复用' : '新建'
      lines.push(`   会话：${mode} ${run.sessionId}`)
      if (run.conversationFallback !== undefined) {
        const reason = run.conversationFallbackKind === 'session-held'
          ? '会话正被界面打开占用，本次已新建；宿主重启前该会话无法再复用'
          : run.conversationFallback
        lines.push(indent(`未复用，已新建：${reason}`))
      }
    }
    if (run.input !== undefined && run.input !== '') lines.push(indent(`本次输入：${run.input}`))
    if (run.note !== '') lines.push(indent(`模型备注：${run.note}`))
    if (run.text !== '') lines.push(indent(`${runLabel(run)}：${run.text}`))
    if (run.reply !== '' && run.reply !== run.text) lines.push(indent(`模型回复：${run.reply}`))
  })
  return lines.filter((line) => line !== '').join('\n')
}

function formatDeliverables(result: WorkerDeliverablesResult): string {
  if (result.runs.length === 0) return '当前工作区还没有可查看的 Worker 运行记录。'
  const lines = [`当前工作区交付物（显示 ${result.runs.length}/${result.total} 条运行，最近的在前）：`]
  result.runs.forEach((run, index) => {
    lines.push('', `${index + 1}. ${run.worker} · ${localTime(run.ts)} · ${run.outcome}`)
    lines.push(indent(`摘要：${run.summary === '' ? '（无摘要）' : run.summary}`))
    if (run.deliverables.length === 0) {
      lines.push(indent('交付物：本次没有登记'))
      return
    }
    for (const item of run.deliverables) {
      const state = !item.exists ? '文件不存在' : item.directory ? '目录' : formatBytes(item.bytes)
      const description = item.description === '' ? '' : `：${item.description}`
      lines.push(indent(`- ${item.path}（${state}）${description}`))
    }
  })
  return lines.join('\n')
}

function formatBytes(bytes: number | null): string {
  if (bytes === null) return '大小未知'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function runLabel(run: WorkerRunRecord): string {
  if (run.reported === true) return '报告'
  if (run.reported === false) return '模型回复'
  if (run.reply !== '' && run.reply !== run.text) return '报告'
  if (run.reply !== '') return '模型回复'
  return '正文'
}

function indent(value: string): string {
  return value.split('\n').map((line) => `   ${line}`).join('\n')
}

function conversationText(row: WorkerRow): string {
  const conversation = row.conversation
  if (!conversation.reuse) return '每次新建'
  const runs = conversation.sessionId === null
    ? '还没有会话'
    : `已在这个会话跑 ${conversation.runs} 次${conversation.expired ? '，下次换新' : ''}`
  return `复用 · ${runs} · 年龄上限 ${conversation.maxAgeHours === null ? '不限' : `${conversation.maxAgeHours}h`} · 次数上限 ${conversation.maxRuns === null ? '不限' : conversation.maxRuns}`
}

function triggerText(row: WorkerRow): string {
  if (row.trigger === 'worker-done') return `等待 Worker ${row.workerDone?.after ?? '?'}（${onText(row.workerDone?.on ?? null)}）`
  if (row.trigger === 'job-done') {
    const conditions = (row.jobDone?.on ?? []).map(jobConditionText).join(' / ')
    return `等待 job ${row.jobDone?.after ?? '?'} 运行完成${conditions === '' ? '' : `（${conditions}）`}`
  }
  if (row.trigger === 'file-change') return `监听 ${row.fileChange?.path ?? '?'}`
  if (row.trigger === 'self-wake') {
    const wake = row.selfWake
    // 定时唤醒的时间由行尾「下次」展示，这里不重复。
    if (wake?.mode === 'delay') return '自主唤醒'
    if (wake?.mode === 'worker') return `自主唤醒 · 等 ${wake.after ?? '?'} 完成`
    return '自主唤醒 · 未安排'
  }
  return row.schedule === '' ? '仅手动' : `cron ${row.schedule}`
}

function nextRunText(row: WorkerRow): string {
  if (row.trigger === 'worker-done') return '等待上游 Worker 运行完成'
  if (row.trigger === 'job-done') return '等待上游脚本 job 完成'
  if (row.trigger === 'file-change') return '等待监听路径变化'
  if (row.trigger === 'self-wake') {
    const wake = row.selfWake
    if (wake?.mode === 'delay') return localTime(wake.at ?? '')
    if (wake?.mode === 'worker') return `等待 Worker ${wake.after ?? '?'} 完成`
    return '未安排唤醒'
  }
  return row.nextRunAt === null ? '不按计划运行' : localTime(row.nextRunAt)
}

function optionalRecord(input: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
  const value = input[key]
  if (value === undefined || value === null) return undefined
  return recordOf(value)
}

function parseTriggerKind(value: string | null | undefined): 'cron' | 'file-change' | 'worker-done' | 'job-done' | 'self-wake' | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (value !== 'cron' && value !== 'file-change' && value !== 'worker-done' && value !== 'job-done' && value !== 'self-wake') {
    throw new Error('trigger 只能是 cron / file-change / worker-done / job-done / self-wake')
  }
  return value
}

function parseJobDone(input: Record<string, unknown> | undefined): { after: string; on?: JobDoneCondition | readonly JobDoneCondition[] } | undefined {
  if (input === undefined) return undefined
  const after = stringArg(input, 'after', true)
  const raw = input.on
  if (raw === undefined || raw === null) return { after }
  const allowed = new Set(['success', 'failure', 'timeout', 'error', 'interrupted', 'ready', 'idle', 'unsuccessful', 'any'])
  if (typeof raw === 'string') {
    if (!allowed.has(raw)) throw new Error('job_done.on 包含不认识的条件')
    return { after, on: raw as JobDoneCondition }
  }
  if (Array.isArray(raw)) {
    const on: JobDoneCondition[] = []
    for (const item of raw) {
      if (typeof item !== 'string' || !allowed.has(item)) throw new Error('job_done.on 包含不认识的条件')
      on.push(item as JobDoneCondition)
    }
    return { after, on }
  }
  throw new Error('job_done.on 必须是字符串或数组')
}

function parseWorkerDone(input: Record<string, unknown> | undefined): { after: string; on?: 'success' | 'failure' | 'any' } | undefined {
  if (input === undefined) return undefined
  const after = stringArg(input, 'after', true)
  const on = stringArg(input, 'on')
  if (on !== undefined && on !== 'success' && on !== 'failure' && on !== 'any') {
    throw new Error('worker_done.on 只能是 success / failure / any')
  }
  return { after, ...(on === undefined ? {} : { on }) }
}

function parseWatch(input: Record<string, unknown> | undefined): {
  path: string
  recursive?: boolean
  patterns?: string[]
  ignore?: string[]
  settleSeconds?: number
} | undefined {
  if (input === undefined) return undefined
  const path = stringArg(input, 'path', true)
  const recursive = booleanArg(input, 'recursive', false)
  const patterns = stringListArg(input, 'patterns')
  const ignore = stringListArg(input, 'ignore')
  const settleSeconds = input.settle_seconds === undefined
    ? undefined
    : integerArg(input, 'settle_seconds', 60, 0, 3600)
  return {
    path,
    ...(recursive ? { recursive: true } : {}),
    ...(patterns === undefined ? {} : { patterns }),
    ...(ignore === undefined ? {} : { ignore }),
    ...(settleSeconds === undefined ? {} : { settleSeconds }),
  }
}

function parseWakeRequest(value: Record<string, unknown> | undefined): WorkerWakeRequest {
  const input = value ?? {}
  const afterSeconds = input.after_seconds === undefined || input.after_seconds === null
    ? undefined
    : integerArg(input, 'after_seconds', 0, 60, 2_592_000)
  const afterWorker = stringArg(input, 'after_worker')
  const on = parseWakeOn(stringArg(input, 'on'))
  const expiresInSeconds = input.expires_in_seconds === undefined || input.expires_in_seconds === null
    ? undefined
    : integerArg(input, 'expires_in_seconds', 0, 60, 2_592_000)
  return {
    afterSeconds,
    afterWorker,
    on,
    expiresInSeconds,
    reason: stringArg(input, 'reason'),
    cancel: booleanArg(input, 'cancel', false),
  }
}

function parseConversationInput(value: Record<string, unknown> | undefined): WorkerConversationInput | undefined {
  if (value === undefined) return undefined
  return {
    ...(value.reuse === undefined ? {} : { reuse: booleanArg(value, 'reuse', false) }),
    ...(value.max_age_hours === undefined || value.max_age_hours === null
      ? {}
      : { maxAgeHours: integerArg(value, 'max_age_hours', 24, 1, 8_760) }),
    ...(value.max_runs === undefined || value.max_runs === null
      ? {}
      : { maxRuns: integerArg(value, 'max_runs', 20, 1, 100_000) }),
    ...(value.on_failure === undefined || value.on_failure === null
      ? {}
      : { onFailure: parseConversationFailure(stringArg(value, 'on_failure')) }),
  }
}

function parseConversationFailure(value: string | undefined): 'reuse' | 'fresh' | undefined {
  if (value === undefined || value === '') return undefined
  if (value !== 'reuse' && value !== 'fresh') throw new Error('on_failure 只能是 reuse / fresh')
  return value
}

function parseWakeOn(value: string | undefined): 'success' | 'failure' | 'any' | undefined {
  if (value === undefined || value === '') return undefined
  if (value !== 'success' && value !== 'failure' && value !== 'any') {
    throw new Error('on 只能是 success / failure / any')
  }
  return value
}

function formatWake(row: WorkerRow): string {
  const wake = row.selfWake
  if (wake === null) throw new Error(`Worker ${row.name} 不是 self-wake 触发`)
  if (wake.mode === 'idle') return `已取消 ${row.name} 的自主唤醒；当前没有待唤醒计划。`
  if (wake.mode === 'delay') {
    return `已设置 ${row.name} 的自主唤醒：${localTime(wake.at ?? '')} 醒来。`
  }
  return `已设置 ${row.name} 的自主唤醒：等 Worker ${wake.after ?? '?'} 完成（${onText(wake.on)}），最晚 ${localTime(wake.expiresAt ?? '')}。`
}

function onText(on: 'success' | 'failure' | 'any' | null): string {
  if (on === 'failure') return '失败、超时或错误'
  if (on === 'any') return '任意结果'
  return '成功或无需处理'
}

function jobConditionText(condition: JobDoneCondition): string {
  if (condition === 'success') return '成功'
  if (condition === 'failure') return '失败'
  if (condition === 'timeout') return '超时'
  if (condition === 'error') return '错误'
  if (condition === 'interrupted') return '中断'
  if (condition === 'unsuccessful') return '未成功'
  if (condition === 'any') return '任意结果'
  return condition === 'ready' ? '可继续' : '无事可做'
}

function parseSpace(value: string | undefined): 'autonomous' | 'project' | undefined {
  if (value === undefined || value === '') return undefined
  if (value !== 'autonomous' && value !== 'project') throw new Error('space 只能是 autonomous / project')
  return value
}

function parseMemory(value: string | undefined): 'read' | 'readwrite' | 'off' | undefined {
  if (value === undefined || value === '') return undefined
  if (value !== 'read' && value !== 'readwrite' && value !== 'off') throw new Error('memory 只能是 read / readwrite / off')
  return value
}

function localTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}
