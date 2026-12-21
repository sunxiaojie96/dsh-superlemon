/**
 * Open-loops 的编辑弹窗。
 *
 * 和知识 / 经验的弹窗同一套结构：字段表单 + 按小节拆 textarea + 修改说明。
 * 差异只在字段：这里多了优先级、最晚解决日（含原因）、下次复核日和上报者，
 * 哪些字段出现由 shared/open-loops.ts 里这一组的规格决定。
 *
 * 日志节（变动记录 / 修改记录）由宿主追加，这里只读展示。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'
import type { LemonOpenLoopUpdateInput } from '../../../../shared/memory.ts'
import { OPEN_LOOP_SPECS } from '../../../../shared/open-loops.ts'
import { fill, todayIso } from '../../utils/format.ts'
import { parseSections } from '../model/sections.ts'
import {
  REPORTER_MAX,
  SUMMARY_MAX,
  TAGS_MAX,
  TAGS_MIN,
  TITLE_MAX,
  buildPatch,
  draftOf,
  editableSections,
  parseTags,
  validateDraft,
} from '../model/loop-plan.ts'
import type { LoopDraft } from '../model/loop-plan.ts'
import type { LoadedLoop, LoopPriority } from '../model/types.ts'

const PRIORITIES: readonly LoopPriority[] = ['高', '中', '低']

interface LoopEditorProps {
  item: LoadedLoop
  t: (key: string) => string
  onSave: (patch: LemonOpenLoopUpdateInput) => Promise<void>
  onClose: () => void
  onReload: () => void
}

function textareaRows(value: string): number {
  const lines = value.split('\n').length
  return Math.min(14, Math.max(4, lines + 1))
}

export function LoopEditor({ item, t, onSave, onClose, onReload }: LoopEditorProps) {
  const spec = OPEN_LOOP_SPECS[item.group]
  const sectionNames = useMemo(() => editableSections(spec), [spec])
  const logText = useMemo(
    () => parseSections(item.body).find((section) => section.name === spec.logSection)?.text,
    [item.body, spec.logSection],
  )

  const [draft, setDraft] = useState<LoopDraft>(() => draftOf(item))
  const [tagsText, setTagsText] = useState(() => item.tags.join(', '))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [discard, setDiscard] = useState(false)
  const titleRef = useRef<HTMLInputElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)

  const tags = useMemo(() => parseTags(tagsText), [tagsText])
  const current: LoopDraft = useMemo(() => ({ ...draft, tags }), [draft, tags])
  const patch = useMemo(() => buildPatch(item, current), [current, item])
  const dirty = patch !== null

  useEffect(() => {
    titleRef.current?.focus()
    titleRef.current?.select()
  }, [])

  useEffect(() => {
    if (error !== null) bodyRef.current?.scrollTo({ top: 0 })
  }, [error])

  useEffect(() => {
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previous
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') requestClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  })

  function requestClose(): void {
    if (saving) return
    if (dirty) {
      setDiscard(true)
      return
    }
    onClose()
  }

  function set<K extends keyof LoopDraft>(key: K, value: LoopDraft[K]): void {
    setDraft((prev) => ({ ...prev, [key]: value }))
  }

  function setSection(name: string, value: string): void {
    setDraft((prev) => ({ ...prev, sections: { ...prev.sections, [name]: value } }))
  }

  function validate(): string | null {
    const message = validateDraft(item.group, current, t)
    if (message !== null) return message
    if (dirty && current.note.trim() === '') return t('openLoops.editor.validation.note')
    return null
  }

  async function submit(): Promise<void> {
    if (patch === null) return
    const message = validate()
    if (message !== null) {
      setError(message)
      return
    }

    setSaving(true)
    setError(null)
    try {
      await onSave(patch)
      setSaving(false)
      onClose()
    } catch (cause) {
      setSaving(false)
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const conflict = error !== null && /版本|version|冲突|conflict/i.test(error)

  return (
    <div
      className="dmp-modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) requestClose()
      }}
    >
      <div
        className="dmp-modal"
        role="dialog"
        aria-modal="true"
        aria-label={fill(t('openLoops.editor.title'), item.id)}
      >
        <header className="dmp-modal-head">
          <div className="dmp-modal-head-text">
            <div className="dmp-modal-title">{fill(t('openLoops.editor.title'), item.id)}</div>
            <div className="dmp-modal-sub">
              {fill(t('openLoops.editor.subtitle'), spec.logSection)}
            </div>
          </div>
          <button
            type="button"
            className="dmp-modal-close"
            aria-label={t('editor.close')}
            onClick={requestClose}
          >
            <X size={15} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </header>

        <div className="dmp-modal-body" ref={bodyRef}>
          {error !== null ? (
            <div className="dmp-editor-error">
              <div className="dmp-editor-error-text">
                <strong>{t('editor.error')}</strong>
                <span>{error}</span>
              </div>
              {conflict ? (
                <button type="button" className="dmp-mem-action" onClick={onReload}>
                  {t('editor.reload')}
                </button>
              ) : null}
            </div>
          ) : null}

          <label className="dmp-editor-field">
            <span className="dmp-editor-label">
              {t('openLoops.editor.field.title')} <em>*</em>
            </span>
            <input
              ref={titleRef}
              className="dmp-editor-input"
              maxLength={TITLE_MAX}
              value={draft.title}
              onChange={(event) => set('title', event.target.value)}
            />
            <span className="dmp-editor-hint">
              {t('openLoops.editor.hint.title')} {draft.title.length}/{TITLE_MAX}
            </span>
          </label>

          <label className="dmp-editor-field">
            <span className="dmp-editor-label">
              {t('openLoops.editor.field.summary')} <em>*</em>
            </span>
            <textarea
              className="dmp-editor-textarea"
              rows={3}
              maxLength={SUMMARY_MAX}
              value={draft.summary}
              onChange={(event) => set('summary', event.target.value)}
            />
            <span className="dmp-editor-hint">
              {t('openLoops.editor.hint.summary')} {draft.summary.length}/{SUMMARY_MAX}
            </span>
          </label>

          <label className="dmp-editor-field">
            <span className="dmp-editor-label">
              {t('openLoops.editor.field.tags')} <em>*</em>
            </span>
            <input
              className="dmp-editor-input"
              value={tagsText}
              onChange={(event) => setTagsText(event.target.value)}
            />
            <span className="dmp-editor-hint">
              {fill(t('openLoops.editor.hint.tags'), `${TAGS_MIN}-${TAGS_MAX}`)}
            </span>
          </label>

          <div className="dmp-editor-row">
            {spec.priorityRequired ? (
              <label className="dmp-editor-field">
                <span className="dmp-editor-label">
                  {t('openLoops.editor.field.priority')} <em>*</em>
                </span>
                <select
                  className="dmp-editor-select"
                  value={draft.priority}
                  onChange={(event) => set('priority', event.target.value as LoopPriority | '')}
                >
                  {PRIORITIES.map((priority) => (
                    <option key={priority} value={priority}>
                      {t(`openLoops.priority.${priority === '高' ? 'high' : priority === '中' ? 'mid' : 'low'}`)}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            {spec.reporterAllowed ? (
              <label className="dmp-editor-field">
                <span className="dmp-editor-label">
                  {t('openLoops.editor.field.reporter')}
                  {spec.reporterRequired ? <em> *</em> : null}
                </span>
                <input
                  className="dmp-editor-input"
                  maxLength={REPORTER_MAX}
                  value={draft.reporter}
                  onChange={(event) => set('reporter', event.target.value)}
                />
              </label>
            ) : null}
          </div>

          {spec.dueAllowed ? (
            <div className="dmp-editor-row">
              <label className="dmp-editor-field">
                <span className="dmp-editor-label">{t('openLoops.editor.field.due')}</span>
                <input
                  type="date"
                  className="dmp-editor-input"
                  value={draft.due}
                  onChange={(event) => set('due', event.target.value)}
                />
              </label>
              <label className="dmp-editor-field">
                <span className="dmp-editor-label">{t('openLoops.editor.field.dueReason')}</span>
                <input
                  className="dmp-editor-input"
                  maxLength={SUMMARY_MAX}
                  value={draft.dueReason}
                  onChange={(event) => set('dueReason', event.target.value)}
                />
              </label>
            </div>
          ) : null}

          {spec.nextReviewAllowed ? (
            <label className="dmp-editor-field">
              <span className="dmp-editor-label">
                {t('openLoops.editor.field.nextReview')}
                {spec.nextReviewRequired ? <em> *</em> : null}
              </span>
              <input
                type="date"
                className="dmp-editor-input"
                value={draft.nextReview}
                onChange={(event) => set('nextReview', event.target.value)}
              />
              <span className="dmp-editor-hint">{t('openLoops.editor.hint.nextReview')}</span>
            </label>
          ) : null}

          <div className="dmp-editor-section-head">
            <span className="dmp-editor-label">{t('openLoops.editor.sections')}</span>
            <span className="dmp-editor-hint">{t('openLoops.editor.sectionHint')}</span>
          </div>

          {sectionNames.map((name) => (
            <label className="dmp-editor-field" key={name}>
              <span className="dmp-editor-label">
                {name} <em>*</em>
              </span>
              <textarea
                className="dmp-editor-textarea"
                rows={textareaRows(draft.sections[name] ?? '')}
                value={draft.sections[name] ?? ''}
                onChange={(event) => setSection(name, event.target.value)}
              />
            </label>
          ))}

          <div className="dmp-editor-note">
            <label className="dmp-editor-field">
              <span className="dmp-editor-label">
                {t('editor.note')} <em>*</em>
              </span>
              <input
                className="dmp-editor-input"
                value={draft.note}
                placeholder={t('openLoops.editor.note.default')}
                onChange={(event) => set('note', event.target.value)}
              />
            </label>
            <div className="dmp-editor-preview">
              <span>{t('editor.notePreview')}</span>
              <code>
                - {todayIso()} {draft.note.trim() === '' ? t('openLoops.editor.note.default') : draft.note.trim()}
              </code>
            </div>
            <span className="dmp-editor-hint">{t('editor.noteHint')}</span>
          </div>

          {logText !== undefined ? (
            <details className="dmp-editor-log">
              <summary>{fill(t('editor.logReadonly'), spec.logSection)}</summary>
              <pre>{logText}</pre>
            </details>
          ) : null}
        </div>

        {discard ? (
          <div className="dmp-editor-discard">
            <span>{t('editor.discard.title')}</span>
            <button type="button" className="dmp-editor-discard-button" onClick={onClose}>
              {t('editor.discard.confirm')}
            </button>
            <button
              type="button"
              className="dmp-editor-discard-button is-ghost"
              onClick={() => setDiscard(false)}
            >
              {t('editor.discard.cancel')}
            </button>
          </div>
        ) : null}

        <footer className="dmp-modal-foot">
          <button type="button" className="dmp-btn-ghost" onClick={requestClose} disabled={saving}>
            {t('editor.cancel')}
          </button>
          <button
            type="button"
            className="dmp-btn-primary"
            onClick={() => void submit()}
            disabled={saving || !dirty}
          >
            {saving ? t('editor.saving') : t('editor.save')}
          </button>
        </footer>
      </div>
    </div>
  )
}
