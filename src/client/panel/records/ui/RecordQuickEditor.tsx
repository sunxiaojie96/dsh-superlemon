/** 单个区块的快速编辑：今日摘要 / 一条内容 / 新增一条。 */

import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { fill, todayIso } from '../../utils/format.ts'
import {
  SUMMARY_MAX,
  nowTime,
  validateEntry,
  validateSummary,
} from '../model/editor-utils.ts'
import type { DayRecord, RecordEntry } from '../model/types.ts'

type QuickMode = { kind: 'summary' } | { kind: 'entry'; index: number } | { kind: 'add' }

interface RecordQuickEditorProps {
  record: DayRecord
  mode: QuickMode
  t: (key: string) => string
  onSaveSummary: (summary: string) => void | Promise<void>
  onSaveEntry: (index: number, entry: RecordEntry) => void | Promise<void>
  onSaveAdd: (entry: RecordEntry) => void | Promise<void>
  onClose: () => void
}

export function RecordQuickEditor({
  record,
  mode,
  t,
  onSaveSummary,
  onSaveEntry,
  onSaveAdd,
  onClose,
}: RecordQuickEditorProps) {
  const entry = mode.kind === 'entry' ? record.entries[mode.index] : undefined
  const [summary, setSummary] = useState(record.summary)
  const [time, setTime] = useState(
    entry?.time ?? (record.date === todayIso() ? nowTime() : '09:00'),
  )
  const [title, setTitle] = useState(entry?.title ?? '')
  const [body, setBody] = useState(entry?.body ?? '')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [discard, setDiscard] = useState(false)
  const bodyRef = useRef<HTMLDivElement>(null)

  const dirty =
    mode.kind === 'summary'
      ? summary !== record.summary
      : mode.kind === 'add'
        ? title.trim() !== '' || body.trim() !== ''
        : entry !== undefined &&
          (time !== entry.time || title !== entry.title || body !== entry.body)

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
  }, [dirty, saving])

  useEffect(() => {
    if (error !== null) bodyRef.current?.scrollTo({ top: 0 })
  }, [error])

  function requestClose(): void {
    if (saving) return
    if (dirty) {
      setDiscard(true)
      return
    }
    onClose()
  }

  function validate(): string | null {
    if (mode.kind === 'summary') return validateSummary(summary, t)
    if (mode.kind === 'entry' && entry === undefined) return t('records.editor.error')

    const message = validateEntry(record, { time, title, body }, t)
    if (message !== null) return message

    const duplicate = record.entries.some(
      (other, index) =>
        !(mode.kind === 'entry' && index === mode.index) && other.time === time,
    )
    if (duplicate) return t('records.editor.validation.duplicateTime')
    return null
  }

  async function submit(): Promise<void> {
    const message = validate()
    if (message !== null) {
      setError(message)
      return
    }
    setSaving(true)
    setError(null)
    try {
      const next: RecordEntry = {
        time,
        title: title.trim(),
        body: body.replace(/^\n+|\n+$/g, ''),
      }
      if (mode.kind === 'summary') {
        await onSaveSummary(summary.trim())
      } else if (mode.kind === 'entry' && entry !== undefined) {
        await onSaveEntry(mode.index, next)
      } else {
        await onSaveAdd(next)
      }
      setSaving(false)
      onClose()
    } catch (cause) {
      setSaving(false)
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const heading =
    mode.kind === 'summary'
      ? t('records.summaryEdit.title')
      : mode.kind === 'add'
        ? t('records.addEdit.title')
        : t('records.entryEdit.title')
  const subtitle =
    mode.kind === 'summary'
      ? `${record.date} · ${t('records.summaryEdit.subtitle')}`
      : mode.kind === 'add'
        ? `${record.date} · ${t('records.addEdit.dateFixed')}`
        : `${record.date} · ${t('records.entryEdit.timeHint')}`

  return (
    <div
      className="dmp-modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) requestClose()
      }}
    >
      <div
        className="dmp-modal is-compact"
        role="dialog"
        aria-modal="true"
        aria-label={heading}
      >
        <header className="dmp-modal-head">
          <div className="dmp-modal-head-text">
            <div className="dmp-modal-title">{heading}</div>
            <div className="dmp-modal-sub">{subtitle}</div>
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
                <strong>{t('records.editor.error')}</strong>
                <span>{error}</span>
              </div>
            </div>
          ) : null}

          {mode.kind === 'summary' ? (
            <label className="dmp-editor-field">
              <span className="dmp-editor-label">{t('records.editor.summary')}</span>
              <textarea
                className="dmp-editor-textarea"
                rows={5}
                maxLength={SUMMARY_MAX}
                value={summary}
                onChange={(event) => setSummary(event.target.value)}
                autoFocus
              />
              <span className="dmp-editor-hint">
                {t('records.editor.summaryHint')} {summary.length}/{SUMMARY_MAX}
              </span>
            </label>
          ) : entry !== undefined || mode.kind === 'add' ? (
            <>
              <label className="dmp-editor-field">
                <span className="dmp-editor-label">{t('records.editor.time')}</span>
                <input
                  type="time"
                  className="dmp-editor-input"
                  value={time}
                  onChange={(event) => setTime(event.target.value)}
                />
                <span className="dmp-editor-hint">
                  {fill(t('records.editor.dateFixed'), record.date)}
                </span>
              </label>
              <label className="dmp-editor-field">
                <span className="dmp-editor-label">{t('records.editor.entryTitle')}</span>
                <input
                  className="dmp-editor-input"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  autoFocus
                />
              </label>
              <label className="dmp-editor-field">
                <span className="dmp-editor-label">{t('records.editor.body')}</span>
                <textarea
                  className="dmp-editor-textarea"
                  rows={Math.min(14, Math.max(5, body.split('\n').length + 1))}
                  value={body}
                  onChange={(event) => setBody(event.target.value)}
                />
              </label>
            </>
          ) : (
            <span className="dmp-editor-hint">{t('records.editor.empty')}</span>
          )}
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
