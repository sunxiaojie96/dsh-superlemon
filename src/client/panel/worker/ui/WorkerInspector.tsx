/**
 * Worker 检查器：一个弹窗里按职责拆成「状态 / 运行 / 交付物 / 定义 / 配置」五块。
 *
 * 状态只看当前运行态和调度；运行按需加载完整 runs.jsonl；交付物按会话/运行
 * 分块展示；配置是设置页母版的受控表单 + 危险操作。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import {
  AlertTriangle,
  Bot,
  CalendarClock,
  Cpu,
  FileText,
  Folder,
  Loader2,
  Pencil,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

import type {
  WorkerAgentPresetOption,
  WorkerDefinitionResult,
  WorkerProcessResult,
  WorkerRunRecord,
} from '../../../../shared/worker.ts'
import type { DshModelCatalog } from '../../../data/dsh-model-catalog.ts'
import type { DesktopFilesClient } from '../../../data/desktop-files-client.ts'
import { DeleteAction } from '../../components/DeleteAction.tsx'
import { Markdown } from '../../components/Markdown.tsx'
import { DeliverableOpenButton } from './DeliverableOpenButton.tsx'
import { draftEquals, workerDraftOf } from '../model/draft.ts'
import {
  conversationText,
  deliverablesBySession,
  fill,
  formatClock,
  formatDuration,
  formatElapsed,
  lastRunText,
  memoryLabel,
  nextRunText,
  outcomeClass,
  outcomeKey,
  permissionLabel,
  presetLabel,
  runsPathOf,
  spaceLabel,
  workerTone,
  workerTriggerText,
} from '../model/format.ts'
import type { Translate } from '../model/format.ts'
import { runTriggerLabel } from '../../trigger/labels.ts'
import type { WorkerConfigDraft, WorkerView } from '../model/types.ts'
import { RunHistory } from './RunHistory.tsx'
import { WorkerActionLine } from './WorkerActionLine.tsx'
import { WorkerConfigForm } from './WorkerConfigForm.tsx'

const TABS = ['status', 'runs', 'deliverables', 'definition', 'config'] as const
type InspectorTab = (typeof TABS)[number]

interface WorkerInspectorProps {
  t: Translate
  worker: WorkerView
  now: number
  catalog: DshModelCatalog | null
  /** Agent 预设列表；null 表示宿主服务不可用或还没加载到。 */
  presets: readonly WorkerAgentPresetOption[] | null
  saving: boolean
  /** 已解析的头像 data URL；null 显示 Bot。 */
  avatarSrc: string | null
  avatarBusy: boolean
  onUploadAvatar: (file: File) => void
  onResetAvatar: () => void
  /** 该 Worker 的完整运行记录；null 表示还没加载。 */
  runs: readonly WorkerRunRecord[] | null
  runsLoading: boolean
  onLoadRuns: () => void
  onRefreshRuns: () => void
  /** 按需读取一次运行的执行过程。 */
  onLoadProcess: (run: WorkerRunRecord) => Promise<WorkerProcessResult>
  /** 读取 Worker 定义文件（默认 Worker.md），用于只读展示。 */
  onLoadDefinition: () => Promise<WorkerDefinitionResult>
  /** 宿主桌面文件打开能力；缺失时交付物不显示打开按钮。 */
  desktopFiles?: DesktopFilesClient | undefined
  onClose: () => void
  onStart: () => void
  /** 停止正在运行的 Worker。 */
  onStop: () => void
  onSave: (draft: WorkerConfigDraft) => void
  onRemove: () => void
}

interface SpecRow {
  label: string
  value: ReactNode
}

function SpecGroup({
  icon: Icon,
  title,
  rows,
}: {
  icon: LucideIcon
  title: string
  rows: readonly SpecRow[]
}) {
  return (
    <div className="dmp-wk-spec-group">
      <h4>
        <Icon size={12} strokeWidth={1.7} aria-hidden="true" />
        <span>{title}</span>
      </h4>
      <dl className="dmp-wk-spec-list">
        {rows.map((row) => (
          <div className="dmp-wk-spec" key={row.label}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

function workDirOf(worker: WorkerView): string {
  return worker.space === 'project'
    ? worker.workspace
    : `${worker.workspace.replace(/\/+$/, '')}/.lemon/workers/${worker.name}/workspace`
}

function effectiveModelText(
  t: Translate,
  worker: WorkerView,
  catalog: DshModelCatalog | null,
): string {
  if (worker.model !== null && worker.model.model !== '') {
    return `${worker.model.provider}/${worker.model.model}`
  }
  if (catalog === null) return t('wk.modelInherit')
  return fill(t('wk.effectiveModelInherited'), {
    model: `${catalog.default.provider}/${catalog.default.model}`,
  })
}

function effectivePresetText(
  t: Translate,
  worker: WorkerView,
  presets: readonly WorkerAgentPresetOption[] | null,
): string {
  if (worker.agentPreset === '') return t('wk.presetInherit')
  const preset = presets?.find((item) => item.id === worker.agentPreset)
  return presetLabel(t, preset ?? { id: worker.agentPreset })
}

function conversationRuleText(t: Translate, conversation: WorkerView['conversation']): string {
  const age = conversation.maxAgeHours === null
    ? t('wk.conversationAgeUnlimited')
    : fill(t('wk.conversationAgeValue'), { n: conversation.maxAgeHours })
  const runs = conversation.maxRuns === null
    ? t('wk.conversationRunsUnlimited')
    : fill(t('wk.conversationRunsValue'), { n: conversation.maxRuns })
  const failure = t(
    conversation.onFailure === 'reuse'
      ? 'wk.conversationOnFailureReuse'
      : 'wk.conversationOnFailureFresh',
  )
  return fill(t('wk.conversationRule'), { age, runs, failure })
}

function sessionWorkspaceText(t: Translate, worker: WorkerView): string {
  if (worker.sessionWorkspace === 'none') return t('wk.sessionWorkspaceNone')
  return fill(t('wk.sessionWorkspaceAttached'), {
    name: worker.sessionWorkspaceName === '' ? worker.name : worker.sessionWorkspaceName,
  })
}

export function WorkerInspector({
  t,
  worker,
  now,
  catalog,
  presets,
  saving,
  avatarSrc,
  avatarBusy,
  onUploadAvatar,
  onResetAvatar,
  runs,
  runsLoading,
  onLoadRuns,
  onRefreshRuns,
  onLoadProcess,
  onLoadDefinition,
  desktopFiles,
  onClose,
  onStart,
  onStop,
  onSave,
  onRemove,
}: WorkerInspectorProps) {
  const [tab, setTab] = useState<InspectorTab>('status')
  const [draft, setDraft] = useState<WorkerConfigDraft>(() => workerDraftOf(worker))
  const [canOpenFiles, setCanOpenFiles] = useState(false)
  const [definition, setDefinition] = useState<WorkerDefinitionResult | null>(null)
  const [definitionLoading, setDefinitionLoading] = useState(false)
  const [definitionError, setDefinitionError] = useState<string | null>(null)
  const definitionRequest = useRef(0)
  const bodyRef = useRef<HTMLDivElement>(null)

  const dirty = !draftEquals(draft, workerDraftOf(worker))
  const running = worker.running
  const canStart = worker.enabled && worker.problems.length === 0 && !running
  const tone = workerTone(worker)
  const elapsed = worker.startedAt === null ? '—' : formatElapsed(worker.startedAt, now)
  const deliverableSessions = runs === null ? [] : deliverablesBySession(runs)
  const deliverableCount = deliverableSessions.reduce((sum, session) => sum + session.total, 0)
  const disabledReason = worker.problems.length > 0 ? worker.problems[0] : undefined

  const requestClose = useCallback((): void => {
    if (dirty && !window.confirm(t('wk.discardConfirm'))) return
    onClose()
  }, [dirty, onClose, t])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') requestClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [requestClose])

  useEffect(() => {
    if (desktopFiles === undefined) {
      setCanOpenFiles(false)
      return
    }
    let cancelled = false
    void desktopFiles
      .canOpen()
      .then((value) => {
        if (!cancelled) setCanOpenFiles(value)
      })
      .catch(() => {
        if (!cancelled) setCanOpenFiles(false)
      })
    return () => {
      cancelled = true
    }
  }, [desktopFiles])

  useEffect(() => () => {
    definitionRequest.current += 1
  }, [])

  const loadDefinition = useCallback(async (): Promise<void> => {
    const request = definitionRequest.current + 1
    definitionRequest.current = request
    setDefinitionLoading(true)
    setDefinitionError(null)
    try {
      const result = await onLoadDefinition()
      if (definitionRequest.current !== request) return
      setDefinition(result)
    } catch (caught) {
      if (definitionRequest.current !== request) return
      setDefinition(null)
      setDefinitionError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      if (definitionRequest.current === request) setDefinitionLoading(false)
    }
  }, [onLoadDefinition])

  const selectTab = (next: InspectorTab): void => {
    setTab(next)
    if ((next === 'runs' || next === 'deliverables') && runs === null) onLoadRuns()
    if (next === 'definition' && definition === null && !definitionLoading) void loadDefinition()
    if (bodyRef.current !== null) bodyRef.current.scrollTop = 0
  }

  const onTabKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const index = TABS.indexOf(tab)
    let next = index
    if (event.key === 'ArrowRight') next = (index + 1) % TABS.length
    else if (event.key === 'ArrowLeft') next = (index - 1 + TABS.length) % TABS.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = TABS.length - 1
    else return
    event.preventDefault()
    const id: InspectorTab = TABS[next] ?? 'status'
    selectTab(id)
    document.getElementById(`dmp-wk-tab-${id}`)?.focus()
  }

  return (
    <div className="dmp-wk-overlay" onClick={requestClose}>
      <div
        className="dmp-wk-modal dmp-wk-inspector"
        role="dialog"
        aria-modal="true"
        aria-label={t('wk.detailTitle')}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="dmp-wk-modal-head">
          <div className="dmp-wk-modal-titlewrap">
            {avatarSrc === null ? (
              <span className="dmp-wk-modal-icon" aria-hidden="true">
                <Bot size={21} strokeWidth={1.7} />
              </span>
            ) : (
              <img className="dmp-wk-modal-avatar" src={avatarSrc} alt="" draggable={false} />
            )}
            <div>
              <h3>{worker.name}</h3>
              <p>{worker.description === '' ? t('wk.noDescription') : worker.description}</p>
            </div>
          </div>
          <button type="button" className="dmp-wk-modal-close" aria-label={t('wk.close')} onClick={requestClose}>
            <X size={16} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </header>

        <div className="dmp-wk-itabs" role="tablist" aria-label={t('wk.detailTitle')} onKeyDown={onTabKeyDown}>
          <button
            type="button"
            id="dmp-wk-tab-status"
            role="tab"
            aria-selected={tab === 'status'}
            aria-controls="dmp-wk-panel-status"
            tabIndex={tab === 'status' ? 0 : -1}
            className={tab === 'status' ? 'dmp-wk-itab is-active' : 'dmp-wk-itab'}
            onClick={() => selectTab('status')}
          >
            {t('wk.status')}
          </button>
          <button
            type="button"
            id="dmp-wk-tab-runs"
            role="tab"
            aria-selected={tab === 'runs'}
            aria-controls="dmp-wk-panel-runs"
            tabIndex={tab === 'runs' ? 0 : -1}
            className={tab === 'runs' ? 'dmp-wk-itab is-active' : 'dmp-wk-itab'}
            onClick={() => selectTab('runs')}
          >
            {t('wk.tabRuns')}
            {runs === null ? null : <span className="dmp-wk-itab-count">{runs.length}</span>}
          </button>
          <button
            type="button"
            id="dmp-wk-tab-deliverables"
            role="tab"
            aria-selected={tab === 'deliverables'}
            aria-controls="dmp-wk-panel-deliverables"
            tabIndex={tab === 'deliverables' ? 0 : -1}
            className={tab === 'deliverables' ? 'dmp-wk-itab is-active' : 'dmp-wk-itab'}
            onClick={() => selectTab('deliverables')}
          >
            {t('wk.deliverables')}
            {runs === null ? null : <span className="dmp-wk-itab-count">{deliverableCount}</span>}
          </button>
          <button
            type="button"
            id="dmp-wk-tab-definition"
            role="tab"
            aria-selected={tab === 'definition'}
            aria-controls="dmp-wk-panel-definition"
            tabIndex={tab === 'definition' ? 0 : -1}
            className={tab === 'definition' ? 'dmp-wk-itab is-active' : 'dmp-wk-itab'}
            onClick={() => selectTab('definition')}
          >
            {t('wk.tabDefinition')}
          </button>
          <button
            type="button"
            id="dmp-wk-tab-config"
            role="tab"
            aria-selected={tab === 'config'}
            aria-controls="dmp-wk-panel-config"
            tabIndex={tab === 'config' ? 0 : -1}
            className={tab === 'config' ? 'dmp-wk-itab is-active' : 'dmp-wk-itab'}
            onClick={() => selectTab('config')}
          >
            {t('wk.tabConfig')}
            {dirty ? <span className="dmp-wk-itab-dot" title={t('wk.unsaved')} aria-label={t('wk.unsaved')} /> : null}
          </button>
        </div>

        <div className="dmp-wk-modal-body" ref={bodyRef}>
          {tab === 'status' ? (
            <div role="tabpanel" id="dmp-wk-panel-status" aria-labelledby="dmp-wk-tab-status">
              <div className={`dmp-wk-banner is-${tone}`}>
                {running ? (
                  <>
                    <Loader2 size={13} className="dmp-wk-spin" aria-hidden="true" />
                    <span>{fill(t('wk.runningNow'), { time: elapsed })}</span>
                  </>
                ) : (
                  <>
                    <span className="dmp-wk-banner-label">
                      {!worker.enabled ? t('wk.closed') : t('wk.lastRun')}
                    </span>
                    <span>
                      {worker.lastRunAt === null ? t('wk.neverRun') : formatClock(worker.lastRunAt)}
                      {worker.lastOutcome === null ? '' : ` · ${t(outcomeKey(worker.lastOutcome))}`}
                    </span>
                    {worker.lastDurationMs === null ? null : (
                      <span className="dmp-wk-banner-meta">
                        {t('wk.duration')} {formatDuration(worker.lastDurationMs)}
                      </span>
                    )}
                  </>
                )}
              </div>
              {running && worker.latestAction !== null ? (
                <WorkerActionLine t={t} action={worker.latestAction} className="is-inspector" />
              ) : null}

              {worker.problems.length === 0 ? null : (
                <ul className="dmp-wk-problems">
                  {worker.problems.map((problem) => (
                    <li key={problem}>
                      <AlertTriangle size={11} strokeWidth={2} aria-hidden="true" />
                      <span>{problem}</span>
                    </li>
                  ))}
                </ul>
              )}

              <section className="dmp-wk-section">
                <h3>{t('wk.statusInfo')}</h3>
                <div className="dmp-wk-specs is-single">
                  <SpecGroup
                    icon={CalendarClock}
                    title={t('wk.groupRun')}
                    rows={[
                      { label: t('wk.kvSchedule'), value: workerTriggerText(t, worker) },
                      { label: t('wk.kvNextRun'), value: nextRunText(t, worker) },
                      { label: t('wk.kvLastRun'), value: lastRunText(t, worker) },
                      { label: t('wk.kvDuration'), value: formatDuration(worker.lastDurationMs) },
                    ]}
                  />
                </div>
              </section>

              <section className="dmp-wk-section">
                <h3>{t('wk.effectiveConfig')}</h3>
                <div className="dmp-wk-specs is-single">
                  <SpecGroup
                    icon={CalendarClock}
                    title={t('wk.groupRunRules')}
                    rows={[
                      {
                        label: t('wk.kvTimeout'),
                        value: fill(t('wk.minutes'), { n: worker.timeoutMinutes }),
                      },
                      {
                        label: t('wk.kvMaxRuns'),
                        value: worker.maxRunsPerDay === 0
                          ? t('wk.maxRunsNone')
                          : fill(t('wk.maxRunsCount'), { n: worker.maxRunsPerDay }),
                      },
                      {
                        label: t('wk.kvConversation'),
                        value: conversationText(t, worker),
                      },
                      ...(worker.conversation.reuse
                        ? [{
                          label: t('wk.kvConversationRule'),
                          value: conversationRuleText(t, worker.conversation),
                        }]
                        : []),
                    ]}
                  />
                  <SpecGroup
                    icon={Cpu}
                    title={t('wk.groupModel')}
                    rows={[
                      {
                        label: t('wk.kvModel'),
                        value: effectiveModelText(t, worker, catalog),
                      },
                      {
                        label: t('wk.kvPreset'),
                        value: effectivePresetText(t, worker, presets),
                      },
                    ]}
                  />
                  <SpecGroup
                    icon={ShieldCheck}
                    title={t('wk.groupAccess')}
                    rows={[
                      {
                        label: t('wk.kvSpace'),
                        value: spaceLabel(t, worker.space),
                      },
                      {
                        label: t('wk.kvWorkDir'),
                        value: <code>{workDirOf(worker)}</code>,
                      },
                      {
                        label: t('wk.kvSessionWorkspace'),
                        value: sessionWorkspaceText(t, worker),
                      },
                      {
                        label: t('wk.kvMemory'),
                        value: memoryLabel(t, worker.memory),
                      },
                      {
                        label: t('wk.kvPermission'),
                        value: permissionLabel(t, worker.permission),
                      },
                    ]}
                  />
                </div>
              </section>
            </div>
          ) : null}

          {tab === 'runs' ? (
            <div role="tabpanel" id="dmp-wk-panel-runs" aria-labelledby="dmp-wk-tab-runs">
              {runsLoading && runs === null ? (
                <p className="dmp-wk-runs-empty">{t('wk.runsLoading')}</p>
              ) : runs === null ? (
                <div className="dmp-wk-runs-empty">
                  <p>{t('wk.runsEmpty')}</p>
                  <button type="button" className="dmp-wk-btn is-ghost" onClick={onLoadRuns}>
                    {t('wk.retry')}
                  </button>
                </div>
              ) : (
                <RunHistory t={t} runs={runs} filePath={runsPathOf(worker)} onLoadProcess={onLoadProcess} />
              )}
            </div>
          ) : null}

          {tab === 'deliverables' ? (
            <div role="tabpanel" id="dmp-wk-panel-deliverables" aria-labelledby="dmp-wk-tab-deliverables">
              {runsLoading && runs === null ? (
                <p className="dmp-wk-runs-empty">{t('wk.runsLoading')}</p>
              ) : runs === null ? (
                <div className="dmp-wk-runs-empty">
                  <p>{t('wk.runsEmpty')}</p>
                  <button type="button" className="dmp-wk-btn is-ghost" onClick={onLoadRuns}>
                    {t('wk.retry')}
                  </button>
                </div>
              ) : deliverableSessions.length === 0 ? (
                <p className="dmp-wk-runs-empty">{t('wk.deliverablesEmpty')}</p>
              ) : (
                <div className="dmp-wk-deliverable-sessions">
                  {deliverableSessions.map((session) => (
                    <section key={session.sessionId} className="dmp-wk-deliverable-session">
                      <header className="dmp-wk-deliverable-session-head">
                        <div className="dmp-wk-deliverable-session-id" title={session.sessionId}>
                          <span>{t('wk.kvSessionId')}</span>
                          <code>{session.sessionId}</code>
                        </div>
                        <div className="dmp-wk-deliverable-session-meta">
                          {session.runs.length > 1 ? (
                            <span>
                              {fill(t('wk.deliverableSessionRuns'), { n: session.runs.length })}
                            </span>
                          ) : null}
                          <span>{fill(t('wk.deliverableCount'), { n: session.total })}</span>
                        </div>
                      </header>
                      {session.runs.map(({ record: run, deliverables }) => {
                        const summary = run.text.trim() !== '' ? run.text : run.note
                        return (
                          <div key={run.runId} className="dmp-wk-deliverable-run">
                            <div className="dmp-wk-deliverable-run-head">
                              <span className={`dmp-wk-outcome is-${outcomeClass(run.outcome)}`}>
                                {t(outcomeKey(run.outcome))}
                              </span>
                              <span className="dmp-wk-run-time">{formatClock(run.ts)}</span>
                              <span className="dmp-wk-run-trigger">
                                {runTriggerLabel(t, run.trigger, run.triggerAfter, run.triggerOn)}
                              </span>
                            </div>
                            {summary === '' ? null : (
                              <p className="dmp-wk-deliverable-run-summary">{summary}</p>
                            )}
                            <ul className="dmp-wk-deliverables is-standalone">
                              {deliverables.map((item) => (
                                <li key={item.path}>
                                  <Sparkles size={13} strokeWidth={1.6} aria-hidden="true" />
                                  <div className="dmp-wk-deliverable-body">
                                    <code className="dmp-wk-deliverable-path">{item.path}</code>
                                    {item.description === undefined ? null : (
                                      <span className="dmp-wk-deliverable-desc">
                                        {item.description}
                                      </span>
                                    )}
                                  </div>
                                  {canOpenFiles && desktopFiles !== undefined ? (
                                    <DeliverableOpenButton
                                      t={t}
                                      desktop={desktopFiles}
                                      path={item.path}
                                    />
                                  ) : null}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )
                      })}
                    </section>
                  ))}
                </div>
              )}
            </div>
          ) : null}

          {tab === 'definition' ? (
            <div role="tabpanel" id="dmp-wk-panel-definition" aria-labelledby="dmp-wk-tab-definition">
              {definitionLoading ? (
                <p className="dmp-wk-runs-empty">{t('wk.definitionLoading')}</p>
              ) : definitionError !== null ? (
                <div className="dmp-wk-runs-empty">
                  <p className="dmp-wk-definition-error">
                    {fill(t('wk.definitionError'), { message: definitionError })}
                  </p>
                  <button type="button" className="dmp-wk-btn is-ghost" onClick={() => void loadDefinition()}>
                    {t('wk.retry')}
                  </button>
                </div>
              ) : definition === null ? (
                <div className="dmp-wk-runs-empty">
                  <p>{t('wk.definitionLoading')}</p>
                  <button type="button" className="dmp-wk-btn is-ghost" onClick={() => void loadDefinition()}>
                    {t('wk.retry')}
                  </button>
                </div>
              ) : (
                <div className="dmp-wk-definition-card">
                  <div className="dmp-wk-definition-head">
                    <span className="dmp-wk-definition-file">
                      <FileText size={13} strokeWidth={1.7} aria-hidden="true" />
                      <code>{definition.file}</code>
                    </span>
                    <span className="dmp-wk-definition-badge">{t('wk.definitionReadonly')}</span>
                  </div>
                  {definition.content.trim() === '' ? (
                    <p className="dmp-wk-runs-empty">{t('wk.definitionEmpty')}</p>
                  ) : (
                    <div className="dmp-wk-definition-body">
                      <Markdown source={definition.content} />
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : null}

          {tab === 'config' ? (
            <div role="tabpanel" id="dmp-wk-panel-config" aria-labelledby="dmp-wk-tab-config">
              <WorkerConfigForm
                t={t}
                worker={worker}
                catalog={catalog}
                presets={presets}
                draft={draft}
                avatarSrc={avatarSrc}
                avatarBusy={avatarBusy}
                onUploadAvatar={onUploadAvatar}
                onResetAvatar={onResetAvatar}
                onChange={(change) => setDraft((value) => ({ ...value, ...change }))}
              />
              <p className="dmp-wk-preview-note">
                <Sparkles size={12} strokeWidth={1.9} aria-hidden="true" />
                <span>{t('wk.saveNote')}</span>
              </p>
              <section className="dmp-wk-section">
                <div className="dmp-wk-specs is-single">
                  <SpecGroup
                    icon={Folder}
                    title={t('wk.groupEnv')}
                    rows={[
                      { label: t('wk.kvWorkspace'), value: <code>{worker.workspace}</code> },
                    ]}
                  />
                </div>
              </section>
              <section className="dmp-wk-danger">
                <div className="dmp-wk-danger-text">
                  <h3>{t('wk.deleteZoneTitle')}</h3>
                  <p>{fill(t('wk.deleteZoneHint'), { name: worker.name })}</p>
                </div>
                {running ? (
                  <button
                    type="button"
                    className="dmp-wk-btn is-danger"
                    disabled
                    title={t('wk.deleteRunningHint')}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                    <span>{t('wk.delete')}</span>
                  </button>
                ) : (
                  <DeleteAction
                    label={t('wk.delete')}
                    message={fill(t('wk.deleteConfirm'), { name: worker.name })}
                    onConfirm={onRemove}
                    t={t}
                    triggerClassName="dmp-wk-btn is-danger"
                    iconSize={13}
                    text={t('wk.delete')}
                  />
                )}
              </section>
            </div>
          ) : null}
        </div>

        <footer className="dmp-wk-modal-actions">
          {tab === 'status' ? (
            <>
              <button type="button" className="dmp-wk-btn" onClick={() => selectTab('config')}>
                <Pencil size={13} aria-hidden="true" />
                <span>{t('wk.editConfig')}</span>
              </button>
              <button type="button" className="dmp-wk-btn is-ghost" onClick={requestClose}>
                {t('wk.close')}
              </button>
              <span className="dmp-wk-actions-spacer" />
              <button
                type="button"
                className="dmp-wk-btn is-primary"
                disabled={!running && !canStart}
                title={running ? t('wk.stopTitle') : canStart ? t('wk.startTitle') : disabledReason ?? t('wk.startTitle')}
                onClick={running ? onStop : onStart}
              >
                {running ? (
                  <Square size={12} aria-hidden="true" />
                ) : (
                  <Play size={13} aria-hidden="true" />
                )}
                <span>{running ? t('wk.stop') : t('wk.startTitle')}</span>
              </button>
            </>
          ) : null}

          {tab === 'config' ? (
            <>
              <button type="button" className="dmp-wk-btn is-ghost" onClick={requestClose}>
                {t('wk.cancel')}
              </button>
              <span className="dmp-wk-actions-spacer" />
              <button
                type="button"
                className="dmp-wk-btn is-primary"
                disabled={!dirty || saving}
                onClick={() => onSave(draft)}
              >
                {saving ? t('wk.saving') : t('wk.save')}
              </button>
            </>
          ) : null}

          {tab === 'runs' ? (
            <>
              <button type="button" className="dmp-wk-btn" onClick={onRefreshRuns} disabled={runsLoading}>
                <RefreshCw
                  size={13}
                  strokeWidth={1.9}
                  className={runsLoading ? 'dmp-wk-spin' : undefined}
                  aria-hidden="true"
                />
                <span>{t('wk.refresh')}</span>
              </button>
              <span className="dmp-wk-actions-spacer" />
              <button type="button" className="dmp-wk-btn is-ghost" onClick={requestClose}>
                {t('wk.close')}
              </button>
            </>
          ) : null}

          {tab === 'deliverables' ? (
            <>
              <button type="button" className="dmp-wk-btn" onClick={onRefreshRuns} disabled={runsLoading}>
                <RefreshCw
                  size={13}
                  strokeWidth={1.9}
                  className={runsLoading ? 'dmp-wk-spin' : undefined}
                  aria-hidden="true"
                />
                <span>{t('wk.refresh')}</span>
              </button>
              <span className="dmp-wk-actions-spacer" />
              <button type="button" className="dmp-wk-btn is-ghost" onClick={requestClose}>
                {t('wk.close')}
              </button>
            </>
          ) : null}

          {tab === 'definition' ? (
            <>
              <button
                type="button"
                className="dmp-wk-btn"
                onClick={() => void loadDefinition()}
                disabled={definitionLoading}
              >
                <RefreshCw
                  size={13}
                  strokeWidth={1.9}
                  className={definitionLoading ? 'dmp-wk-spin' : undefined}
                  aria-hidden="true"
                />
                <span>{t('wk.refresh')}</span>
              </button>
              <span className="dmp-wk-actions-spacer" />
              <button type="button" className="dmp-wk-btn is-ghost" onClick={requestClose}>
                {t('wk.close')}
              </button>
            </>
          ) : null}
        </footer>
      </div>
    </div>
  )
}
