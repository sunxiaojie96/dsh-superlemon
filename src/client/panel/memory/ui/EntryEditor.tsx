/**
 * 知识 / 经验的编辑弹窗。
 *
 * 正文按小节拆成 textarea；使用记录、修改记录、变更记录等日志小节由宿主维护，不在这里编辑。
 * 修改说明只填「说明」部分，宿主会追加成 `- YYYY-MM-DD 说明`。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, X } from 'lucide-react'
import type { LemonMemoryUpdatePatch } from '../../../../shared/memory.ts'
import {
  USER_BASE_SECTIONS,
  USER_OPTIONAL_SECTIONS,
  USER_VERIFY_SECTION,
} from '../../../../shared/user-cognition.ts'
import type { UserKind } from '../../../../shared/user-cognition.ts'
import { fill, todayIso } from '../../utils/format.ts'
import type { ModuleItem } from '../model/types.ts'

const KNOWLEDGE_REQUIRED = ['概览', '机制和事实', '适用条件', '局限性', '依据来源'] as const
const KNOWLEDGE_OPTIONAL = ['概念和原理', '关键特征', '争议与未解决问题'] as const
const RELATED = '关联知识'
const EXPERIENCE_REQUIRED = ['概览', '经验', '适用范围', '限制'] as const

interface RelatedRow {
  id: string
  title: string
  note: string
}

interface EntryEditorProps {
  item: ModuleItem
  kind: 'knowledge' | 'experience' | 'user'
  /** kind === 'user' 时，决定正文必填/可选小节。 */
  userKind?: UserKind | undefined
  t: (key: string) => string
  relatedOptions?: readonly ModuleItem[] | undefined
  onSave: (patch: LemonMemoryUpdatePatch) => Promise<void>
  onClose: () => void
  onReload: () => void
}

function parseRelated(
  text: string,
  options: readonly ModuleItem[],
): { selected: RelatedRow[]; extra: string[] } {
  const byId = new Map(options.map((option) => [option.id, option]))
  const selected: RelatedRow[] = []
  const extra: string[] = []

  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line === '') continue
    const id = /K\d+/.exec(line)?.[0]
    const option = id === undefined ? undefined : byId.get(id)
    if (id === undefined || option === undefined) {
      extra.push(line)
      continue
    }

    let note = line.replace(id, '').replace(/^[-—–:：\s]+/, '').trim()
    if (note.startsWith(option.title)) note = note.slice(option.title.length)
    note = note.replace(/^[-—–:：\s]+/, '').trim()

    const existing = selected.find((row) => row.id === id)
    if (existing) {
      if (existing.note === '' && note !== '') existing.note = note
    } else {
      selected.push({ id, title: option.title, note })
    }
  }

  return { selected, extra }
}

function buildRelatedText(rows: readonly RelatedRow[], extra: readonly string[]): string {
  const lines = rows.map(
    (row) => `- ${row.id} ${row.title}${row.note.trim() === '' ? '' : `：${row.note.trim()}`}`,
  )
  return [...lines, ...extra].join('\n')
}

function splitTags(text: string): string[] {
  const seen = new Set<string>()
  const tags: string[] = []
  for (const part of text.split(/[,，]/)) {
    const tag = part.trim()
    if (tag !== '' && !seen.has(tag)) {
      seen.add(tag)
      tags.push(tag)
    }
  }
  return tags
}


function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function textareaRows(value: string): number {
  const lines = value.split('\n').length
  return Math.min(14, Math.max(4, lines + 1))
}

export function EntryEditor({
  item,
  kind,
  userKind = 'fact',
  t,
  relatedOptions = [],
  onSave,
  onClose,
  onReload,
}: EntryEditorProps) {
  const required =
    kind === 'knowledge'
      ? KNOWLEDGE_REQUIRED
      : kind === 'experience'
        ? EXPERIENCE_REQUIRED
        : USER_BASE_SECTIONS[userKind]
  const optional =
    kind === 'knowledge'
      ? KNOWLEDGE_OPTIONAL
      : kind === 'user'
        ? USER_OPTIONAL_SECTIONS[userKind].filter((name) => name !== USER_VERIFY_SECTION)
        : []
  const logName = kind === 'knowledge' ? '修改记录' : '变更记录'

  const original = useMemo(() => {
    const map = new Map<string, string>()
    for (const section of item.sections) map.set(section.name, section.text)
    return map
  }, [item])

  const originalRelated = original.get(RELATED) ?? ''
  const initialRelated = useMemo(
    () => parseRelated(originalRelated, relatedOptions),
    [originalRelated, relatedOptions],
  )

  const [title, setTitle] = useState(item.title)
  const [tagsText, setTagsText] = useState(item.tags.join(', '))
  const [sections, setSections] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {}
    for (const name of required) initial[name] = original.get(name) ?? ''
    for (const name of optional) initial[name] = original.get(name) ?? ''
    return initial
  })
  const [related, setRelated] = useState<RelatedRow[]>(initialRelated.selected)
  const [relatedExtra, setRelatedExtra] = useState<string[]>(initialRelated.extra)
  const [note, setNote] = useState(t('editor.note.default'))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [discard, setDiscard] = useState(false)
  const [showOptional, setShowOptional] = useState(() =>
    optional.some((name) => (original.get(name) ?? '').trim() !== ''),
  )
  const titleRef = useRef<HTMLInputElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)

  const tags = useMemo(() => splitTags(tagsText), [tagsText])

  const relatedText = useMemo(
    () => buildRelatedText(related, relatedExtra),
    [related, relatedExtra],
  )

  const sectionChanges = useMemo(() => {
    const patch: Record<string, string> = {}
    for (const name of [...required, ...optional]) {
      const next = (sections[name] ?? '').trim()
      const before = (original.get(name) ?? '').trim()
      if (next !== before) patch[name] = next
    }
    if (kind === 'knowledge' && relatedText.trim() !== originalRelated.trim()) {
      patch[RELATED] = relatedText.trim()
    }
    return patch
  }, [kind, optional, original, originalRelated, relatedText, required, sections])

  const relatedChanged = kind === 'knowledge' && relatedText.trim() !== originalRelated.trim()

  const titleChanged = title.trim() !== item.title
  const tagsChanged = !sameStrings(tags, item.tags)
  const contentChanged = Object.keys(sectionChanges).length > 0
  const dirty = titleChanged || tagsChanged || contentChanged || relatedChanged

  const logText = original.get(logName)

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
  }, [dirty, saving])

  function requestClose(): void {
    if (saving) return
    if (dirty) {
      setDiscard(true)
      return
    }
    onClose()
  }

  function validate(): string | null {
    if (title.trim() === '') return t('editor.validation.title')
    if (tags.length < 2 || tags.length > 8) return t('editor.validation.tags')
    for (const name of required) {
      if ((sections[name] ?? '').trim() === '') return fill(t('editor.validation.section'), name)
    }
    if (kind === 'user') {
      for (const name of optional) {
        const before = (original.get(name) ?? '').trim()
        if (before !== '' && (sections[name] ?? '').trim() === '') {
          return fill(t('editor.validation.optionalClear'), name)
        }
      }
    }
    if (dirty && note.trim() === '') return t('editor.validation.note')
    return null
  }

  async function submit(): Promise<void> {
    const message = validate()
    if (message !== null) {
      setError(message)
      return
    }
    if (!dirty) return

    const patch: LemonMemoryUpdatePatch = {}
    if (titleChanged) patch.title = title.trim()
    if (tagsChanged) patch.tags = tags
    if (contentChanged) patch.sections = sectionChanges
    patch.changeNote = note.trim()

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

  function addRelated(id: string): void {
    if (id === '' || related.some((row) => row.id === id)) return
    const option = relatedOptions.find((candidate) => candidate.id === id)
    if (option === undefined) return
    setRelated((prev) => [...prev, { id: option.id, title: option.title, note: '' }])
  }

  function setRelatedNote(id: string, note: string): void {
    setRelated((prev) => prev.map((row) => (row.id === id ? { ...row, note } : row)))
  }

  function removeRelated(id: string): void {
    setRelated((prev) => prev.filter((row) => row.id !== id))
  }

  function clearRelated(): void {
    setRelated([])
    setRelatedExtra([])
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
        aria-label={fill(t('editor.title'), item.id)}
      >
        <header className="dmp-modal-head">
          <div className="dmp-modal-head-text">
            <div className="dmp-modal-title">{fill(t('editor.title'), item.id)}</div>
            <div className="dmp-modal-sub">{t(kind === 'user' ? 'editor.subtitle.user' : 'editor.subtitle')}</div>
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
              {t('editor.field.title')} <em>*</em>
            </span>
            <input
              ref={titleRef}
              className="dmp-editor-input"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>

          <label className="dmp-editor-field">
            <span className="dmp-editor-label">{t('editor.field.tags')}</span>
            <input
              className="dmp-editor-input"
              value={tagsText}
              placeholder={t('editor.placeholder.tags')}
              onChange={(event) => setTagsText(event.target.value)}
            />
            <span className="dmp-editor-hint">{t('editor.hint.tags')}</span>
          </label>

          <div className="dmp-editor-section-head">
            <span className="dmp-editor-label">{t('editor.sections')}</span>
            <span className="dmp-editor-hint">{t('editor.sectionHint')}</span>
          </div>

          {required.map((name) => (
            <label className="dmp-editor-field" key={name}>
              <span className="dmp-editor-label">
                {name} <em>*</em>
              </span>
              <textarea
                className="dmp-editor-textarea"
                rows={textareaRows(sections[name] ?? '')}
                value={sections[name] ?? ''}
                onChange={(event) =>
                  setSections((prev) => ({ ...prev, [name]: event.target.value }))
                }
              />
            </label>
          ))}

          {optional.length > 0 ? (
            <div className="dmp-editor-optional">
              <button
                type="button"
                className="dmp-editor-more"
                aria-expanded={showOptional}
                onClick={() => setShowOptional((value) => !value)}
              >
                <span>{t('editor.more')}</span>
                <ChevronDown
                  size={14}
                  strokeWidth={1.8}
                  className={showOptional ? 'dmp-editor-chevron is-open' : 'dmp-editor-chevron'}
                  aria-hidden="true"
                />
              </button>
              {showOptional ? <span className="dmp-editor-hint">{t('editor.optionalHint')}</span> : null}
              {showOptional
                ? optional.map((name) => (
                    <label className="dmp-editor-field" key={name}>
                      <span className="dmp-editor-label">{name}</span>
                      <textarea
                        className="dmp-editor-textarea"
                        rows={textareaRows(sections[name] ?? '')}
                        value={sections[name] ?? ''}
                        onChange={(event) =>
                          setSections((prev) => ({ ...prev, [name]: event.target.value }))
                        }
                      />
                    </label>
                  ))
                : null}
            </div>
          ) : null}

          {kind === 'knowledge' ? (
            <div className="dmp-editor-related">
              <div className="dmp-editor-related-head">
                <span className="dmp-editor-label">{RELATED}</span>
                {related.length > 0 || relatedExtra.length > 0 ? (
                  <button type="button" className="dmp-editor-clear" onClick={clearRelated}>
                    {t('editor.relatedClear')}
                  </button>
                ) : null}
              </div>
              <span className="dmp-editor-hint">{t('editor.relatedHint')}</span>
              <select
                className="dmp-editor-select"
                value=""
                onChange={(event) => addRelated(event.target.value)}
              >
                <option value="">{t('editor.relatedAdd')}</option>
                {relatedOptions
                  .filter(
                    (option) =>
                      option.id !== item.id && !related.some((row) => row.id === option.id),
                  )
                  .map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.id} · {option.title}
                    </option>
                  ))}
              </select>
              {related.length > 0 ? (
                <div className="dmp-editor-related-list">
                  {related.map((row) => (
                    <div className="dmp-editor-related-row" key={row.id}>
                      <span className="dmp-mem-badge">{row.id}</span>
                      <span className="dmp-editor-related-title">{row.title}</span>
                      <input
                        className="dmp-editor-input"
                        value={row.note}
                        placeholder={t('editor.relatedNote')}
                        onChange={(event) => setRelatedNote(row.id, event.target.value)}
                      />
                      <button
                        type="button"
                        className="dmp-editor-related-remove"
                        aria-label={t('editor.relatedRemove')}
                        onClick={() => removeRelated(row.id)}
                      >
                        <X size={13} strokeWidth={1.8} aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <span className="dmp-editor-hint">{t('editor.relatedEmpty')}</span>
              )}
              {relatedExtra.length > 0 ? (
                <span className="dmp-editor-hint">{t('editor.relatedExtra')}</span>
              ) : null}
            </div>
          ) : null}

          <div className="dmp-editor-note">
            <label className="dmp-editor-field">
              <span className="dmp-editor-label">{t('editor.note')}</span>
              <input
                className="dmp-editor-input"
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            </label>
            <div className="dmp-editor-preview">
              <span>{t('editor.notePreview')}</span>
              <code>- {todayIso()} {note.trim() === '' ? t('editor.note.default') : note.trim()}</code>
            </div>
            <span className="dmp-editor-hint">
              {t(kind === 'user' ? 'editor.noteHint.user' : 'editor.noteHint')}
            </span>
          </div>

          {logText !== undefined ? (
            <details className="dmp-editor-log">
              <summary>{fill(t('editor.logReadonly'), logName)}</summary>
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
