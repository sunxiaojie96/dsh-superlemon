/**
 * LemonMemory：宿主侧记忆服务。
 *
 * 通过 Typert Remote 暴露 `lemonMemory` 命名空间；当前只读，
 * 数据来自当前 workspace 的记忆目录（默认 `.lemon/memory`，可通过插件配置修改）。
 */

import type { Context } from '@deepseek-ai/cordis'
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { basename, isAbsolute, join, relative, sep } from 'node:path'

import { DEFAULT_MEMORY_DIR, detectLayoutAt, normalizeMemoryDir } from './memory/layout.ts'
import { isWorkerSpacePath } from './workspaces.ts'
import {
  listWorkspaceSpaces,
  resolveSessionWorkspace,
  type WorkspaceDirectorySpace,
  type WorkspaceRegistryLike,
} from './workspace-directory.ts'
import {
  activationDiagnostic,
  ensureEnabledMemoryRootSync,
  getWorkspaceActivationSync,
  setWorkspaceActivationSync,
} from './workspace-activation.ts'
import type { LemonWorkspaceActivationResult } from '../shared/workspace-activation.ts'
import { KnowledgeStore } from './memory/knowledge.ts'
import type { KnowledgeSummary } from './memory/knowledge.ts'
import { ExperienceStore } from './memory/experience.ts'
import type { ExperienceSummary } from './memory/experience.ts'
import { RecordsStore } from './memory/records.ts'
import type { RecordSummary } from './memory/records.ts'
import { OpenLoopsStore } from './memory/open-loops.ts'
import type { OpenLoopSummary } from './memory/open-loops.ts'
import { UserStore } from './memory/user.ts'
import type { UserSummary } from './memory/user.ts'
import { FieldError, ValidationError } from './memory/errors.ts'
import { markRemoteMethods } from './typert/mark-remote.ts'
import { diagnoseQueries, getLastQuery, recentUserQueries, searchMemoryAll } from './retrieval/index.ts'
import type { SearchModuleId } from './retrieval/index.ts'
import type { DshSessionEvent } from './agent/contracts.ts'
import type { LemonRetrievalRun } from '../shared/retrieval.ts'
import { getRetrievalRun, listRetrievalRuns } from './retrieval/runs.ts'
import { readModelCatalog } from './model-catalog.ts'
import type { DshModelCatalog } from '../shared/model-catalog.ts'
import {
  DEFAULT_CONTEXT_SETTINGS,
  DEFAULT_MEMORY_TOOL_MODE,
  isRetrievalEnabled,
  MEMORY_TOOL_MODES,
  type LemonMemoryContextSettings,
  type LemonMemorySaveStaticResult,
  type LemonMemorySettings,
  type LemonMemoryStaticSettings,
  type MemoryToolMode,
} from '../shared/settings.ts'
import { normalizeContextSettings } from './config.ts'
import type {
  LemonMemoryEntryDetail,
  LemonMemoryEntrySummary,
  LemonMemoryModule,
  LemonMemoryMetric,
  LemonMemoryRemoveResult,
  LemonMemorySearchHit,
  LemonMemorySearchInput,
  LemonMemorySearchResult,
  LemonMemoryCatalog,
  LemonMemoryStatus,
  LemonMemoryUpdatePatch,
  LemonMemoryWorkspace,
  LemonMemoryWorkspaceCounts,
  LemonMemoryWorkspaceOption,
  LemonMemoryWorkspaceOverview,
  LemonSessionWorkspaceResult,
  LemonRecordAppendInput,
  LemonRecordCreateInput,
  LemonRecordEditInput,
  LemonRecordEntryRemoveInput,
  LemonRecordMutation,
  LemonRecordRemoveInput,
  LemonRecordSessionInput,
  LemonOpenLoopCreateInput,
  LemonOpenLoopMoveInput,
  LemonOpenLoopRemoveInput,
  LemonOpenLoopReviewInput,
  LemonOpenLoopUpdateInput,
  LemonUserConfirmInput,
  LemonUserCreateInput,
  LemonUserExpireInput,
  LemonUserSourceInput,
  LemonUserUpdateInput,
  LemonTokenDebugResult,
} from '../shared/memory.ts'

const SEARCH_MODULE_BY_MEMORY: Record<LemonMemoryModule, SearchModuleId> = {
  knowledge: 'knowledge',
  experience: 'experience',
  userCognition: 'user',
  openLoops: 'open_loops',
  records: 'records',
}

const MEMORY_MODULE_BY_SEARCH: Record<SearchModuleId, LemonMemoryModule> = {
  knowledge: 'knowledge',
  experience: 'experience',
  user: 'userCognition',
  open_loops: 'openLoops',
  records: 'records',
}

const LEMON_MEMORY_MODULES = Object.keys(SEARCH_MODULE_BY_MEMORY) as LemonMemoryModule[]

interface MemoryLayout {
  memoryRoot: string | null
}

export async function detectMemoryLayout(
  workspaceRoot: string,
  memoryDir: string = DEFAULT_MEMORY_DIR,
): Promise<MemoryLayout> {
  return { memoryRoot: await detectLayoutAt(workspaceRoot, memoryDir) }
}

function toWorkspace(space: WorkspaceDirectorySpace): LemonMemoryWorkspace {
  return { id: space.id, title: space.title, root: space.path }
}

/**
 * 面板选中的工作区。
 *
 * 显式 id 有效时用它（即使那个工作区没有记忆库，让面板如实显示）；
 * 否则优先第一个有记忆库的，最后退回第一个。
 */
export function selectWorkspaceOption(
  options: readonly LemonMemoryWorkspaceOption[],
  workspaceId?: string,
): LemonMemoryWorkspaceOption | undefined {
  if (workspaceId !== undefined) {
    const requested = options.find((option) => option.workspace.id === workspaceId)
    if (requested !== undefined) return requested
  }
  return options.find((option) => option.memoryRoot !== null) ?? options[0]
}

function knowledgeSummary(item: KnowledgeSummary): LemonMemoryEntrySummary {
  return {
    module: 'knowledge',
    id: item.id,
    title: item.title,
    status: item.status,
    preview: item.preview,
    tags: item.tags,
    sources: item.sources,
    path: item.path,
    version: item.version,
    createTime: item.createTime,
    updateTime: item.updateTime,
    pinned: item.pinned,
    ...(item.pinnedReason === undefined ? {} : { pinnedReason: item.pinnedReason }),
    views: item.views,
    ...(item.expiredAt === undefined ? {} : { expiredAt: item.expiredAt }),
  }
}

function experienceSummary(item: ExperienceSummary): LemonMemoryEntrySummary {
  return {
    module: 'experience',
    id: item.id,
    title: item.title,
    status: item.status,
    preview: item.preview,
    tags: item.tags,
    sources: item.sources,
    path: item.path,
    version: item.version,
    createTime: item.createTime,
    updateTime: item.updateTime,
    pinned: item.pinned,
    ...(item.pinnedReason === undefined ? {} : { pinnedReason: item.pinnedReason }),
    views: item.views,
    lastVerified: item.lastVerified,
    ...(item.expiredAt === undefined ? {} : { expiredAt: item.expiredAt }),
  }
}

function knowledgeDetail(item: Awaited<ReturnType<KnowledgeStore['get']>>): LemonMemoryEntryDetail {
  return {
    ...knowledgeSummary(item),
    meta: item.meta,
    sections: item.sections,
    body: item.body,
  }
}

function experienceDetail(item: Awaited<ReturnType<ExperienceStore['get']>>): LemonMemoryEntryDetail {
  return {
    ...experienceSummary(item),
    meta: item.meta,
    sections: item.sections,
    body: item.body,
  }
}

function recordSummary(item: RecordSummary): LemonMemoryEntrySummary {
  return {
    module: 'records',
    id: item.date,
    title: item.title,
    status: 'record',
    preview: item.summary,
    tags: item.tags,
    sources: [],
    path: item.path,
    version: item.version,
    createTime: item.date,
    updateTime: item.date,
    pinned: false,
    date: item.date,
    entryCount: item.entryCount,
    sessions: item.sessions,
    ...(item.lastEntryAt === undefined ? {} : { lastEntryAt: item.lastEntryAt }),
  }
}

function recordDetail(item: Awaited<ReturnType<RecordsStore['get']>>): LemonMemoryEntryDetail {
  return {
    ...recordSummary(item),
    meta: item.meta,
    sections: item.sections,
    body: item.body,
    entries: item.entries,
  }
}

function openLoopSummary(item: OpenLoopSummary): LemonMemoryEntrySummary {
  return {
    module: 'openLoops',
    id: item.id,
    title: item.title,
    status: item.group,
    preview: item.preview,
    tags: item.tags,
    sources: [],
    path: item.path,
    version: item.version,
    createTime: item.createTime,
    updateTime: item.updateTime,
    pinned: false,
    group: item.group,
    ...(item.reporter === undefined ? {} : { reporter: item.reporter }),
    ...(item.priority === undefined ? {} : { priority: item.priority }),
    ...(item.due === undefined ? {} : { due: item.due }),
    ...(item.dueReason === undefined ? {} : { dueReason: item.dueReason }),
    ...(item.nextReview === undefined ? {} : { nextReview: item.nextReview }),
  }
}

function openLoopDetail(item: Awaited<ReturnType<OpenLoopsStore['get']>>): LemonMemoryEntryDetail {
  return {
    ...openLoopSummary(item),
    meta: item.meta,
    sections: item.sections,
    body: item.body,
  }
}

function userSummary(item: UserSummary): LemonMemoryEntrySummary {
  return {
    module: 'userCognition',
    id: item.id,
    title: item.title,
    status: item.status,
    preview: item.preview,
    tags: item.tags,
    sources: [],
    path: item.path,
    version: item.version,
    createTime: item.createTime,
    updateTime: item.updateTime,
    pinned: false,
    userStatus: item.status,
    kind: item.kind,
    dimension: item.dimension,
    sourceDays: item.sourceDays,
    sourceCount: item.sourceCount,
    lastVerified: item.lastVerified,
    ...(item.confirmedAt === undefined ? {} : { confirmedAt: item.confirmedAt }),
    ...(item.expiredAt === undefined ? {} : { expiredAt: item.expiredAt }),
  }
}

function userDetail(item: Awaited<ReturnType<UserStore['get']>>): LemonMemoryEntryDetail {
  return {
    ...userSummary(item),
    meta: item.meta,
    sections: item.sections,
    body: item.body,
  }
}

function latestUpdate(values: readonly string[]): string {
  return values.reduce((latest, value) => (value > latest ? value : latest), '')
}

function knowledgeMetrics(items: readonly KnowledgeSummary[]): LemonMemoryMetric[] {
  return [
    { key: 'count', value: items.length },
    { key: 'active', value: items.filter((item) => item.status === 'items').length },
    { key: 'expired', value: items.filter((item) => item.status === 'expired').length },
    { key: 'lastUpdated', value: latestUpdate(items.map((item) => item.updateTime)) || '—' },
  ]
}

function experienceMetrics(items: readonly ExperienceSummary[]): LemonMemoryMetric[] {
  return [
    { key: 'count', value: items.length },
    { key: 'active', value: items.filter((item) => item.status === 'active').length },
    { key: 'expired', value: items.filter((item) => item.status === 'expired').length },
    { key: 'lastUpdated', value: latestUpdate(items.map((item) => item.updateTime)) || '—' },
  ]
}

function recordsMetrics(items: readonly RecordSummary[]): LemonMemoryMetric[] {
  const sessions = new Set(items.flatMap((item) => item.sessions))
  const latest = items.reduce((value, item) => (item.date > value ? item.date : value), '')
  return [
    { key: 'days', value: items.length },
    { key: 'entries', value: items.reduce((sum, item) => sum + item.entryCount, 0) },
    { key: 'sessions', value: sessions.size },
    { key: 'latest', value: latest || '—' },
  ]
}

function openLoopMetrics(items: readonly OpenLoopSummary[]): LemonMemoryMetric[] {
  return [
    { key: 'count', value: items.length },
    { key: 'W', value: items.filter((item) => item.group === 'W').length },
    { key: 'A', value: items.filter((item) => item.group === 'A').length },
    { key: 'C', value: items.filter((item) => item.group === 'C').length },
    { key: 'B', value: items.filter((item) => item.group === 'B').length },
    { key: 'D', value: items.filter((item) => item.group === 'D').length },
    { key: 'S', value: items.filter((item) => item.group === 'S').length },
    { key: 'N', value: items.filter((item) => item.group === 'N').length },
  ]
}

function userMetrics(items: readonly UserSummary[]): LemonMemoryMetric[] {
  return [
    { key: 'count', value: items.length },
    { key: 'confirmed', value: items.filter((item) => item.status === 'confirmed').length },
    { key: 'hypothesis', value: items.filter((item) => item.status === 'hypothesis').length },
    { key: 'observed', value: items.filter((item) => item.status === 'observed').length },
    { key: 'expired', value: items.filter((item) => item.status === 'expired').length },
    { key: 'rules', value: items.filter((item) => item.kind === 'rule').length },
  ]
}

interface SettingsServiceFace {
  update(ns: string, patch: object, expectedRevision?: number): Promise<void>
}

interface ConfigEditorFace {
  edit(
    entry: LoaderEntryFace,
    change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>,
  ): Promise<void>
}

interface LoaderEntryFace {
  options: { id?: string; config?: unknown; [key: string]: unknown }
  fiber?: { resolveConfig(config: unknown): unknown }
}

type LoaderContextFace = {
  fiber?: { entry?: LoaderEntryFace }
}

export class LemonMemoryService extends TypertRemoteService {
  private readonly memoryDir: string
  private readonly toolsMode: MemoryToolMode
  private readonly getContextSettings: () => LemonMemoryContextSettings
  /** 在插件自己的 fiber 里捕获条目；Remote 调用时 ctx.fiber 可能指向 typert-gateway。 */
  private readonly entry: LoaderEntryFace | undefined

  constructor(
    ctx: Context,
    memoryDir: string = DEFAULT_MEMORY_DIR,
    toolsMode: MemoryToolMode = DEFAULT_MEMORY_TOOL_MODE,
    getContextSettings: () => LemonMemoryContextSettings = () => DEFAULT_CONTEXT_SETTINGS,
  ) {
    super(ctx, 'lemonMemory', { namespace: 'lemonMemory' })
    this.memoryDir = normalizeMemoryDir(memoryDir)
    this.toolsMode = toolsMode
    this.getContextSettings = getContextSettings
    this.entry = (ctx as unknown as LoaderContextFace).fiber?.entry
  }

  private loaderEntry(): LoaderEntryFace | undefined {
    return this.entry
  }

  /** 最近一次模型抽词的运行状态；客户端 loading 用。 */
  retrievalStatus(): LemonRetrievalRun | null {
    if (!isRetrievalEnabled(this.getContextSettings())) return null
    return getRetrievalRun()
  }

  /** 最近的检索运行记录；客户端按用户消息原文匹配展示。 */
  retrievalRuns(): LemonRetrievalRun[] {
    if (!isRetrievalEnabled(this.getContextSettings())) return []
    return listRetrievalRuns()
  }

  /** 宿主模型目录：客户端设置页/Worker 编辑器复用 DSH llm 路由。 */
  async modelCatalog(): Promise<DshModelCatalog> {
    return readModelCatalog(this.ctx)
  }

  private settingsService(): SettingsServiceFace | undefined {
    return this.ctx.get('settings') as SettingsServiceFace | undefined
  }

  private workspaceRegistry(): WorkspaceRegistryLike | undefined {
    try {
      return this.ctx.get('workspaceRegistry') as WorkspaceRegistryLike | undefined
    } catch {
      return undefined
    }
  }

  private workspaceSpaces(): WorkspaceDirectorySpace[] {
    const registry = this.workspaceRegistry()
    if (!registry) return []
    // Worker 的自治空间也会被注册成 DSH 工作区，不能让它出现在项目工作区选择里。
    return listWorkspaceSpaces(registry).filter((space) => !isWorkerSpacePath(space.path, this.memoryDir))
  }

  private async workspaceOptions(): Promise<LemonMemoryWorkspaceOption[]> {
    return Promise.all(
      this.workspaceSpaces().map(async (space): Promise<LemonMemoryWorkspaceOption> => {
        const activation = getWorkspaceActivationSync(space.path, this.memoryDir)
        if (!activation.enabled) {
          return {
            workspace: toWorkspace(space),
            memoryRoot: null,
            activation: activation.state,
            ...(activation.diagnostic === undefined
              ? { activationDiagnostic: activationDiagnostic(activation) }
              : { activationDiagnostic: activation.diagnostic }),
          }
        }
        // 已经明确启用的工作区可以补建空记忆库；禁用工作区永不因读取而落盘。
        try {
          const memoryRoot = ensureEnabledMemoryRootSync(space.path, this.memoryDir)
            ?? await this.detectLayout(space.path).then((layout) => layout.memoryRoot)
          return {
            workspace: toWorkspace(space),
            memoryRoot,
            activation: 'enabled',
            ...(activation.diagnostic === undefined ? {} : { activationDiagnostic: activation.diagnostic }),
          }
        } catch (error) {
          return {
            workspace: toWorkspace(space),
            memoryRoot: null,
            activation: 'error',
            activationDiagnostic: error instanceof Error ? error.message : String(error),
          }
        }
      }),
    )
  }

  /** 面板工作区选择器里的开关；禁用保留数据，启用时准备空记忆库。 */
  async setWorkspaceActivation(
    workspaceId: string,
    enabled: boolean,
  ): Promise<LemonWorkspaceActivationResult> {
    const space = this.workspaceSpaces().find((item) => item.workspaceIds.includes(workspaceId))
    if (!space) throw new Error(`WORKSPACE_NOT_FOUND: 找不到工作区 ${workspaceId}`)
    const activation = setWorkspaceActivationSync(space.path, enabled, this.memoryDir)
    return {
      workspaceId,
      activation,
      ...(activation.diagnostic === undefined ? {} : { message: activation.diagnostic }),
    }
  }

  /**
   * 面板打开会话时按会话归属选工作区。同一目录的多个工作区记录共享代表项；
   * 记录存在但主目录不可用时返回 unavailable，客户端不得退回 cwd 猜测。
   */
  async workspaceForSession(sessionId: string): Promise<LemonSessionWorkspaceResult> {
    const resolution = resolveSessionWorkspace(this.workspaceRegistry(), sessionId)
    if (resolution.status !== 'resolved') {
      return {
        status: resolution.status,
        workspace: null,
        ...(resolution.status === 'unavailable'
          ? { workspaceId: resolution.workspaceId, reason: resolution.reason }
          : {}),
      }
    }
    const space = this.workspaceSpaces().find((item) => item.path === resolution.path)
    if (space === undefined) {
      return {
        status: 'unavailable',
        workspace: null,
        workspaceId: resolution.workspaceId,
        reason: '会话所属工作区的目录不可用',
      }
    }
    return { status: 'resolved', workspace: toWorkspace(space), workspaceId: resolution.workspaceId }
  }

  private async detectLayout(workspaceRoot: string): Promise<MemoryLayout> {
    return detectMemoryLayout(workspaceRoot, this.memoryDir)
  }

  private resolveEntryPath(
    status: LemonMemoryStatus,
    path: string,
  ): { absolute: string; module: string; name: string } {
    if (!status.ok || status.memoryRoot === null) {
      throw new Error(status.diagnostic ?? '未找到记忆库')
    }
    const memoryRoot: string = status.memoryRoot
    const absolute = isAbsolute(path) ? path : join(memoryRoot, path)
    const rel = relative(memoryRoot, absolute)
    if (rel.startsWith('..') || isAbsolute(rel)) {
      throw new Error(`路径不在记忆库内：${path}`)
    }
    const parts = rel.split(sep)
    return { absolute, module: parts[0] ?? '', name: basename(absolute) }
  }

  private async recordsStore(workspaceId?: string): Promise<RecordsStore> {
    const status = await this.status(workspaceId)
    if (!status.ok || status.memoryRoot === null) {
      throw new Error(status.diagnostic ?? '未找到记忆库')
    }
    return new RecordsStore(status.memoryRoot)
  }

  private async openLoopsStore(workspaceId?: string): Promise<OpenLoopsStore> {
    const status = await this.status(workspaceId)
    if (!status.ok || status.memoryRoot === null) {
      throw new Error(status.diagnostic ?? '未找到记忆库')
    }
    return new OpenLoopsStore(status.memoryRoot)
  }

  private async userStore(workspaceId?: string): Promise<UserStore> {
    const status = await this.status(workspaceId)
    if (!status.ok || status.memoryRoot === null) {
      throw new Error(status.diagnostic ?? '未找到记忆库')
    }
    return new UserStore(status.memoryRoot)
  }

  /**
   * 面板统一搜索入口。
   *
   * 与 Agent 的 lemon_memory_search 共用词法检索、精确加分和排序，
   * 但不套用工具的 limit，让面板先拿到完整有序命中，再做月/分组过滤。
   */
  async searchEntries(
    input: LemonMemorySearchInput,
    workspaceId?: string,
  ): Promise<LemonMemorySearchResult> {
    if (typeof input !== 'object' || input === null) {
      throw new ValidationError([new FieldError('input', '必须是对象')])
    }
    let modules: SearchModuleId[] | undefined
    if (input.modules !== undefined) {
      if (!Array.isArray(input.modules)) {
        throw new ValidationError([new FieldError('modules', '必须是数组')])
      }
      const seen = new Set<LemonMemoryModule>()
      for (const module of input.modules) {
        if (typeof module !== 'string' || !(LEMON_MEMORY_MODULES as readonly string[]).includes(module)) {
          throw new ValidationError([
            new FieldError('modules', `只能是 ${LEMON_MEMORY_MODULES.join('/')}`),
          ])
        }
        seen.add(module as LemonMemoryModule)
      }
      if (seen.size > 0) modules = [...seen].map((module) => SEARCH_MODULE_BY_MEMORY[module])
    }

    const status = await this.status(workspaceId)
    if (!status.ok || status.memoryRoot === null) {
      throw new Error(status.diagnostic ?? '未找到记忆库')
    }
    const result = await searchMemoryAll(status.memoryRoot, {
      query: input.query,
      ...(modules === undefined ? {} : { modules }),
    })
    const hits: LemonMemorySearchHit[] = result.hits.map((hit) => ({
      id: hit.id,
      module: MEMORY_MODULE_BY_SEARCH[hit.module],
      score: hit.score,
    }))
    return { hits, total: result.total }
  }

  /**
   * 选中的 workspace 与记忆库位置。
   *
   * 面板是全局侧边栏，拿不到当前会话；传 workspaceId 时用它，不传时
   * 优先第一个真的有记忆库的工作区，避免被列表里新建的项目截胡。
   */
  async status(workspaceId?: string): Promise<LemonMemoryStatus> {
    const workspaces = await this.workspaceOptions()
    // 同一目录的多个工作区记录指向同一个记忆库：任一别名都选到该目录的代表项。
    const canonicalId = workspaceId === undefined
      ? undefined
      : this.workspaceSpaces().find((space) => space.workspaceIds.includes(workspaceId))?.id
    const selected = selectWorkspaceOption(workspaces, canonicalId)
    if (!selected) {
      return {
        ok: false,
        workspace: null,
        memoryRoot: null,
        memoryDir: this.memoryDir,
        workspaces,
        diagnostic: '没有可用的 workspace',
      }
    }
    if (selected.activation !== 'enabled' || selected.memoryRoot === null) {
      const activation = getWorkspaceActivationSync(selected.workspace.root, this.memoryDir)
      return {
        ok: false,
        workspace: selected.workspace,
        memoryRoot: null,
        memoryDir: this.memoryDir,
        workspaces,
        activation: activation.state,
        diagnostic: selected.activationDiagnostic ?? activationDiagnostic(activation),
      }
    }
    return {
      ok: true,
      workspace: selected.workspace,
      memoryRoot: selected.memoryRoot,
      memoryDir: this.memoryDir,
      workspaces,
      activation: 'enabled',
    }
  }

  /** 工作区选择弹窗用：每个工作区的记忆库位置与条目数量。 */
  async workspaces(): Promise<LemonMemoryWorkspaceOverview[]> {
    const options = await this.workspaceOptions()
    return Promise.all(
      options.map(async (option): Promise<LemonMemoryWorkspaceOverview> => {
        if (option.memoryRoot === null) return { ...option, counts: null }
        try {
          const root = option.memoryRoot
          const [records, knowledge, experience, openLoops, userCognition] = await Promise.all([
            new RecordsStore(root).list(),
            new KnowledgeStore(root).listResult({ status: 'all', sort: 'id' }),
            new ExperienceStore(root).listResult({ status: 'all', sort: 'id' }),
            new OpenLoopsStore(root).list(),
            new UserStore(root).list(),
          ])
          const counts: LemonMemoryWorkspaceCounts = {
            records: records.length,
            knowledge: knowledge.items.length,
            experience: experience.items.length,
            openLoops: openLoops.items.length,
            userCognition: userCognition.items.length,
            total: 0,
          }
          counts.total =
            counts.records +
            counts.knowledge +
            counts.experience +
            counts.openLoops +
            counts.userCognition
          return { ...option, counts }
        } catch (error) {
          return {
            ...option,
            counts: null,
            error: error instanceof Error ? error.message : String(error),
          }
        }
      }),
    )
  }

  /**
   * 当前 session 最近若干条用户消息的分词分析。
   *
   * 优先直接读 live session 的事件，这样打开「分词检索」就能看到历史
   * 消息，不依赖 pre-step 是否已经记录过；读不到时退回 pre-step 缓存。
   * 只服务聊天视图调试 tab，没有消息时返回 null。
   */
  async tokenDebug(sessionId: string): Promise<LemonTokenDebugResult | null> {
    const settings = this.getContextSettings()
    if (!isRetrievalEnabled(settings) || !settings.showTokenDebug) return null
    const sessions = this.ctx.get('sessions') as
      | { get(id: string): { snapshotEvents?(): readonly DshSessionEvent[] } | undefined }
      | undefined
    let liveSamples: ReturnType<typeof recentUserQueries> = []
    try {
      liveSamples = recentUserQueries(sessions?.get(sessionId)?.snapshotEvents?.())
    } catch {
      // live session 还没就绪时退回 pre-step 缓存。
    }
    const cached = getLastQuery(sessionId)
    const samples =
      liveSamples.length > 0
        ? liveSamples
        : cached === undefined
          ? []
          : [{ query: cached.query, updatedAt: cached.updatedAt }]
    if (samples.length === 0) return null
    return diagnoseQueries(samples)
  }

  /** 指定 workspace 的记忆模块清单（面板用）。 */
  async catalog(workspaceId?: string): Promise<LemonMemoryCatalog> {
    const status = await this.status(workspaceId)
    if (!status.ok || status.memoryRoot === null) {
      return {
        status,
        generatedAt: new Date().toISOString(),
        modules: { records: [], knowledge: [], experience: [], openLoops: [], userCognition: [] },
        metrics: { records: [], knowledge: [], experience: [], openLoops: [], userCognition: [] },
        diagnostics: [
          {
            code: status.ok ? 'MEMORY_ROOT_NOT_FOUND' : 'WORKSPACE_NOT_FOUND',
            message: status.diagnostic ?? `未找到 ${this.memoryDir}/memory`,
          },
        ],
      }
    }

    const diagnostics: LemonMemoryCatalog['diagnostics'] = []

    const recordsStore = new RecordsStore(status.memoryRoot)
    const knowledgeStore = new KnowledgeStore(status.memoryRoot)
    const experienceStore = new ExperienceStore(status.memoryRoot)
    const openLoopsStore = new OpenLoopsStore(status.memoryRoot)
    const userStore = new UserStore(status.memoryRoot)

    const [recordsResult, knowledgeResult, experienceResult, openLoopsResult, userResult] =
      await Promise.allSettled([
        recordsStore.list(),
        knowledgeStore.listResult({ status: 'all', sort: 'id' }),
        experienceStore.listResult({ status: 'all', sort: 'id' }),
        openLoopsStore.list(),
        userStore.list(),
      ])

    let records: RecordSummary[] = []
    let knowledge: KnowledgeSummary[] = []
    let experience: ExperienceSummary[] = []
    let openLoops: OpenLoopSummary[] = []
    let userCognition: UserSummary[] = []
    if (recordsResult.status === 'fulfilled') {
      records = recordsResult.value
    } else {
      diagnostics.push({
        module: 'records',
        code: 'RECORDS_READ_FAILED',
        message: String(recordsResult.reason),
      })
    }
    if (knowledgeResult.status === 'fulfilled') {
      knowledge = knowledgeResult.value.items
      for (const item of knowledgeResult.value.diagnostics) {
        diagnostics.push({
          module: 'knowledge',
          code: 'KNOWLEDGE_READ_FAILED',
          message: `${item.path}: ${item.message}`,
        })
      }
    } else {
      diagnostics.push({
        module: 'knowledge',
        code: 'KNOWLEDGE_READ_FAILED',
        message: String(knowledgeResult.reason),
      })
    }
    if (experienceResult.status === 'fulfilled') {
      experience = experienceResult.value.items
      for (const item of experienceResult.value.diagnostics) {
        diagnostics.push({
          module: 'experience',
          code: 'EXPERIENCE_READ_FAILED',
          message: `${item.path}: ${item.message}`,
        })
      }
    } else {
      diagnostics.push({
        module: 'experience',
        code: 'EXPERIENCE_READ_FAILED',
        message: String(experienceResult.reason),
      })
    }
    if (openLoopsResult.status === 'fulfilled') {
      openLoops = openLoopsResult.value.items
      for (const item of openLoopsResult.value.diagnostics) {
        diagnostics.push({
          module: 'openLoops',
          code: 'OPEN_LOOP_READ_FAILED',
          message: `${item.path}: ${item.message}`,
        })
      }
    } else {
      diagnostics.push({
        module: 'openLoops',
        code: 'OPEN_LOOPS_READ_FAILED',
        message: String(openLoopsResult.reason),
      })
    }
    if (userResult.status === 'fulfilled') {
      userCognition = userResult.value.items
      for (const item of userResult.value.diagnostics) {
        diagnostics.push({
          module: 'userCognition',
          code: 'USER_COGNITION_READ_FAILED',
          message: `${item.path}: ${item.message}`,
        })
      }
    } else {
      diagnostics.push({
        module: 'userCognition',
        code: 'USER_COGNITION_LIST_FAILED',
        message: String(userResult.reason),
      })
    }

    return {
      status,
      generatedAt: new Date().toISOString(),
      modules: {
        records: records.map(recordSummary),
        knowledge: knowledge.map(knowledgeSummary),
        experience: experience.map(experienceSummary),
        openLoops: openLoops.map(openLoopSummary),
        userCognition: userCognition.map(userSummary),
      },
      metrics: {
        records: recordsMetrics(records),
        knowledge: knowledgeMetrics(knowledge),
        experience: experienceMetrics(experience),
        openLoops: openLoopMetrics(openLoops),
        userCognition: userMetrics(userCognition),
      },
      diagnostics,
    }
  }

  /** 按记忆库相对路径读取一条条目详情；读取本身不改变阅读数，只有智能体读取工具会累计。 */
  async read(
    path: string,
    workspaceId?: string,
  ): Promise<LemonMemoryEntryDetail> {
    const status = await this.status(workspaceId)
    const { module, name } = this.resolveEntryPath(status, path)

    if (module === 'knowledge') {
      const id = /^(K\d+)-/.exec(name)?.[1]
      if (!id) throw new Error(`不是知识文件：${path}`)
      const root = status.memoryRoot!
      const item = await new KnowledgeStore(root).get(id)
      return knowledgeDetail(item)
    }
    if (module === 'experience') {
      const id = /^(E\d+)-/.exec(name)?.[1]
      if (!id) throw new Error(`不是经验文件：${path}`)
      const root = status.memoryRoot!
      const item = await new ExperienceStore(root).get(id)
      return experienceDetail(item)
    }
    if (module === 'records') {
      const date = name.replace(/\.md$/, '')
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        throw new Error(`不是日记录文件：${path}`)
      }
      return recordDetail(await new RecordsStore(status.memoryRoot!).get(date))
    }
    if (module === 'open-loops') {
      const id = /^(OL-\d{4})-/.exec(name)?.[1]
      if (!id) throw new Error(`不是 open-loop 文件：${path}`)
      return openLoopDetail(await new OpenLoopsStore(status.memoryRoot!).get(id))
    }
    if (module === 'user') {
      const id = /^(U\d+)-/.exec(name)?.[1]
      if (!id) throw new Error(`不是用户认知文件：${path}`)
      return userDetail(await new UserStore(status.memoryRoot!).get(id))
    }
    throw new Error(`不支持的记忆模块：${module}`)
  }

  /** 修改一条知识/经验；路径随标题变化时返回新路径。 */
  async update(
    path: string,
    version: string,
    patch: LemonMemoryUpdatePatch,
    workspaceId?: string,
  ): Promise<LemonMemoryEntryDetail> {
    const status = await this.status(workspaceId)
    const { module, name } = this.resolveEntryPath(status, path)

    if (module === 'knowledge') {
      const id = /^(K\d+)-/.exec(name)?.[1]
      if (!id) throw new Error(`不是知识文件：${path}`)
      return knowledgeDetail(
        await new KnowledgeStore(status.memoryRoot!).update(id, version, patch),
      )
    }
    if (module === 'experience') {
      const id = /^(E\d+)-/.exec(name)?.[1]
      if (!id) throw new Error(`不是经验文件：${path}`)
      return experienceDetail(
        await new ExperienceStore(status.memoryRoot!).update(id, version, patch),
      )
    }
    throw new Error(`不支持的记忆模块：${module}`)
  }

  /** 删除一条知识/经验；需要匹配的版本号。 */
  async remove(path: string, version: string, workspaceId?: string): Promise<LemonMemoryRemoveResult> {
    const status = await this.status(workspaceId)
    const { module, name } = this.resolveEntryPath(status, path)

    if (module === 'knowledge') {
      const id = /^(K\d+)-/.exec(name)?.[1]
      if (!id) throw new Error(`不是知识文件：${path}`)
      const result = await new KnowledgeStore(status.memoryRoot!).remove(id, version)
      return { module: 'knowledge', ...result }
    }
    if (module === 'experience') {
      const id = /^(E\d+)-/.exec(name)?.[1]
      if (!id) throw new Error(`不是经验文件：${path}`)
      const result = await new ExperienceStore(status.memoryRoot!).remove(id, version)
      return { module: 'experience', ...result }
    }
    if (module === 'user') {
      const id = /^(U\d+)-/.exec(name)?.[1]
      if (!id) throw new Error(`不是用户认知文件：${path}`)
      const result = await new UserStore(status.memoryRoot!).remove(id, version)
      return { module: 'userCognition', ...result }
    }
    throw new Error(`不支持的记忆模块：${module}`)
  }

  async createRecord(
    input: LemonRecordCreateInput,
    workspaceId?: string,
  ): Promise<LemonRecordMutation> {
    return (await this.recordsStore(workspaceId)).create(input)
  }

  async appendRecord(
    input: LemonRecordAppendInput,
    workspaceId?: string,
  ): Promise<LemonRecordMutation> {
    return (await this.recordsStore(workspaceId)).append(input)
  }

  async editRecord(input: LemonRecordEditInput, workspaceId?: string): Promise<LemonRecordMutation> {
    return (await this.recordsStore(workspaceId)).edit(input)
  }

  async linkRecord(input: LemonRecordSessionInput, workspaceId?: string): Promise<LemonRecordMutation> {
    return (await this.recordsStore(workspaceId)).link(input)
  }

  async unlinkRecord(
    input: LemonRecordSessionInput,
    workspaceId?: string,
  ): Promise<LemonRecordMutation> {
    return (await this.recordsStore(workspaceId)).unlink(input)
  }

  async removeRecord(
    input: LemonRecordRemoveInput,
    workspaceId?: string,
  ): Promise<LemonMemoryRemoveResult> {
    const result = await (await this.recordsStore(workspaceId)).remove(input)
    return {
      module: 'records',
      id: result.date,
      path: result.path,
      version: result.version,
      deleted: true,
    }
  }

  async removeRecordEntry(
    input: LemonRecordEntryRemoveInput,
    workspaceId?: string,
  ): Promise<LemonRecordMutation> {
    return (await this.recordsStore(workspaceId)).removeEntry(input)
  }

  async createOpenLoop(
    input: LemonOpenLoopCreateInput,
    workspaceId?: string,
  ): Promise<LemonMemoryEntryDetail> {
    return openLoopDetail(await (await this.openLoopsStore(workspaceId)).create(input))
  }

  async updateOpenLoop(
    input: LemonOpenLoopUpdateInput,
    workspaceId?: string,
  ): Promise<LemonMemoryEntryDetail> {
    return openLoopDetail(await (await this.openLoopsStore(workspaceId)).update(input))
  }

  async reviewOpenLoop(
    input: LemonOpenLoopReviewInput,
    workspaceId?: string,
  ): Promise<LemonMemoryEntryDetail> {
    return openLoopDetail(await (await this.openLoopsStore(workspaceId)).recordReview(input))
  }

  async removeOpenLoop(
    input: LemonOpenLoopRemoveInput,
    workspaceId?: string,
  ): Promise<LemonMemoryRemoveResult> {
    const result = await (await this.openLoopsStore(workspaceId)).remove(input)
    return {
      module: 'openLoops',
      id: result.id,
      path: result.path,
      version: result.version,
      deleted: true,
    }
  }

  async moveOpenLoop(
    input: LemonOpenLoopMoveInput,
    workspaceId?: string,
  ): Promise<LemonMemoryEntryDetail> {
    return openLoopDetail(await (await this.openLoopsStore(workspaceId)).move(input))
  }

  async createUserCognition(
    input: LemonUserCreateInput,
    workspaceId?: string,
  ): Promise<LemonMemoryEntryDetail> {
    return userDetail(await (await this.userStore(workspaceId)).create(input))
  }

  async updateUserCognition(
    input: LemonUserUpdateInput,
    workspaceId?: string,
  ): Promise<LemonMemoryEntryDetail> {
    return userDetail(await (await this.userStore(workspaceId)).update(input))
  }

  async addUserSource(
    input: LemonUserSourceInput,
    workspaceId?: string,
  ): Promise<LemonMemoryEntryDetail> {
    return userDetail(await (await this.userStore(workspaceId)).addSource(input))
  }

  async confirmUserPattern(
    input: LemonUserConfirmInput,
    workspaceId?: string,
  ): Promise<LemonMemoryEntryDetail> {
    return userDetail(await (await this.userStore(workspaceId)).confirm(input))
  }

  async expireUserCognition(
    input: LemonUserExpireInput,
    workspaceId?: string,
  ): Promise<LemonMemoryEntryDetail> {
    return userDetail(await (await this.userStore(workspaceId)).expire(input))
  }

  /** 当前设置快照，供设置页回填。 */
  async getSettings(): Promise<LemonMemorySettings> {
    return {
      memoryDir: this.memoryDir,
      toolsMode: this.toolsMode,
      context: this.getContextSettings(),
    }
  }

  /** 只改上下文（volatile），不重载插件。 */
  async saveContext(context: LemonMemoryContextSettings): Promise<LemonMemoryContextSettings> {
    const settings = this.settingsService()
    const entry = this.loaderEntry()
    const ns = entry?.options.id
    if (settings === undefined || ns === undefined) {
      throw new Error('当前插件没有可写的配置入口')
    }
    await settings.update(ns, { context: normalizeContextSettings(context) })
    return this.getContextSettings()
  }

  /**
   * 写记忆目录与工具档位；普通 Config 字段，保存后重载 dsh-superlemon 宿主条目。
   * 先做一次 schema 校验再写，避免把非法值落盘。
   */
  async saveStatic(input: LemonMemoryStaticSettings): Promise<LemonMemorySaveStaticResult> {
    const memoryDir = normalizeMemoryDir(input.memoryDir)
    if (!MEMORY_TOOL_MODES.includes(input.toolsMode)) {
      throw new Error(`未知的工具档位：${String(input.toolsMode)}`)
    }
    const editor = this.ctx.get('configEditor') as ConfigEditorFace | undefined
    const entry = this.loaderEntry()
    if (editor === undefined || entry === undefined) {
      throw new Error('当前插件没有可写的配置入口')
    }
    const next = {
      ...((entry.options.config ?? {}) as Record<string, unknown>),
      memoryDir,
      toolsMode: input.toolsMode,
    }
    entry.fiber?.resolveConfig(next)
    void editor.edit(entry, () => next).catch((error: unknown) => {
      this.ctx.logger?.error?.('dsh-superlemon: 保存配置失败', error)
    })
    return { restarting: true }
  }

  /**
   * Remote 删除入口。
   *
   * Remote 命名空间服务自身有 remove(kind, method, token)，客户端不允许
   * 用 remove 作为远程方法名；对外用 removeEntry，内部仍复用 remove。
   */
  async removeEntry(
    path: string,
    version: string,
    workspaceId?: string,
  ): Promise<LemonMemoryRemoveResult> {
    return this.remove(path, version, workspaceId)
  }
}

markRemoteMethods(LemonMemoryService.prototype, [
  'getSettings',
  'saveContext',
  'saveStatic',
  'status',
  'workspaces',
  'workspaceForSession',
  'setWorkspaceActivation',
  'tokenDebug',
  'retrievalStatus',
  'retrievalRuns',
  'modelCatalog',
  'catalog',
  'searchEntries',
  'read',
  'update',
  'removeEntry',
  'createRecord',
  'appendRecord',
  'editRecord',
  'linkRecord',
  'unlinkRecord',
  'removeRecord',
  'removeRecordEntry',
  'createOpenLoop',
  'updateOpenLoop',
  'reviewOpenLoop',
  'removeOpenLoop',
  'moveOpenLoop',
  'createUserCognition',
  'updateUserCognition',
  'addUserSource',
  'confirmUserPattern',
  'expireUserCognition',
])
