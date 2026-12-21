/**
 * 右栏：按组的骨架渲染详情。
 *
 * 规则把每组的小节名和顺序固定了，所以这里不整段丢 Markdown：
 *   - 列表预览那一节加左侧竖线，和列表形成呼应；
 *   - 变动记录默认折叠成时间线，正文是快照不是日志。
 *
 * 头部只留标题和一行 chips：组、优先级、日期、上报者、标签都在同一行，
 * 说明性文字（为什么是这个期限）收进 chip 的悬停提示，不占正文位置。
 */

import { useMemo, useState } from 'react'
import { Check, Copy, Pencil } from 'lucide-react'
import { DeleteAction } from '../../components/DeleteAction.tsx'
import { notify } from '../../../ui/notify.ts'
import { Markdown } from '../../components/Markdown.tsx'
import { GROUP_META } from '../model/groups.ts'
import { dueBadge, priorityLabel, priorityTone, reviewBadge, staleLabel } from '../model/format.ts'
import { fill, shortDate } from '../../utils/format.ts'
import type { DateTone } from '../model/format.ts'
import { scoreParts } from '../model/scoring.ts'
import { logEntries, parseSections } from '../model/sections.ts'
import type { LoadedLoop, LoopFacts, LoopSectionData } from '../model/types.ts'

/** 只有逾期和临期需要上色；muted 用默认色。 */
function toneClass(base: string, tone: DateTone | undefined): string {
  return tone === 'danger' || tone === 'warning' ? `${base} is-${tone}` : base
}

interface LoopDetailProps {
  item: LoadedLoop | null
  score: number
  threshold: number
  today: string
  t: (key: string) => string
  /** 还没接写回时不传，删除入口就不显示。 */
  onDelete?: (id: string) => void
  onEdit?: () => void
}

type DetailBlock =
  | { kind: 'section'; section: LoopSectionData }
  | { kind: 'lead'; section: LoopSectionData }
  | { kind: 'log'; section: LoopSectionData }

function buildBlocks(item: LoopFacts, sections: readonly LoopSectionData[]): DetailBlock[] {
  const meta = GROUP_META[item.group]
  const blocks: DetailBlock[] = []

  for (const section of sections) {
    if (section.name === meta.logSection) {
      blocks.push({ kind: 'log', section })
      continue
    }
    blocks.push({ kind: section.name === meta.leadSection ? 'lead' : 'section', section })
  }

  return blocks
}

function SectionHeading({ name }: { name: string }) {
  return <h3 className="dmp-ol-sec-title">{name}</h3>
}

function PlainSection({ section, lead }: { section: LoopSectionData; lead: boolean }) {
  return (
    <section className={lead ? 'dmp-ol-sec is-lead' : 'dmp-ol-sec'}>
      <SectionHeading name={section.name} />
      <Markdown source={section.text} />
    </section>
  )
}

function LogSection({ section, t }: { section: LoopSectionData; t: (key: string) => string }) {
  const entries = logEntries(section.text)
  if (entries.length === 0) return <PlainSection section={section} lead={false} />

  // 折叠壳和正文渲染都与其它模块的修改记录一致：dmp-mem-log + Markdown 列表。
  return (
    <details className="dmp-mem-log">
      <summary>
        <span>{section.name}</span>
        <span className="dmp-mem-log-count">{fill(t('openLoops.detail.logCount'), entries.length)}</span>
      </summary>
      <div className="dmp-mem-log-body">
        <Markdown source={section.text} />
      </div>
    </details>
  )
}

function DetailBody({
  item,
  score,
  threshold,
  today,
  t,
  onDelete,
  onEdit,
}: {
  item: LoadedLoop
  score: number
  threshold: number
  today: string
  t: (key: string) => string
  onDelete: ((id: string) => void) | undefined
  onEdit: (() => void) | undefined
}) {
  const [copied, setCopied] = useState(false)
  const sections = useMemo(() => parseSections(item.body), [item.body])
  const blocks = useMemo(() => buildBlocks(item, sections), [item, sections])
  const parts = useMemo(() => scoreParts(item, today), [item, today])

  const copyPath = (): void => {
    const clipboard = navigator.clipboard
    if (!clipboard) return
    void clipboard
      .writeText(item.path)
      .then(() => {
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1500)
        notify(t('openLoops.detail.copied'))
      })
      .catch(() => notify(t('notice.copyFailed'), { tone: 'warning' }))
  }

  const due = dueBadge(item, today, t)
  const review = reviewBadge(item, today, t)
  const stale = staleLabel(item, today, t)
  const group = GROUP_META[item.group]

  return (
    <div className="dmp-ol-detail">
      <header className="dmp-ol-detail-head">
        <div className="dmp-ol-detail-title-wrap">
          <h2 className="dmp-ol-detail-title">{item.title}</h2>
        </div>
        <div className="dmp-mem-actions">
          {onEdit ? (
            <button type="button" className="dmp-mem-action" onClick={onEdit}>
              <Pencil size={13} strokeWidth={1.8} aria-hidden="true" />
              <span>{t('action.edit')}</span>
            </button>
          ) : null}
          <button type="button" className="dmp-mem-action" onClick={copyPath}>
            {copied ? <Check size={13} strokeWidth={2} aria-hidden="true" /> : <Copy size={13} strokeWidth={1.8} aria-hidden="true" />}
            <span>{copied ? t('openLoops.detail.copied') : t('openLoops.detail.copyPath')}</span>
          </button>
          {onDelete ? (
            <DeleteAction
              label={t('action.delete')}
              message={fill(t('delete.openLoop'), item.title)}
              onConfirm={() => onDelete(item.id)}
              t={t}
            />
          ) : null}
        </div>
      </header>

      <div className="dmp-mem-chips">
        <span className="dmp-mem-chip" title={t(group.descKey)}>
          <span className="dmp-ol-badge" data-group={item.group}>
            {item.group}
          </span>
          {t(group.labelKey)}
        </span>

        {item.priority ? (
          <span className={toneClass('dmp-mem-chip is-metric', priorityTone(item.priority))}>
            <span className="dmp-mem-chip-label">{t('openLoops.detail.priority')}</span>
            <strong>{priorityLabel(item, t)}</strong>
          </span>
        ) : null}

        {item.group !== 'N' && item.due !== undefined ? (
          <span
            className={toneClass('dmp-mem-chip is-metric', due?.tone)}
            title={item.dueReason ?? due?.hint ?? undefined}
          >
            <span className="dmp-mem-chip-label">{t('openLoops.detail.due')}</span>
            <strong>
              {shortDate(item.due)}
              {due?.label ? ` · ${due.label}` : ''}
            </strong>
          </span>
        ) : null}

        {item.nextReview !== undefined ? (
          <span className="dmp-mem-chip is-metric" title={review?.hint ?? undefined}>
            <span className="dmp-mem-chip-label">{t('openLoops.detail.review')}</span>
            <strong>
              {shortDate(item.nextReview)}
              {review?.label ? ` · ${review.label}` : ''}
            </strong>
          </span>
        ) : null}

        <span className="dmp-mem-chip is-metric">
          <span className="dmp-mem-chip-label">{t('openLoops.detail.updated')}</span>
          <strong>
            {shortDate(item.updateTime)}
            {stale ? ` · ${stale}` : ''}
          </strong>
        </span>

        {item.reporter ? (
          <span className="dmp-mem-chip is-metric">
            <span className="dmp-mem-chip-label">{t('openLoops.detail.reporter')}</span>
            <strong>{item.reporter}</strong>
          </span>
        ) : null}

        {item.tags.length > 0 ? <span className="dmp-mem-chip-divider" aria-hidden="true" /> : null}
        {item.tags.map((tag) => (
          <span className="dmp-mem-chip is-tag" key={tag}>
            {tag}
          </span>
        ))}
      </div>

      {blocks.map((block, index) => {
        switch (block.kind) {
          case 'lead':
            return <PlainSection key={`block-${index}`} section={block.section} lead />
          case 'log':
            return <LogSection key={`block-${index}`} section={block.section} t={t} />
          default:
            return <PlainSection key={`block-${index}`} section={block.section} lead={false} />
        }
      })}

      {parts.length > 0 ? (
        <div className="dmp-ol-score">
          <span className="dmp-ol-score-label">{t('openLoops.detail.scoreLabel')}</span>
          <span
            className={
              score >= threshold ? 'dmp-mem-chip is-status is-info' : 'dmp-mem-chip is-status is-muted'
            }
          >
            <strong>{score}</strong>
            {t('openLoops.detail.score')}
          </span>
          {parts.map((part) => (
            <span className="dmp-mem-chip is-metric" key={part.key}>
              <span className="dmp-mem-chip-label">
                {part.key === 'base' ? t('openLoops.score.base') : t(`openLoops.score.${part.key}`)}
              </span>
              <strong>+{part.value}</strong>
            </span>
          ))}
          <span className="dmp-ol-score-note">
            {fill(t('openLoops.list.threshold'), threshold)} ·{' '}
            {score >= threshold
              ? t('openLoops.detail.reached')
              : fill(t('openLoops.detail.notReached'), threshold - score)}
          </span>
        </div>
      ) : null}
    </div>
  )
}

export function LoopDetail({ item, score, threshold, today, t, onDelete, onEdit }: LoopDetailProps) {
  if (!item) {
    return (
      <div className="dmp-ol-detail">
        <div className="dmp-empty">{t('openLoops.detail.empty')}</div>
      </div>
    )
  }
  return (
    <DetailBody
      key={item.id}
      item={item}
      score={score}
      threshold={threshold}
      today={today}
      t={t}
      onDelete={onDelete}
      onEdit={onEdit}
    />
  )
}
