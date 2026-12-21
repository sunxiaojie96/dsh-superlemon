/**
 * Worker 工牌：把"身份"和"在岗状态"放在一张证上。
 *
 * 结构：照片 + 身份区 → 值班记录 → 操作栏；卡片底纹是淡出的小方块。
 * 静态时格子各自停在自己的相位上，深浅本来就不一样；hover / 运行中只是继续呼吸。
 * 运行中的工牌只有方格底纹在呼吸、顶部一条扫光条掠过，其余保持安静。
 */

import {
  Activity,
  Bot,
  CalendarClock,
  ChevronRight,
  Cpu,
  Loader2,
  Package,
  Play,
  Square,
} from 'lucide-react'

import { BlockMosaic } from '../../components/BlockMosaic.tsx'
import {
  fill,
  formatClock,
  formatDuration,
  formatElapsed,
  nextRunText,
  workerTriggerText,
  outcomeClass,
  outcomeKey,
  outcomeTone,
  permissionLabel,
  recentDeliverables,
  spaceLabel,
  workerTone,
  modelTextOf,
} from '../model/format.ts'
import type { Translate } from '../model/format.ts'
import type { WorkerView } from '../model/types.ts'
import { WorkerActionLine } from './WorkerActionLine.tsx'

interface WorkerCardProps {
  t: Translate
  worker: WorkerView
  /** 已解析的头像 data URL；null 显示 Bot。 */
  avatarSrc: string | null
  now: number
  onOpen: () => void
  onStart: () => void
  /** 停止正在运行的 Worker；running 为 false 时不会被调用。 */
  onStop: () => void
  /** 从关系图/时间轴跳过来时高亮一次。 */
  flash?: boolean
}

export function WorkerCard({ t, worker, avatarSrc, now, onOpen, onStart, onStop, flash = false }: WorkerCardProps) {
  const tone = workerTone(worker)
  const running = worker.running
  const elapsed = running && worker.startedAt !== null ? formatElapsed(worker.startedAt, now) : null
  const pulse = worker.runs.slice(0, 7).reverse()
  const disabledReason = worker.problems.length > 0 ? worker.problems[0] : undefined
  const role = `${spaceLabel(t, worker.space)} · ${permissionLabel(t, worker.permission)}`
  const next = running || (worker.trigger === 'cron' && worker.schedule === '') ? '' : nextRunText(t, worker)
  const model = modelTextOf(worker.model, t('wk.modelInherit'))
  const deliverableCount = recentDeliverables(worker.runs, 99).length

  return (
    <article
      data-wk-name={worker.name}
      className={[
        'dmp-wk-id',
        'dmp-mosaic-host',
        `is-tone-${tone}`,
        running ? 'is-running' : '',
        worker.enabled ? '' : 'is-disabled',
        flash ? 'is-flash' : '',
      ]
        .filter((part) => part.length > 0)
        .join(' ')}
      role="button"
      tabIndex={0}
      aria-label={worker.name}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        onOpen()
      }}
    >
      <BlockMosaic seed={worker.name} tone={tone} active={running} variant="worker" />
      <span className="dmp-wk-id-sweep" aria-hidden="true" />

      <div className="dmp-wk-id-body">
        <span className="dmp-wk-id-photo">
          {avatarSrc === null ? (
            <span className="dmp-wk-id-photo-fallback" aria-hidden="true">
              <Bot size={36} strokeWidth={1.5} />
            </span>
          ) : (
            <img src={avatarSrc} alt="" draggable={false} loading="lazy" />
          )}
          <span className={`dmp-wk-dot is-${tone}`} aria-hidden="true" />
        </span>

        <div className="dmp-wk-id-info">
          <div className="dmp-wk-id-name-row">
            <span className="dmp-wk-id-name">{worker.name}</span>
          </div>
          <p className="dmp-wk-id-role">{role}</p>
          <p className="dmp-wk-id-desc">{worker.description === '' ? t('wk.noDescription') : worker.description}</p>
        </div>
      </div>

      <div className="dmp-wk-id-duty">
        <div className="dmp-wk-id-row">
          <CalendarClock size={11} aria-hidden="true" />
          <span className="dmp-wk-id-schedule" title={t('wk.kvSchedule')}>
            {workerTriggerText(t, worker)}
          </span>
          {next === '' ? null : <span className="dmp-wk-id-next">{next}</span>}
        </div>

        {running ? (
          <>
            <div className="dmp-wk-id-row is-running">
              <Loader2 size={11} className="dmp-wk-spin" aria-hidden="true" />
              <span>{fill(t('wk.runningFor'), { time: elapsed ?? '—' })}</span>
            </div>
            {worker.latestAction === null ? null : (
              <WorkerActionLine t={t} action={worker.latestAction} className="is-card" />
            )}
          </>
        ) : (
          <div className="dmp-wk-id-row">
            <span className={`dmp-wk-dot is-${outcomeTone(worker.lastOutcome)}`} aria-hidden="true" />
            <span>{worker.lastOutcome === null ? t('wk.neverRun') : t(outcomeKey(worker.lastOutcome))}</span>
            {worker.lastRunAt === null ? null : (
              <span className="dmp-wk-id-next">{formatClock(worker.lastRunAt)}</span>
            )}
            {worker.lastDurationMs === null ? null : (
              <span className="dmp-wk-id-next">{formatDuration(worker.lastDurationMs)}</span>
            )}
          </div>
        )}

        <div className="dmp-wk-id-pulse" title={t('wk.recentRuns')} aria-label={t('wk.recentRuns')}>
          {pulse.length === 0 && !running ? (
            <span className="dmp-wk-pulse-empty">{t('wk.pulseEmpty')}</span>
          ) : (
            <>
              <Activity size={11} aria-hidden="true" />
              <span className="dmp-wk-id-pulse-label">{t('wk.pulseLabel')}</span>
              {pulse.map((run) => (
                <span
                  key={run.runId}
                  className={`dmp-wk-tick is-${outcomeClass(run.outcome)}`}
                  title={fill(t('wk.pulseTitle'), {
                    clock: formatClock(run.ts),
                    outcome: t(outcomeKey(run.outcome)),
                    duration: formatDuration(run.durationMs),
                  })}
                />
              ))}
              {running ? <span className="dmp-wk-tick is-running" title={t('wk.running')} /> : null}
            </>
          )}
        </div>

        {deliverableCount === 0 ? null : (
          <div className="dmp-wk-id-row dmp-wk-id-deliverables" title={t('wk.deliverables')}>
            <Package size={11} aria-hidden="true" />
            <span>{fill(t('wk.deliverableCount'), { n: deliverableCount })}</span>
          </div>
        )}

        <div className="dmp-wk-id-model" title={t('wk.kvModel')}>
          <Cpu size={10} aria-hidden="true" />
          <span>{model}</span>
        </div>
      </div>

      <footer className="dmp-wk-id-actions">
        <button
          type="button"
          className="dmp-wk-id-run"
          disabled={!running && (!worker.enabled || worker.problems.length > 0)}
          title={running ? t('wk.stopTitle') : disabledReason ?? t('wk.startTitle')}
          onClick={(event) => {
            event.stopPropagation()
            if (running) onStop()
            else onStart()
          }}
        >
          {running ? (
            <Square size={11} aria-hidden="true" />
          ) : (
            <Play size={12} aria-hidden="true" />
          )}
          <span>{running ? t('wk.stop') : t('wk.start')}</span>
        </button>
        <span className="dmp-wk-id-open" aria-hidden="true">
          {t('wk.detailShort')}
          <ChevronRight size={11} aria-hidden="true" />
        </span>
      </footer>
    </article>
  )
}
