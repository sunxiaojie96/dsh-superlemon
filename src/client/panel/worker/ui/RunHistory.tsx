/** 运行记录列表：详情弹窗和「运行记录」弹窗共用。 */

import { useState } from 'react'
import {
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  MessageSquare,
  Wrench,
} from 'lucide-react'

import type {
  WorkerProcessResult,
  WorkerProcessStep,
  WorkerRunRecord,
} from '../../../../shared/worker.ts'
import { notify } from '../../../ui/notify.ts'
import {
  fill,
  formatClock,
  formatDuration,
  formatTokens,
  outcomeClass,
  outcomeKey,
} from '../model/format.ts'
import type { Translate } from '../model/format.ts'
import { runTriggerLabel } from '../../trigger/labels.ts'

interface RunItemProps {
  t: Translate
  run: WorkerRunRecord
  onLoadProcess?: ((run: WorkerRunRecord) => Promise<WorkerProcessResult>) | undefined
}

function textLabel(t: Translate, run: WorkerRunRecord): string {
  if (run.reported === true) return t('wk.reportLabel')
  if (run.reported === false) return t('wk.replyLabel')
  // 旧记录没有 reported：回复与正文不同，说明正文更像汇报摘要；否则按回复算。
  if (run.reply !== '' && run.reply !== run.text) return t('wk.reportLabel')
  if (run.reply !== '') return t('wk.replyLabel')
  return t('wk.bodyLabel')
}

function ProcessStep({ t, step }: { t: Translate; step: WorkerProcessStep }) {
  const [open, setOpen] = useState(false)
  const failed = step.kind === 'tool' && step.ok === false
  const hasBody = step.kind === 'tool'
    ? (step.args !== undefined && step.args !== '') || (step.result !== undefined && step.result !== '')
    : step.text !== ''

  return (
    <li className={`dmp-wk-step is-${step.kind}${failed ? ' is-failed' : ''}`}>
      <button
        type="button"
        className="dmp-wk-step-head"
        aria-expanded={hasBody ? open : undefined}
        disabled={!hasBody}
        onClick={() => setOpen((value) => !value)}
      >
        {step.kind === 'thinking' ? (
          <Brain size={12} strokeWidth={1.9} aria-hidden="true" />
        ) : step.kind === 'reply' ? (
          <MessageSquare size={12} strokeWidth={1.9} aria-hidden="true" />
        ) : step.ok === false ? (
          <CircleAlert size={12} strokeWidth={1.9} aria-hidden="true" />
        ) : step.ok === true ? (
          <CheckCircle2 size={12} strokeWidth={1.9} aria-hidden="true" />
        ) : (
          <Wrench size={12} strokeWidth={1.9} aria-hidden="true" />
        )}
        <span className="dmp-wk-step-label">
          {step.kind === 'thinking'
            ? t('wk.thinkingLabel')
            : step.kind === 'reply'
              ? t('wk.actionReply')
              : step.tool ?? t('wk.actionTool')}
        </span>
        {step.text === '' ? null : <span className="dmp-wk-step-summary">{step.text}</span>}
        <span className="dmp-wk-step-time">{formatClock(step.at)}</span>
        {step.durationMs === undefined ? null : (
          <span className="dmp-wk-step-duration">{formatDuration(step.durationMs)}</span>
        )}
        {hasBody ? (
          <ChevronRight
            size={11}
            strokeWidth={1.9}
            className={`dmp-wk-step-chevron${open ? ' is-open' : ''}`}
            aria-hidden="true"
          />
        ) : null}
      </button>
      {hasBody && open ? (
        <div className="dmp-wk-step-body">
          {step.kind !== 'tool' ? (
            <p className="dmp-wk-step-text">{step.text}</p>
          ) : (
            <>
              {step.args === undefined || step.args === '' ? null : (
                <div className="dmp-wk-step-block">
                  <span className="dmp-wk-run-label">{t('wk.processArgs')}</span>
                  <pre className="dmp-wk-step-pre">{step.args}</pre>
                </div>
              )}
              {step.result === undefined || step.result === '' ? null : (
                <div className="dmp-wk-step-block">
                  <span className="dmp-wk-run-label">{t('wk.processResult')}</span>
                  <pre className="dmp-wk-step-pre">{step.result}</pre>
                </div>
              )}
            </>
          )}
        </div>
      ) : null}
    </li>
  )
}

export function RunItem({ t, run, onLoadProcess }: RunItemProps) {
  const tokens = formatTokens(run.usage)
  const [expanded, setExpanded] = useState(false)
  const [processOpen, setProcessOpen] = useState(false)
  const [process, setProcess] = useState<WorkerProcessResult | null>(null)
  const [processLoading, setProcessLoading] = useState(false)
  const [processError, setProcessError] = useState<string | null>(null)

  const primaryText = run.text !== '' ? run.text : run.reply
  const primaryLabel = run.text !== '' ? textLabel(t, run) : t('wk.replyLabel')
  const previewText = primaryText !== '' ? primaryText : run.note
  const previewIsNote = primaryText === '' && run.note !== ''
  const hasSupplement = (run.reply !== '' && run.text !== '' && run.reply !== run.text)
    || run.note !== ''
    || (run.input !== undefined && run.input !== '')

  const toggleProcess = (): void => {
    if (processOpen) {
      setProcessOpen(false)
      return
    }
    setProcessOpen(true)
    if (process !== null || processLoading || onLoadProcess === undefined) return
    setProcessLoading(true)
    setProcessError(null)
    void onLoadProcess(run).then((result) => {
      setProcess(result)
    }).catch((caught: unknown) => {
      setProcessError(caught instanceof Error ? caught.message : String(caught))
    }).finally(() => {
      setProcessLoading(false)
    })
  }

  return (
    <li
      className={`dmp-wk-run${expanded ? ' is-open' : ''}`}
      onClick={expanded ? undefined : () => setExpanded(true)}
    >
      <div
        className="dmp-wk-run-head"
        onClick={expanded ? () => setExpanded(false) : undefined}
      >
        <span className={`dmp-wk-outcome is-${outcomeClass(run.outcome)}`}>{t(outcomeKey(run.outcome))}</span>
        <span className="dmp-wk-run-time">{formatClock(run.ts)}</span>
        <span className="dmp-wk-run-trigger">{runTriggerLabel(t, run.trigger, run.triggerAfter, run.triggerOn)}</span>
        <span className="dmp-wk-run-meta">{formatDuration(run.durationMs)}</span>
        {tokens === '' ? null : <span className="dmp-wk-run-meta">{tokens}</span>}
        {run.truncated ? <span className="dmp-wk-truncated">{t('wk.truncated')}</span> : null}
        {run.conversationFallbackKind === 'session-held' ? (
          <span className="dmp-wk-conversation-held" title={run.conversationFallback}>
            {t('wk.conversationHeldChip')}
          </span>
        ) : null}
        <button
          type="button"
          className={`dmp-wk-run-toggle${expanded ? ' is-open' : ''}`}
          aria-expanded={expanded}
          aria-label={expanded ? t('wk.collapseRun') : t('wk.expandRun')}
          title={expanded ? t('wk.collapseRun') : t('wk.expandRun')}
          onClick={(event) => {
            event.stopPropagation()
            setExpanded((value) => !value)
          }}
        >
          <ChevronDown size={13} strokeWidth={1.8} aria-hidden="true" />
        </button>
      </div>

      {!expanded && previewText !== '' ? (
        <p className={`dmp-wk-run-preview${previewIsNote ? ' is-note' : ''}`}>{previewText}</p>
      ) : null}

      {expanded ? (
        <div className="dmp-wk-run-body">
          {primaryText === '' ? null : (
            <section className="dmp-wk-run-module">
              <h4 className="dmp-wk-run-module-title">{primaryLabel}</h4>
              <p className="dmp-wk-run-text">{primaryText}</p>
            </section>
          )}

          {hasSupplement ? (
            <section className="dmp-wk-run-module">
              <h4 className="dmp-wk-run-module-title">{t('wk.supplementInfo')}</h4>
              {run.reply !== '' && run.text !== '' && run.reply !== run.text ? (
                <div className="dmp-wk-run-block">
                  <span className="dmp-wk-run-label">{t('wk.replyLabel')}</span>
                  <p className="dmp-wk-run-text is-reply">{run.reply}</p>
                </div>
              ) : null}
              {run.note === '' ? null : (
                <div className="dmp-wk-run-block">
                  <span className="dmp-wk-run-label">{t('wk.noteLabel')}</span>
                  <p className="dmp-wk-run-note">{run.note}</p>
                </div>
              )}
              {run.input === undefined || run.input === '' ? null : (
                <div className="dmp-wk-run-block">
                  <span className="dmp-wk-run-label">{t('wk.taskInputLabel')}</span>
                  <p className="dmp-wk-run-text is-input">{run.input}</p>
                </div>
              )}
            </section>
          ) : null}

          <section className="dmp-wk-run-module">
            <h4 className="dmp-wk-run-module-title">{t('wk.runInfoTitle')}</h4>
            <dl className="dmp-wk-run-info">
              <dt>{t('wk.kvRunId')}</dt>
              <dd><code>{run.runId}</code></dd>
              <dt>{t('wk.kvSessionId')}</dt>
              <dd><code>{run.sessionId}</code></dd>
              <dt>{t('wk.kvModel')}</dt>
              <dd>
                {run.model === null ? (
                  t('wk.notRecorded')
                ) : (
                  <code>{`${run.model.provider}/${run.model.model}`}</code>
                )}
              </dd>
              <dt>{t('wk.kvConversationMode')}</dt>
              <dd>
                {run.conversationMode === undefined
                  ? t('wk.notRecorded')
                  : t(run.conversationMode === 'reuse' ? 'wk.conversationReuseRun' : 'wk.conversationNewRun')}
              </dd>
            </dl>
            {run.conversationFallback === undefined ? null : (
              <div className="dmp-wk-run-block dmp-wk-run-fallback">
                <span className="dmp-wk-run-label">{t('wk.conversationFallback')}</span>
                <p className={run.conversationFallbackKind === 'session-held' ? 'dmp-wk-run-note' : 'dmp-wk-run-text'}>
                  {run.conversationFallbackKind === 'session-held'
                    ? t('wk.conversationHeldHint')
                    : run.conversationFallback}
                </p>
                {run.conversationFallbackKind === 'session-held' ? (
                  <p className="dmp-wk-run-fallback-reason" title={run.conversationFallback}>
                    {run.conversationFallback}
                  </p>
                ) : null}
              </div>
            )}
          </section>

          {onLoadProcess === undefined ? null : (
            <section className="dmp-wk-run-module dmp-wk-process">
              <button
                type="button"
                className="dmp-wk-process-toggle"
                aria-expanded={processOpen}
                onClick={(event) => {
                  event.stopPropagation()
                  toggleProcess()
                }}
              >
                <ChevronRight
                  size={12}
                  strokeWidth={1.9}
                  className={`dmp-wk-process-chevron${processOpen ? ' is-open' : ''}`}
                  aria-hidden="true"
                />
                <span>{t('wk.processTitle')}</span>
                {process === null ? null : (
                  <span className="dmp-wk-process-count">
                    {fill(t('wk.processSteps'), { n: process.total })}
                  </span>
                )}
              </button>
              {processOpen ? (
                <div className="dmp-wk-process-body">
                  {processLoading && process === null ? (
                    <p className="dmp-wk-runs-empty">{t('wk.processLoading')}</p>
                  ) : null}
                  {processError !== null ? (
                    <p className="dmp-wk-run-note">{processError}</p>
                  ) : null}
                  {process === null ? null : (
                    <>
                      {process.note === undefined ? null : (
                        <p className="dmp-wk-process-note">{process.note}</p>
                      )}
                      {process.steps.length === 0 && process.note === undefined ? (
                        <p className="dmp-wk-runs-empty">{t('wk.processEmpty')}</p>
                      ) : null}
                      {process.steps.length === 0 ? null : (
                        <ol className="dmp-wk-steps">
                          {process.steps.map((step, index) => (
                            <ProcessStep key={`${step.seq}-${step.kind}-${index}`} t={t} step={step} />
                          ))}
                        </ol>
                      )}
                      {process.truncated ? (
                        <p className="dmp-wk-process-note">
                          {fill(t('wk.processTruncated'), { n: process.steps.length })}
                        </p>
                      ) : null}
                    </>
                  )}
                </div>
              ) : null}
            </section>
          )}
        </div>
      ) : null}
    </li>
  )
}

interface RunHistoryProps {
  t: Translate
  runs: readonly WorkerRunRecord[]
  filePath: string
  onLoadProcess?: ((run: WorkerRunRecord) => Promise<WorkerProcessResult>) | undefined
}

export function RunHistory({ t, runs, filePath, onLoadProcess }: RunHistoryProps) {
  const [copied, setCopied] = useState(false)

  const copy = (): void => {
    void navigator.clipboard.writeText(filePath).then(
      () => {
        setCopied(true)
        notify(t('wk.copied'), { tone: 'success' })
        window.setTimeout(() => setCopied(false), 1500)
      },
      () => undefined,
    )
  }

  return (
    <div className="dmp-wk-runs">
      {runs.length === 0 ? (
        <p className="dmp-wk-runs-empty">{t('wk.runsEmpty')}</p>
      ) : (
        <ol className="dmp-wk-run-list">
          {runs.map((run) => (
            <RunItem key={run.runId} t={t} run={run} onLoadProcess={onLoadProcess} />
          ))}
        </ol>
      )}
      <div className="dmp-wk-runs-path">
        <code>{filePath}</code>
        <button type="button" className="dmp-wk-copy" onClick={copy}>
          {copied ? t('wk.copied') : t('wk.copyPath')}
        </button>
      </div>
    </div>
  )
}
