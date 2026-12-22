/** 设置页：工作区、Agent 工具、首轮信息注入、检索模式、对话检索注入。左说明、右控件，组标题在卡片外。 */

import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  Ban,
  Cpu,
  Eye,
  FolderCog,
  LoaderCircle,
  PencilLine,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  Sunrise,
  Wrench,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { LemonMemoryClient } from '../../../data/lemon-memory-client.ts'
import type { DshModelCatalog, DshModelCatalogClient } from '../../../data/dsh-model-catalog.ts'
import type {
  LemonMemoryRetrievalSettings,
  LemonMemorySettings,
  MemoryToolMode,
} from '../../../../shared/settings.ts'
import {
  applyRetrievalGate,
  CONTEXT_BUDGET_MAX,
  CONTEXT_BUDGET_MIN,
  CONTEXT_DEDUPE_WINDOW_MAX,
  MEMORY_TOOL_MODES,
  RETRIEVAL_CONTEXT_TURNS_MAX,
  RETRIEVAL_TIMEOUT_SECONDS_DEFAULT,
  RETRIEVAL_TIMEOUT_SECONDS_MAX,
  RETRIEVAL_TIMEOUT_SECONDS_MIN,
} from '../../../../shared/settings.ts'
import { useSettings } from '../data/useSettings.ts'
import { clampBudget, clampDedupeWindow } from '../model.ts'
import { WorkspacePicker } from '../../components/WorkspacePicker.tsx'
import {
  ChipToggle,
  Segmented,
  SettingGroup,
  SettingNote,
  SettingRow,
  Slider,
  Switch,
} from './controls.tsx'

interface SettingsViewProps {
  memory: LemonMemoryClient
  t: (key: string) => string
  onBack: () => void
  modelCatalog?: DshModelCatalogClient | undefined
  /** 当前查看的工作区；设置页和标题栏共用同一个选择状态。 */
  workspaceId?: string | undefined
  workspaceTitle?: string | undefined
  onWorkspaceChange: (id: string, title: string) => void
}

const LAYERS = ['user', 'loops', 'knowledge', 'records'] as const

/** 档位图标顺着权限梯度走：禁用 → 只读 → 可写 → 全量。 */
const TOOL_ICONS: Record<MemoryToolMode, LucideIcon> = {
  off: Ban,
  read: Eye,
  write: PencilLine,
  full: ShieldCheck,
}

function modelValueOf(retrieval: LemonMemoryRetrievalSettings): string {
  return retrieval.provider === '' || retrieval.model === ''
    ? ''
    : `${retrieval.provider}/${retrieval.model}`
}

function parseModelValue(value: string): Pick<LemonMemoryRetrievalSettings, 'provider' | 'model'> {
  const trimmed = value.trim()
  if (trimmed === '') return { provider: '', model: '' }
  const slash = trimmed.indexOf('/')
  if (slash <= 0) return { provider: trimmed, model: '' }
  return { provider: trimmed.slice(0, slash), model: trimmed.slice(slash + 1) }
}

function catalogModel(
  catalog: DshModelCatalog | null | undefined,
  provider: string,
  model: string,
): DshModelCatalog['groups'][number]['models'][number] | undefined {
  return catalog?.groups.find((group) => group.id === provider)?.models.find((item) => item.id === model)
}

function clampTimeoutSeconds(value: number): number {
  if (!Number.isFinite(value)) return RETRIEVAL_TIMEOUT_SECONDS_DEFAULT
  return Math.max(
    RETRIEVAL_TIMEOUT_SECONDS_MIN,
    Math.min(RETRIEVAL_TIMEOUT_SECONDS_MAX, Math.round(value)),
  )
}

export function SettingsView({
  memory,
  t,
  onBack,
  modelCatalog,
  workspaceId,
  workspaceTitle,
  onWorkspaceChange,
}: SettingsViewProps) {
  const settings = useSettings(memory)
  const { draft, saved } = settings
  const busy = settings.status === 'saving' || settings.status === 'restarting'
  const [catalog, setCatalog] = useState<DshModelCatalog | null | undefined>(undefined)
  const [catalogAttempt, setCatalogAttempt] = useState(0)

  useEffect(() => {
    let alive = true
    if (modelCatalog === undefined) {
      setCatalog(null)
      return () => {
        alive = false
      }
    }
    void modelCatalog.load().then((value) => {
      if (alive) setCatalog(value)
    }).catch(() => {
      if (alive) setCatalog(null)
    })
    return () => {
      alive = false
    }
  }, [modelCatalog, catalogAttempt])

  if (settings.loading) {
    return (
      <div className="dmp-set">
        <div className="dmp-set-loading">
          <LoaderCircle size={18} className="is-spinning" aria-hidden="true" />
          <span>{t('settings.loading')}</span>
        </div>
      </div>
    )
  }

  if (draft === null || saved === null) {
    return (
      <div className="dmp-set">
        <div className="dmp-set-load-failed" role="alert">
          <AlertTriangle size={18} aria-hidden="true" />
          <div>
            <strong>{t('settings.loadFailed')}</strong>
            {settings.error === null ? null : <p>{settings.error}</p>}
          </div>
          <button type="button" className="dmp-btn-ghost" onClick={() => void settings.reload()}>
            {t('settings.retry')}
          </button>
        </div>
      </div>
    )
  }

  const update = (patch: (current: LemonMemorySettings) => LemonMemorySettings): void => {
    settings.updateDraft(patch)
  }

  const setLayer = (layer: keyof LemonMemorySettings['context']['layers'], value: boolean): void => {
    update((current) => ({
      ...current,
      context: { ...current.context, layers: { ...current.context.layers, [layer]: value } },
    }))
  }

  /**
   * 两个注入开关共同决定内部总开关 enabled：都关才关，避免多一个重复的总开关。
   * 关闭对话检索时，卡片与「分词检索」详情等内部子开关也一并关闭。
   */
  const setContextFlag = (key: 'brief' | 'related', value: boolean): void => {
    update((current) => {
      const context =
        key === 'brief'
          ? { ...current.context, brief: value }
          : { ...current.context, related: value }
      const enabled = context.brief || context.related
      return {
        ...current,
        context: applyRetrievalGate({ ...context, enabled }),
      }
    })
  }

  const briefOff = !draft.context.brief
  const relatedOff = !draft.context.related
  const savedContext = saved.context
  const briefDirty =
    settings.contextDirty &&
    savedContext !== undefined &&
    (draft.context.brief !== savedContext.brief ||
      draft.context.budget !== savedContext.budget ||
      JSON.stringify(draft.context.layers) !== JSON.stringify(savedContext.layers))
  const relatedDirty =
    settings.contextDirty &&
    savedContext !== undefined &&
    (draft.context.related !== savedContext.related ||
      draft.context.dedupeWindow !== savedContext.dedupeWindow ||
      draft.context.showTokenDebug !== savedContext.showTokenDebug)
  const retrievalDirty =
    settings.contextDirty &&
    savedContext !== undefined &&
    JSON.stringify(draft.context.retrieval) !== JSON.stringify(savedContext.retrieval)

  const retrieval = draft.context.retrieval
  const memoryActivityDirty = draft.context.showMemoryActivity !== saved.context.showMemoryActivity
  const setRetrieval = (patch: Partial<LemonMemoryRetrievalSettings>): void => {
    update((current) => ({
      ...current,
      context: {
        ...current.context,
        retrieval: { ...current.context.retrieval, ...patch },
      },
    }))
  }
  const modelValue = modelValueOf(retrieval)
  const selectedModel = catalogModel(catalog, retrieval.provider, retrieval.model)
  const inheritedModel = retrieval.provider === '' && retrieval.model === ''
    ? catalogModel(catalog, catalog?.default.provider ?? '', catalog?.default.model ?? '')
    : undefined
  const effectiveModel = selectedModel ?? inheritedModel
  const efforts = effectiveModel?.reasoning?.efforts ?? []
  const effortIds = efforts.map((effort) => effort.id)
  const requestedEffort = retrieval.reasoningEffort.trim()
  const effortUnsupported = requestedEffort !== ''
    && effortIds.length > 0
    && !effortIds.includes(requestedEffort)
  const fallbackEffort = effectiveModel?.reasoning?.defaultEffort ?? effortIds[0] ?? ''
  const fallbackEffortName = efforts.find((effort) => effort.id === fallbackEffort)?.name ?? fallbackEffort
  const effortOptions = efforts.some((effort) => effort.id === retrieval.reasoningEffort)
    ? efforts
    : [{ id: retrieval.reasoningEffort, name: retrieval.reasoningEffort }, ...efforts]
  const effortHint = effortUnsupported
    ? t('settings.retrieval.effortUnsupported')
        .replace('{effort}', requestedEffort)
        .replace('{fallback}', fallbackEffortName)
    : t('settings.retrieval.effortHint')
  const errorText =
    settings.status === 'error'
      ? settings.error === '__restart_timeout__'
        ? t('settings.timeout')
        : `${t('settings.error')}: ${settings.error ?? ''}`
      : null

  return (
    <div className="dmp-set">
      <div className="dmp-set-head">
        <button
          type="button"
          className="dmp-set-back"
          onClick={onBack}
          disabled={settings.status === 'saving'}
          aria-label={t('settings.back')}
        >
          <ArrowLeft size={15} strokeWidth={1.8} aria-hidden="true" />
        </button>
        <div className="dmp-set-head-text">
          <h2 className="dmp-set-head-title">{t('settings.title')}</h2>
          <p className="dmp-set-head-sub">{t('settings.subtitle')}</p>
        </div>
        {settings.dirty ? <span className="dmp-set-dirty">{t('settings.dirty')}</span> : null}
      </div>

      <div className="dmp-set-scroll">
        <div className="dmp-set-body">
          {settings.status === 'restarting' ? (
            <div className="dmp-set-banner is-busy" role="status">
              <LoaderCircle size={14} className="is-spinning" aria-hidden="true" />
              <span>{t('settings.restarting')}</span>
            </div>
          ) : null}
          {settings.status === 'restarted' ? (
            <div className="dmp-set-banner is-ok" role="status">
              <span>{t('settings.restarted')}</span>
              <button
                type="button"
                className="dmp-btn-ghost"
                onClick={() => window.location.reload()}
              >
                {t('settings.reload')}
              </button>
            </div>
          ) : null}

          <SettingGroup
            title={t('settings.group.workspace')}
            hint={t('settings.group.workspace.hint')}
            icon={FolderCog}
          >
            <SettingRow
              className="dmp-set-row-workspace"
              title={t('settings.workspace.title')}
              hint={t('settings.workspace.hint')}
              control={
                <WorkspacePicker
                  t={t}
                  memory={memory}
                  workspaceId={workspaceId}
                  workspaceTitle={workspaceTitle}
                  onChange={onWorkspaceChange}
                  variant="settings"
                />
              }
            />
          </SettingGroup>

          <SettingGroup
            title={t('settings.group.tools')}
            hint={t('settings.group.tools.hint')}
            icon={Wrench}
            dirty={settings.staticDirty || memoryActivityDirty}
          >
            <SettingRow
              title={t('settings.tools.mode')}
              hint={t(`settings.tools.${draft.toolsMode}.desc`)}
              disabled={busy}
              control={
                <Segmented
                  name="dmp-set-tools-mode"
                  label={t('settings.tools.mode')}
                  value={draft.toolsMode}
                  disabled={busy}
                  options={MEMORY_TOOL_MODES.map((mode) => ({
                    value: mode,
                    label: t(`settings.tools.${mode}`),
                    icon: TOOL_ICONS[mode],
                  }))}
                  onChange={(mode) => update((current) => ({ ...current, toolsMode: mode }))}
                />
              }
            />
            <SettingRow
              title={t('settings.tools.showMemoryActivity')}
              hint={t('settings.tools.showMemoryActivityHint')}
              htmlFor="dmp-set-tools-show-memory-activity"
              disabled={busy}
              control={
                <Switch
                  id="dmp-set-tools-show-memory-activity"
                  label={t('settings.tools.showMemoryActivity')}
                  checked={draft.context.showMemoryActivity}
                  disabled={busy}
                  onChange={(value) =>
                    update((current) => ({
                      ...current,
                      context: { ...current.context, showMemoryActivity: value },
                    }))
                  }
                />
              }
            />
            <SettingNote tone="warning">{t('settings.tools.warning')}</SettingNote>
          </SettingGroup>

          <SettingGroup
            title={t('settings.group.brief')}
            hint={t('settings.group.brief.hint')}
            icon={Sunrise}
            dirty={briefDirty}
          >
            <SettingRow
              title={t('settings.context.brief')}
              hint={t('settings.context.briefHint')}
              htmlFor="dmp-set-context-brief"
              disabled={busy}
              control={
                <Switch
                  id="dmp-set-context-brief"
                  label={t('settings.context.brief')}
                  checked={draft.context.brief}
                  disabled={busy}
                  onChange={(value) => setContextFlag('brief', value)}
                />
              }
            />

            <SettingRow
              title={t('settings.context.layers')}
              hint={t('settings.context.layersHint')}
              disabled={busy}
              control={
                <div className="dmp-set-chips" role="group" aria-label={t('settings.context.layers')}>
                  {LAYERS.map((layer) => (
                    <ChipToggle
                      key={layer}
                      label={t(`settings.context.layers.${layer}`)}
                      checked={draft.context.layers[layer]}
                      disabled={busy}
                      onChange={(value) => setLayer(layer, value)}
                    />
                  ))}
                </div>
              }
            />

            <SettingRow
              title={t('settings.context.budget')}
              hint={t('settings.context.budgetHint')}
              htmlFor="dmp-set-context-budget"
              disabled={busy || briefOff}
              control={
                <Slider
                  id="dmp-set-context-budget"
                  label={t('settings.context.budget')}
                  value={draft.context.budget}
                  min={CONTEXT_BUDGET_MIN}
                  max={CONTEXT_BUDGET_MAX}
                  step={100}
                  display={`${draft.context.budget.toLocaleString()} ${t('settings.context.chars')}`}
                  minLabel={String(CONTEXT_BUDGET_MIN)}
                  maxLabel={CONTEXT_BUDGET_MAX.toLocaleString()}
                  disabled={busy || briefOff}
                  onChange={(value) =>
                    update((current) => ({
                      ...current,
                      context: { ...current.context, budget: clampBudget(value) },
                    }))
                  }
                />
              }
            />
          </SettingGroup>

          <SettingGroup
            title={t('settings.group.retrieval')}
            hint={t('settings.group.retrieval.hint')}
            icon={Cpu}
            dirty={retrievalDirty || relatedDirty}
          >
            <SettingRow
              title={t('settings.context.related')}
              htmlFor="dmp-set-context-related"
              disabled={busy}
              control={
                <Switch
                  id="dmp-set-context-related"
                  label={t('settings.context.related')}
                  checked={draft.context.related}
                  disabled={busy}
                  onChange={(value) => setContextFlag('related', value)}
                />
              }
            />

            {relatedOff ? null : (
              <>
                <SettingRow
                  title={t('settings.retrieval.mode')}
                  hint={
                    retrieval.mode === 'model'
                      ? t('settings.retrieval.modeModelDesc')
                      : t('settings.retrieval.modeLexicalDesc')
                  }
                  disabled={busy}
                  control={
                    <Segmented
                      name="dmp-set-retrieval-mode"
                      label={t('settings.retrieval.mode')}
                      value={retrieval.mode}
                      disabled={busy}
                      options={[
                        { value: 'lexical', label: t('settings.retrieval.modeLexical') },
                        { value: 'model', label: t('settings.retrieval.modeModel') },
                      ]}
                      onChange={(mode) => setRetrieval({ mode: mode === 'model' ? 'model' : 'lexical' })}
                    />
                  }
                />

                <SettingRow
                  title={t('settings.retrieval.showCard')}
                  hint={t('settings.retrieval.showCardHint')}
                  htmlFor="dmp-set-retrieval-show-card"
                  disabled={busy}
                  control={
                    <Switch
                      id="dmp-set-retrieval-show-card"
                      label={t('settings.retrieval.showCard')}
                      checked={retrieval.showCard}
                      disabled={busy}
                      onChange={(value) => setRetrieval({ showCard: value })}
                    />
                  }
                />

                {retrieval.mode === 'model' ? (
                  <>
                    <SettingRow
                      title={t('settings.retrieval.model')}
                      hint={catalog === null
                        ? t('settings.retrieval.catalogUnavailable')
                        : t('settings.retrieval.modelHint')}
                      htmlFor="dmp-set-retrieval-model"
                      disabled={busy || catalog === undefined}
                      control={
                        catalog === undefined ? (
                          <span className="dmp-set-hint">{t('settings.retrieval.loading')}</span>
                        ) : catalog === null ? (
                          <div className="dmp-set-input-wrap">
                            <input
                              id="dmp-set-retrieval-model"
                              className="dmp-set-input"
                              value={modelValue}
                              placeholder="provider/model"
                              spellCheck={false}
                              onChange={(event) => setRetrieval(parseModelValue(event.target.value))}
                            />
                            <button
                              type="button"
                              className="dmp-btn-ghost"
                              onClick={() => {
                                setCatalog(undefined)
                                setCatalogAttempt((value) => value + 1)
                              }}
                            >
                              {t('settings.retry')}
                            </button>
                          </div>
                        ) : (
                          <div className="dmp-set-input-wrap">
                            <select
                              id="dmp-set-retrieval-model"
                              className="dmp-set-input dmp-wk-select"
                              value={modelValue}
                              onChange={(event) => setRetrieval(parseModelValue(event.target.value))}
                            >
                              <option value="">{t('settings.retrieval.modelInherit')}</option>
                              {modelValue !== '' && selectedModel === undefined ? (
                                <option value={modelValue}>{modelValue}</option>
                              ) : null}
                              {catalog.groups.map((group) => (
                                <optgroup key={group.id} label={group.name}>
                                  {group.models.map((model) => (
                                    <option key={model.id} value={`${group.id}/${model.id}`}>
                                      {model.name}
                                    </option>
                                  ))}
                                </optgroup>
                              ))}
                            </select>
                          </div>
                        )
                      }
                    />

                    <SettingRow
                      title={t('settings.retrieval.effort')}
                      hint={effortHint}
                      htmlFor="dmp-set-retrieval-effort"
                      disabled={busy || retrieval.reasoningEffort === ''}
                      control={
                        <div className="dmp-set-input-wrap">
                          <select
                            id="dmp-set-retrieval-effort"
                            className="dmp-set-input dmp-wk-select"
                            value={retrieval.reasoningEffort}
                            disabled={busy}
                            onChange={(event) => setRetrieval({ reasoningEffort: event.target.value })}
                          >
                            {effortOptions.map((effort) => (
                              <option key={effort.id} value={effort.id}>
                                {effort.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      }
                    />

                    <SettingRow
                      title={t('settings.retrieval.turns')}
                      hint={t('settings.retrieval.turnsHint')}
                      htmlFor="dmp-set-retrieval-turns"
                      disabled={busy}
                      control={
                        <Slider
                          id="dmp-set-retrieval-turns"
                          label={t('settings.retrieval.turns')}
                          value={retrieval.contextTurns}
                          min={0}
                          max={RETRIEVAL_CONTEXT_TURNS_MAX}
                          step={1}
                          display={
                            retrieval.contextTurns === 0
                              ? t('settings.retrieval.turnsCurrentOnly')
                              : `${retrieval.contextTurns} ${t('settings.context.turns')}`
                          }
                          minLabel={t('settings.retrieval.turnsCurrentOnly')}
                          maxLabel={`${RETRIEVAL_CONTEXT_TURNS_MAX} ${t('settings.context.turns')}`}
                          disabled={busy}
                          onChange={(value) =>
                            setRetrieval({
                              contextTurns: Math.max(
                                0,
                                Math.min(RETRIEVAL_CONTEXT_TURNS_MAX, Math.round(value)),
                              ),
                            })
                          }
                        />
                      }
                    />
                    <SettingRow
                      title={t('settings.retrieval.timeout')}
                      hint={t('settings.retrieval.timeoutHint')}
                      htmlFor="dmp-set-retrieval-timeout"
                      disabled={busy}
                      control={
                        <div className="dmp-set-input-wrap">
                          <input
                            id="dmp-set-retrieval-timeout"
                            className="dmp-set-input"
                            type="number"
                            min={RETRIEVAL_TIMEOUT_SECONDS_MIN}
                            max={RETRIEVAL_TIMEOUT_SECONDS_MAX}
                            step={1}
                            value={retrieval.timeoutSeconds}
                            disabled={busy}
                            onChange={(event) =>
                              setRetrieval({ timeoutSeconds: clampTimeoutSeconds(Number(event.target.value)) })
                            }
                          />
                        </div>
                      }
                    />
                  </>
                ) : (
                  <SettingNote>{t('settings.retrieval.lexicalNote')}</SettingNote>
                )}
                <SettingRow
                  title={t('settings.context.dedupeWindow')}
                  hint={t('settings.context.dedupeWindowHint')}
                  htmlFor="dmp-set-context-dedupe"
                  disabled={busy}
                  control={
                    <Slider
                      id="dmp-set-context-dedupe"
                      label={t('settings.context.dedupeWindow')}
                      value={draft.context.dedupeWindow}
                      min={0}
                      max={CONTEXT_DEDUPE_WINDOW_MAX}
                      step={1}
                      display={
                        draft.context.dedupeWindow === 0
                          ? t('settings.context.dedupeOff')
                          : `${draft.context.dedupeWindow} ${t('settings.context.turns')}`
                      }
                      minLabel={t('settings.context.dedupeOff')}
                      maxLabel={`${CONTEXT_DEDUPE_WINDOW_MAX} ${t('settings.context.turns')}`}
                      disabled={busy}
                      onChange={(value) =>
                        update((current) => ({
                          ...current,
                          context: { ...current.context, dedupeWindow: clampDedupeWindow(value) },
                        }))
                      }
                    />
                  }
                />

                <SettingRow
                  title={t('settings.context.showTokenDebug')}
                  hint={t('settings.context.showTokenDebugHint')}
                  htmlFor="dmp-set-context-token-debug"
                  disabled={busy}
                  control={
                    <Switch
                      id="dmp-set-context-token-debug"
                      label={t('settings.context.showTokenDebug')}
                      checked={draft.context.showTokenDebug}
                      disabled={busy}
                      onChange={(value) =>
                        update((current) => ({
                          ...current,
                          context: { ...current.context, showTokenDebug: value },
                        }))
                      }
                    />
                  }
                />
              </>
            )}
          </SettingGroup>
        </div>
      </div>

      <footer className="dmp-set-foot">
        <div className="dmp-set-foot-inner">
          {errorText === null ? (
            <span className="dmp-set-state">
              {settings.staticDirty ? t('settings.staticDirty') : null}
              {settings.status === 'saved' ? t('settings.saved') : null}
            </span>
          ) : (
            <span className="dmp-set-state is-error" role="alert">
              {errorText}
            </span>
          )}
          <div className="dmp-set-actions">
            <button
              type="button"
              className="dmp-btn-ghost"
              disabled={!settings.dirty || busy}
              onClick={() => settings.reset()}
            >
              <RotateCcw size={13} aria-hidden="true" />
              {t('settings.reset')}
            </button>
            <button
              type="button"
              className="dmp-btn-primary"
              disabled={!settings.dirty || busy}
              onClick={() => void settings.save()}
            >
              <Save size={13} aria-hidden="true" />
              {settings.status === 'saving'
                ? t('settings.saving')
                : settings.staticDirty
                  ? t('settings.saveRestart')
                  : t('settings.save')}
            </button>
          </div>
        </div>
      </footer>
    </div>
  )
}
