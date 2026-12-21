/**
 * Worker 配置表单：设置页母版（panel/settings/）的分组卡片 + 「左说明 / 右控件」行。
 *
 * 只负责呈现受控草稿，状态由 WorkerInspector 持有；保存、危险操作在 Inspector 里。
 */

import { useEffect, useRef, useState } from 'react'
import {
  Bot,
  CalendarClock,
  Check,
  ChevronDown,
  Cpu,
  Images,
  RotateCcw,
  ShieldCheck,
  Upload,
  UserRound,
} from 'lucide-react'

import { Segmented, SettingGroup, SettingNote, SettingRow, Switch } from '../../settings/ui/controls.tsx'
import type { DshModelCatalog } from '../../../data/dsh-model-catalog.ts'
import type { WorkerAgentPresetOption } from '../../../../shared/worker.ts'
import { avatarSrcOf, WORKER_AVATARS } from '../model/avatars.ts'
import { fill, modelValueOf, parseModelValue, presetLabel, workerTriggerText } from '../model/format.ts'
import type { Translate } from '../model/format.ts'
import type { WorkerConfigDraft, WorkerView } from '../model/types.ts'

interface WorkerConfigFormProps {
  t: Translate
  worker: WorkerView
  /** DSH 的模型目录；null 表示宿主目录不可用，回退到手输。 */
  catalog: DshModelCatalog | null
  /** 宿主当前可用的 Agent 预设；null 表示读不到列表，回退到手输。 */
  presets: readonly WorkerAgentPresetOption[] | null
  draft: WorkerConfigDraft
  /** 已解析的头像 data URL；null 显示 Bot。 */
  avatarSrc: string | null
  avatarBusy: boolean
  onUploadAvatar: (file: File) => void
  onResetAvatar: () => void
  onChange: (patch: Partial<WorkerConfigDraft>) => void
}

function toNumber(value: string, fallback: number): number {
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) ? parsed : fallback
}

const AVATAR_NAME_KEYS: Record<string, string> = {
  lemon: 'wk.avatarNameLemon',
  apple: 'wk.avatarNameApple',
  rose: 'wk.avatarNameRose',
  mango: 'wk.avatarNameMango',
  trader: 'wk.avatarNameTrader',
  hajimi: 'wk.avatarNameHajimi',
}

function avatarName(t: Translate, id: string): string {
  const key = AVATAR_NAME_KEYS[id]
  return key === undefined ? id : t(key)
}

export function WorkerConfigForm({
  t,
  worker,
  catalog,
  presets,
  draft,
  avatarSrc,
  avatarBusy,
  onUploadAvatar,
  onResetAvatar,
  onChange,
}: WorkerConfigFormProps) {
  const fileRef = useRef<HTMLInputElement>(null)
  const pickerRef = useRef<HTMLDivElement>(null)
  const pickerButtonRef = useRef<HTMLButtonElement>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const modelValue = modelValueOf(draft.model)
  const modelKnown = catalog !== null
    && catalog.groups.some((group) => group.models.some((model) => `${group.id}/${model.id}` === modelValue))
  const pickedSrc = avatarSrcOf(draft.avatar)
  // 文件头像优先：草稿里选了别的推荐头像时先显示预览，保存后由宿主清掉文件头像。
  const previewSrc = worker.avatarFile !== null && draft.avatar === worker.avatar
    ? avatarSrc
    : pickedSrc ?? avatarSrc

  useEffect(() => {
    if (!pickerOpen) return
    const onPointerDown = (event: MouseEvent): void => {
      if (pickerRef.current?.contains(event.target as Node)) return
      setPickerOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      setPickerOpen(false)
      pickerButtonRef.current?.focus()
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [pickerOpen])

  const chooseAvatar = (id: string): void => {
    onChange({ avatar: id })
    setPickerOpen(false)
    pickerButtonRef.current?.focus()
  }

  return (
    <div className="dmp-wk-editor">
      <SettingGroup title={t('wk.groupBasic')} icon={UserRound}>
        <SettingRow
          title={t('wk.fieldAvatar')}
          hint={t('wk.fieldAvatarHint')}
          className="dmp-wk-row-avatar"
          control={
            <div className="dmp-wk-avatar-editor">
              <span className="dmp-wk-avatar-preview">
                {previewSrc === null ? (
                  <Bot size={27} strokeWidth={1.6} aria-hidden="true" />
                ) : (
                  <img src={previewSrc} alt="" draggable={false} />
                )}
              </span>
              <div className="dmp-wk-avatar-actions">
                <div className="dmp-wk-avatar-picker" ref={pickerRef}>
                  <button
                    ref={pickerButtonRef}
                    type="button"
                    className="dmp-wk-btn"
                    disabled={avatarBusy}
                    aria-haspopup="menu"
                    aria-expanded={pickerOpen}
                    onClick={() => setPickerOpen((open) => !open)}
                  >
                    <Images size={13} strokeWidth={1.9} aria-hidden="true" />
                    <span>{t('wk.avatarRecommended')}</span>
                    <ChevronDown
                      size={12}
                      strokeWidth={1.9}
                      className={pickerOpen ? 'dmp-wk-picker-chevron is-open' : 'dmp-wk-picker-chevron'}
                      aria-hidden="true"
                    />
                  </button>
                  {pickerOpen ? (
                    <div className="dmp-wk-avatar-menu" role="menu" aria-label={t('wk.avatarRecommended')}>
                      <p className="dmp-wk-avatar-menu-title">{t('wk.avatarRecommendedTitle')}</p>
                      <div className="dmp-wk-avatar-grid">
                        {WORKER_AVATARS.map((avatar) => {
                          const selected = draft.avatar === avatar.id
                          const name = avatarName(t, avatar.id)
                          return (
                            <button
                              key={avatar.id}
                              type="button"
                              role="menuitemradio"
                              aria-checked={selected}
                              className={selected ? 'dmp-wk-avatar-option is-selected' : 'dmp-wk-avatar-option'}
                              title={name}
                              onClick={() => chooseAvatar(avatar.id)}
                            >
                              <img src={avatar.src} alt="" draggable={false} />
                              <span>{name}</span>
                              {selected ? (
                                <span className="dmp-wk-avatar-option-check" aria-hidden="true">
                                  <Check size={10} strokeWidth={2.4} />
                                </span>
                              ) : null}
                            </button>
                          )
                        })}
                      </div>
                      {worker.avatarFile !== null ? (
                        <p className="dmp-wk-avatar-menu-note">{t('wk.avatarFileOverrides')}</p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                <button
                  type="button"
                  className="dmp-wk-btn"
                  disabled={avatarBusy}
                  onClick={() => fileRef.current?.click()}
                >
                  <Upload size={13} strokeWidth={1.9} aria-hidden="true" />
                  <span>{avatarBusy ? t('wk.avatarUploading') : t('wk.avatarUpload')}</span>
                </button>
                <button
                  type="button"
                  className="dmp-wk-btn is-ghost"
                  disabled={avatarBusy}
                  onClick={onResetAvatar}
                >
                  <RotateCcw size={13} strokeWidth={1.9} aria-hidden="true" />
                  <span>{t('wk.avatarResetAction')}</span>
                </button>
              </div>
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  event.target.value = ''
                  if (file !== undefined) onUploadAvatar(file)
                }}
              />
            </div>
          }
        />

        <div className="dmp-set-row dmp-wk-row-wide">
          <div className="dmp-set-text">
            <label className="dmp-set-title" htmlFor="wk-editor-description">
              {t('wk.fieldDescription')}
            </label>
            <p className="dmp-set-hint">{t('wk.fieldDescriptionHint')}</p>
          </div>
          <div className="dmp-set-control">
            <textarea
              id="wk-editor-description"
              className="dmp-wk-textarea"
              rows={2}
              value={draft.description}
              onChange={(event) => onChange({ description: event.target.value })}
            />
          </div>
        </div>

        <SettingRow
          title={t('wk.fieldEnabled')}
          hint={t('wk.fieldEnabledHint')}
          htmlFor="wk-editor-enabled"
          control={
            <Switch
              id="wk-editor-enabled"
              label={t('wk.fieldEnabled')}
              checked={draft.enabled}
              onChange={(checked) => onChange({ enabled: checked })}
            />
          }
        />
      </SettingGroup>

      <SettingGroup title={t('wk.groupRun')} icon={CalendarClock}>
        <SettingRow
          title={t('wk.fieldSchedule')}
          hint={t('wk.fieldScheduleHint')}
          control={
            <span className="dmp-wk-readonly" data-testid="wk-editor-schedule">
              {workerTriggerText(t, worker)}
            </span>
          }
        />

        <SettingRow
          title={t('wk.fieldTimeout')}
          hint={t('wk.fieldTimeoutHint')}
          htmlFor="wk-editor-timeout"
          control={
            <div className="dmp-set-input-wrap">
              <input
                id="wk-editor-timeout"
                type="number"
                className="dmp-set-input"
                min={1}
                max={1440}
                value={draft.timeoutMinutes}
                onChange={(event) =>
                  onChange({
                    timeoutMinutes: Math.min(1440, Math.max(1, toNumber(event.target.value, draft.timeoutMinutes))),
                  })
                }
              />
              <span className="dmp-wk-input-suffix">{t('wk.unitMinutes')}</span>
            </div>
          }
        />

        <SettingRow
          title={t('wk.fieldMaxRuns')}
          hint={t('wk.fieldMaxRunsHint')}
          htmlFor="wk-editor-max-runs"
          control={
            <div className="dmp-set-input-wrap">
              <input
                id="wk-editor-max-runs"
                type="number"
                className="dmp-set-input"
                min={0}
                max={99}
                value={draft.maxRunsPerDay}
                onChange={(event) =>
                  onChange({
                    maxRunsPerDay: Math.min(99, Math.max(0, toNumber(event.target.value, draft.maxRunsPerDay))),
                  })
                }
              />
              <span className="dmp-wk-input-suffix">{t('wk.unitTimes')}</span>
            </div>
          }
        />
      </SettingGroup>

      <SettingGroup title={t('wk.groupConversation')} icon={RotateCcw}>
        <SettingRow
          title={t('wk.fieldConversationReuse')}
          hint={t('wk.fieldConversationReuseHint')}
          htmlFor="wk-editor-conversation-reuse"
          control={
            <Switch
              id="wk-editor-conversation-reuse"
              label={t('wk.fieldConversationReuse')}
              checked={draft.conversation.reuse}
              onChange={(checked) => onChange({ conversation: { ...draft.conversation, reuse: checked } })}
            />
          }
        />
        <SettingRow
          title={t('wk.fieldConversationAge')}
          hint={t('wk.fieldConversationAgeHint')}
          htmlFor="wk-editor-conversation-age"
          control={
            <div className="dmp-set-input-wrap">
              <input
                id="wk-editor-conversation-age"
                type="number"
                className="dmp-set-input"
                min={0}
                max={8760}
                value={draft.conversation.maxAgeHours ?? 0}
                onChange={(event) =>
                  onChange({
                    conversation: {
                      ...draft.conversation,
                      maxAgeHours: Math.min(8760, Math.max(0, toNumber(event.target.value, draft.conversation.maxAgeHours ?? 0))) || null,
                    },
                  })
                }
              />
              <span className="dmp-wk-input-suffix">{t('wk.unitHours')}</span>
            </div>
          }
        />
        <SettingRow
          title={t('wk.fieldConversationRuns')}
          hint={t('wk.fieldConversationRunsHint')}
          htmlFor="wk-editor-conversation-runs"
          control={
            <div className="dmp-set-input-wrap">
              <input
                id="wk-editor-conversation-runs"
                type="number"
                className="dmp-set-input"
                min={0}
                max={100000}
                value={draft.conversation.maxRuns ?? 0}
                onChange={(event) =>
                  onChange({
                    conversation: {
                      ...draft.conversation,
                      maxRuns: Math.min(100000, Math.max(0, toNumber(event.target.value, draft.conversation.maxRuns ?? 0))) || null,
                    },
                  })
                }
              />
              <span className="dmp-wk-input-suffix">{t('wk.unitTimes')}</span>
            </div>
          }
        />
        <SettingRow
          title={t('wk.fieldConversationFailure')}
          hint={t('wk.fieldConversationFailureHint')}
          control={
            <Segmented
              name="wk-editor-conversation-failure"
              label={t('wk.fieldConversationFailure')}
              value={draft.conversation.onFailure}
              options={[
                { value: 'reuse', label: t('wk.conversationOnFailureReuse') },
                { value: 'fresh', label: t('wk.conversationOnFailureFresh') },
              ]}
              onChange={(value) => onChange({ conversation: { ...draft.conversation, onFailure: value } })}
            />
          }
        />
      </SettingGroup>

      <SettingGroup title={t('wk.groupAccess')} icon={ShieldCheck}>
        <SettingRow
          title={t('wk.fieldSpace')}
          hint={t('wk.fieldSpaceHint')}
          control={
            <Segmented
              name="wk-editor-space"
              label={t('wk.fieldSpace')}
              value={draft.space}
              options={[
                { value: 'autonomous', label: t('wk.spaceAutonomous') },
                { value: 'project', label: t('wk.spaceProject') },
              ]}
              onChange={(value) => onChange({ space: value })}
            />
          }
        />

        <SettingRow
          title={t('wk.fieldSessionWorkspace')}
          hint={t('wk.fieldSessionWorkspaceHint')}
          control={
            <Segmented
              name="wk-editor-session-workspace"
              label={t('wk.fieldSessionWorkspace')}
              value={draft.sessionWorkspace}
              options={[
                { value: 'none', label: t('wk.sessionWorkspaceNone') },
                { value: 'auto', label: t('wk.sessionWorkspaceAuto') },
              ]}
              onChange={(value) => onChange({ sessionWorkspace: value })}
            />
          }
        />

        {draft.sessionWorkspace === 'auto' ? (
          <SettingRow
            title={t('wk.fieldSessionWorkspaceName')}
            hint={t('wk.fieldSessionWorkspaceNameHint')}
            htmlFor="wk-editor-session-workspace-name"
            control={
              <div className="dmp-set-input-wrap">
                <input
                  id="wk-editor-session-workspace-name"
                  className="dmp-set-input"
                  value={draft.sessionWorkspaceName}
                  placeholder={worker.name}
                  spellCheck={false}
                  onChange={(event) => onChange({ sessionWorkspaceName: event.target.value })}
                />
              </div>
            }
          />
        ) : null}

        <SettingRow
          title={t('wk.fieldMemory')}
          hint={t('wk.fieldMemoryHint')}
          control={
            <Segmented
              name="wk-editor-memory"
              label={t('wk.fieldMemory')}
              value={draft.memory}
              options={[
                { value: 'read', label: t('wk.memoryRead') },
                { value: 'readwrite', label: t('wk.memoryReadwrite') },
                { value: 'off', label: t('wk.memoryOff') },
              ]}
              onChange={(value) => onChange({ memory: value })}
            />
          }
        />

        <SettingRow
          title={t('wk.fieldPermission')}
          hint={t('wk.fieldPermissionHint')}
          control={
            <Segmented
              name="wk-editor-permission"
              label={t('wk.fieldPermission')}
              value={draft.permission}
              options={[
                { value: 'read-only', label: t('wk.permReadOnly') },
                { value: 'workspace-write', label: t('wk.permWorkspace') },
                { value: 'danger-full-access', label: t('wk.permDanger') },
              ]}
              onChange={(value) => onChange({ permission: value })}
            />
          }
        />
        <SettingNote tone="warning">{t('wk.permissionNotice')}</SettingNote>
      </SettingGroup>

      <SettingGroup title={t('wk.groupModel')} icon={Cpu}>
        <SettingRow
          title={t('wk.fieldModel')}
          hint={
            catalog === null
              ? t('wk.modelUnavailableHint')
              : fill(t('wk.modelDefaultHint'), {
                model: `${catalog.default.provider}/${catalog.default.model}`,
              })
          }
          htmlFor="wk-editor-model"
          control={
            catalog === null ? (
              <div className="dmp-set-input-wrap">
                <input
                  id="wk-editor-model"
                  className="dmp-set-input"
                  value={modelValueOf(draft.model)}
                  placeholder="provider/model"
                  spellCheck={false}
                  onChange={(event) => onChange({ model: parseModelValue(event.target.value) })}
                />
              </div>
            ) : (
              <div className="dmp-set-input-wrap">
                <select
                  id="wk-editor-model"
                  className="dmp-set-input dmp-wk-select"
                  value={modelValue}
                  onChange={(event) => onChange({ model: parseModelValue(event.target.value) })}
                >
                  <option value="">{t('wk.modelInherit')}</option>
                  {modelValue !== '' && !modelKnown ? (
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
          title={t('wk.fieldPreset')}
          hint={presets === null ? t('wk.presetUnavailableHint') : t('wk.fieldPresetHint')}
          htmlFor="wk-editor-preset"
          control={
            presets === null ? (
              <div className="dmp-set-input-wrap">
                <input
                  id="wk-editor-preset"
                  className="dmp-set-input"
                  value={draft.agentPreset}
                  placeholder="standard"
                  spellCheck={false}
                  onChange={(event) => onChange({ agentPreset: event.target.value })}
                />
              </div>
            ) : (
              <div className="dmp-set-input-wrap">
                <select
                  id="wk-editor-preset"
                  className="dmp-set-input dmp-wk-select"
                  value={draft.agentPreset}
                  onChange={(event) => onChange({ agentPreset: event.target.value })}
                >
                  <option value="">{t('wk.presetInherit')}</option>
                  {draft.agentPreset !== '' && !presets.some((preset) => preset.id === draft.agentPreset) ? (
                    <option value={draft.agentPreset}>{draft.agentPreset}</option>
                  ) : null}
                  {presets.map((preset) => (
                    <option key={preset.id} value={preset.id} title={preset.description}>
                      {presetLabel(t, preset)}
                    </option>
                  ))}
                </select>
              </div>
            )
          }
        />
      </SettingGroup>
    </div>
  )
}
