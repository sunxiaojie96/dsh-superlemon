/**
 * 日记录编辑弹窗。
 *
 * 摘要和标签可改、摘要不能删；条目的时间/标题/正文可改、可删除；
 * 新增一条填时间、标题、正文。时间只填 HH:MM，日期固定为当前记录那一天。
 */

import { useEffect, useRef, useState } from 'react'
import { Plus, Trash2, X } from 'lucide-react'
import { fill, todayIso } from '../../utils/format.ts'
import { SUMMARY_MAX, nowTime, parseTags, validateEntry, validateSummary } from '../model/editor-utils.ts'
import type { DayRecord, RecordEntry } from '../model/types.ts'

interface DraftEntry extends RecordEntry {
  key: string
  existing: boolean
}

interface RecordEditorProps {
  record: DayRecord
  t: (key: string) => string
  onSave: (next: DayRecord) => void | Promise<void>
  onClose: () => void
}



function toEntries(record: DayRecord): DraftEntry[] {
  return record.entries.map((entry, index) => ({
    ...entry,
    key: `orig-${index}-${entry.time}`,
    existing: true,
  }))
}

export function RecordEditor({ record, t, onSave, onClose }: RecordEditorProps) {
  const [summary, setSummary] = useState(record.summary)
  const [tagsText, setTagsText] = useState(record.tags.join(', '))
  const [entries, setEntries] = useState<DraftEntry[]>(() => toEntries(record))
  const [newTime, setNewTime] = useState(record.date === todayIso() ? nowTime() : '09:00')
  const [newTitle, setNewTitle] = useState('')
  const [newBody, setNewBody] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [addError, setAddError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [discard, setDiscard] = useState(false)
  const bodyRef = useRef<HTMLDivElement>(null)
  const keyRef = useRef(0)

  const tags = parseTags(tagsText)
  const dirty =
    summary !== record.summary ||
    JSON.stringify(tags) !== JSON.stringify(record.tags) ||
    JSON.stringify(entries.map(({ time, title, body }) => ({ time, title, body }))) !==
      JSON.stringify(record.entries)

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
    const summaryMessage = validateSummary(summary, t)
    if (summaryMessage !== null) return summaryMessage
    if (tags.length === 0) return t('records.editor.validation.tags')

    const seen = new Set<string>()
    for (const entry of entries) {
      const message = validateEntry(record, entry, t)
      if (message !== null) return message
      if (seen.has(entry.time)) return t('records.editor.validation.duplicateTime')
      seen.add(entry.time)
    }
    return null
  }

  function addEntry(): void {
    const draft: RecordEntry = { time: newTime, title: newTitle, body: newBody }
    const message = validateEntry(record, draft, t)
    if (message !== null) {
      setAddError(message)
      return
    }
    if (entries.some((entry) => entry.time === draft.time)) {
      setAddError(t('records.editor.validation.duplicateTime'))
      return
    }
    keyRef.current += 1
    setEntries((prev) => [
      ...prev,
      { ...draft, title: draft.title.trim(), key: `new-${keyRef.current}`, existing: false },
    ])
    setNewTitle('')
    setNewBody('')
    setAddError(null)
  }

  function removeEntry(key: string): void {
    setEntries((prev) => prev.filter((entry) => entry.key !== key))
  }

  async function submit(): Promise<void> {
    const message = validate()
    if (message !== null) {
      setError(message)
      return
    }
    const sorted = [...entries].sort((left, right) => left.time.localeCompare(right.time))
    const next: DayRecord = {
      ...record,
      summary: summary.trim(),
      tags,
      entries: sorted.map(({ time, title, body }) => ({
        time,
        title: title.trim(),
        body: body.replace(/^\n+|\n+$/g, ''),
      })),
    }
    setSaving(true)
    setError(null)
    try {
      await onSave(next)
      setSaving(false)
      onClose()
    } catch (cause) {
      setSaving(false)
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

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
        aria-label={fill(t('records.editor.title'), record.date)}
      >
        <header className="dmp-modal-head">
          <div className="dmp-modal-head-text">
            <div className="dmp-modal-title">{fill(t('records.editor.title'), record.date)}</div>
            <div className="dmp-modal-sub">
              {t('records.editor.subtitle')}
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
                <strong>{t('records.editor.error')}</strong>
                <span>{error}</span>
              </div>
            </div>
          ) : null}

          <label className="dmp-editor-field">
            <span className="dmp-editor-label">{t('records.editor.summary')}</span>
            <textarea
              className="dmp-editor-textarea"
              rows={3}
              maxLength={SUMMARY_MAX}
              value={summary}
              onChange={(event) => setSummary(event.target.value)}
            />
            <span className="dmp-editor-hint">
              {t('records.editor.summaryHint')} {summary.length}/{SUMMARY_MAX}
            </span>
          </label>

          <label className="dmp-editor-field">
            <span className="dmp-editor-label">{t('records.editor.tags')}</span>
            <input
              className="dmp-editor-input"
              value={tagsText}
              placeholder={t('records.editor.tagsPlaceholder')}
              onChange={(event) => setTagsText(event.target.value)}
            />
            <span className="dmp-editor-hint">{t('records.editor.tagsHint')}</span>
          </label>

          <div className="dmp-editor-section-head">
            <span className="dmp-editor-label">{t('records.editor.entries')}</span>
            <span className="dmp-editor-hint">{t('records.editor.entriesHint')}</span>
          </div>

          {entries.length === 0 ? (
            <span className="dmp-editor-hint">{t('records.editor.empty')}</span>
          ) : (
            <div className="dmp-rec-editor-list">
              {entries.map((entry) => (
                <div className="dmp-rec-editor-entry" key={entry.key}>
                  <div className="dmp-rec-editor-entry-head">
                    <input
                      type="time"
                      className="dmp-editor-input dmp-rec-editor-time-input"
                      aria-label={t('records.editor.time')}
                      value={entry.time}
                      onChange={(event) =>
                        setEntries((prev) =>
                          prev.map((item) =>
                            item.key === entry.key ? { ...item, time: event.target.value } : item,
                          ),
                        )
                      }
                    />
                    <button
                      type="button"
                      className="dmp-editor-related-remove"
                      aria-label={t('records.editor.remove')}
                      onClick={() => removeEntry(entry.key)}
                    >
                      <Trash2 size={13} strokeWidth={1.8} aria-hidden="true" />
                    </button>
                  </div>
                  <input
                    className="dmp-editor-input"
                    value={entry.title}
                    aria-label={t('records.editor.entryTitle')}
                    placeholder={t('records.editor.entryTitle')}
                    onChange={(event) =>
                      setEntries((prev) =>
                        prev.map((item) =>
                          item.key === entry.key ? { ...item, title: event.target.value } : item,
                        ),
                      )
                    }
                  />
                  <textarea
                    className="dmp-editor-textarea"
                    rows={Math.min(12, Math.max(4, entry.body.split('\n').length + 1))}
                    value={entry.body}
                    aria-label={t('records.editor.body')}
                    placeholder={t('records.editor.body')}
                    onChange={(event) =>
                      setEntries((prev) =>
                        prev.map((item) =>
                          item.key === entry.key ? { ...item, body: event.target.value } : item,
                        ),
                      )
                    }
                  />
                </div>
              ))}
            </div>
          )}

          <div className="dmp-rec-editor-add">
            <div className="dmp-rec-editor-add-head">
              <span className="dmp-editor-label">{t('records.editor.addTitle')}</span>
              <span className="dmp-editor-hint">
                {fill(t('records.editor.dateFixed'), record.date)}
              </span>
            </div>
            <div className="dmp-rec-editor-add-row">
              <label className="dmp-editor-field">
                <span className="dmp-editor-label">{t('records.editor.time')}</span>
                <input
                  type="time"
                  className="dmp-editor-input"
                  value={newTime}
                  onChange={(event) => setNewTime(event.target.value)}
                />
              </label>
              <label className="dmp-editor-field">
                <span className="dmp-editor-label">{t('records.editor.entryTitle')}</span>
                <input
                  className="dmp-editor-input"
                  value={newTitle}
                  onChange={(event) => setNewTitle(event.target.value)}
                />
              </label>
            </div>
            <label className="dmp-editor-field">
              <span className="dmp-editor-label">{t('records.editor.body')}</span>
              <textarea
                className="dmp-editor-textarea"
                rows={4}
                value={newBody}
                onChange={(event) => setNewBody(event.target.value)}
              />
            </label>
            {addError !== null ? <div className="dmp-editor-error">{addError}</div> : null}
            <button
              type="button"
              className="dmp-btn-ghost dmp-rec-editor-add-button"
              onClick={addEntry}
            >
              <Plus size={13} strokeWidth={1.8} aria-hidden="true" />
              <span>{t('records.editor.add')}</span>
            </button>
          </div>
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
