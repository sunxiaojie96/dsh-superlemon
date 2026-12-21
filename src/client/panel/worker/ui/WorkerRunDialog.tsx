/** 手动运行 Worker 前的任务输入：留空执行 task.md，填写则只替换这一次。 */

import { useEffect, useState } from 'react'
import { Play, X } from 'lucide-react'

import { WORKER_TASK_INPUT_LIMIT } from '../../../../shared/worker.ts'
import { fill } from '../model/format.ts'
import type { Translate } from '../model/format.ts'
import type { WorkerView } from '../model/types.ts'

interface WorkerRunDialogProps {
  t: Translate
  worker: WorkerView
  onCancel: () => void
  onRun: (task: string) => void
}

export function WorkerRunDialog({ t, worker, onCancel, onRun }: WorkerRunDialogProps) {
  const [task, setTask] = useState('')
  const tooLong = task.length > WORKER_TASK_INPUT_LIMIT

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      onCancel()
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [onCancel])

  const submit = (): void => {
    if (tooLong) return
    onRun(task.trim())
  }

  return (
    <div className="dmp-wk-overlay is-run" onClick={onCancel}>
      <div
        className="dmp-wk-modal dmp-wk-run-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('wk.runTaskTitle')}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="dmp-wk-modal-head">
          <div className="dmp-wk-modal-titlewrap">
            <span className="dmp-wk-modal-icon" aria-hidden="true">
              <Play size={15} strokeWidth={1.8} />
            </span>
            <div>
              <h3>{t('wk.runTaskTitle')}</h3>
              <p>{worker.name}</p>
            </div>
          </div>
          <button type="button" className="dmp-wk-modal-close" aria-label={t('wk.close')} onClick={onCancel}>
            <X size={16} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </header>

        <div className="dmp-wk-modal-body">
          <div className="dmp-wk-run-field">
            <div className="dmp-wk-run-field-head">
              <label htmlFor="dmp-wk-run-task">{t('wk.runTaskLabel')}</label>
              <span className={tooLong ? 'dmp-wk-run-count is-over' : 'dmp-wk-run-count'}>
                {fill(t('wk.runTaskCount'), { n: String(task.length), max: String(WORKER_TASK_INPUT_LIMIT) })}
              </span>
            </div>
            <textarea
              id="dmp-wk-run-task"
              className="dmp-wk-input is-textarea dmp-wk-run-task"
              value={task}
              placeholder={t('wk.runTaskPlaceholder')}
              aria-invalid={tooLong}
              autoFocus
              onChange={(event) => setTask(event.target.value)}
            />
            <p className="dmp-wk-run-hint">{t('wk.runTaskHint')}</p>
            {tooLong ? (
              <p className="dmp-wk-run-error" role="alert">
                {fill(t('wk.runTaskTooLong'), {
                  n: String(task.length),
                  max: String(WORKER_TASK_INPUT_LIMIT),
                })}
              </p>
            ) : null}
          </div>
        </div>

        <footer className="dmp-wk-modal-actions">
          <button type="button" className="dmp-wk-btn is-ghost" onClick={onCancel}>
            {t('wk.cancel')}
          </button>
          <button type="button" className="dmp-wk-btn is-primary" disabled={tooLong} onClick={submit}>
            <Play size={13} aria-hidden="true" />
            <span>{t('wk.start')}</span>
          </button>
        </footer>
      </div>
    </div>
  )
}
