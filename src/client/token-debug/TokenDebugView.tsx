/**
 * 聊天视图的「分词检索」tab。
 *
 * 展示当前 session 最近若干条用户消息，以及记忆检索前 analyzeQuery
 * 切出的词、权重和丢弃原因。宿主优先从 live session 读取最近十条
 * user/message，读不到时退回 agent/pre-step 缓存。
 */

import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ChevronRight, RefreshCw, Search } from 'lucide-react'

import type { LemonMemoryClient } from '../data/lemon-memory-client.ts'
import type { LemonTokenDebugResult } from '../../shared/memory.ts'
import { findTermRanges } from './highlight.ts'

interface TokenDebugViewProps {
  sessionId: string
  memory: LemonMemoryClient
  t: (key: string) => string
}

const CHANNEL_KEYS: Record<string, string> = {
  ident: 'tokenDebug.channel.ident',
  'ident-part': 'tokenDebug.channel.identPart',
  latin: 'tokenDebug.channel.latin',
  word: 'tokenDebug.channel.word',
  gram: 'tokenDebug.channel.gram',
}

function channelLabel(channel: string | undefined, t: (key: string) => string): string {
  return t(CHANNEL_KEYS[channel ?? ''] ?? 'tokenDebug.channel.other')
}

function formatTime(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return ''
  return new Date(value).toLocaleTimeString(undefined, { hour12: false })
}

function renderQuery(query: string, terms: readonly string[]): ReactNode {
  const ranges = findTermRanges(query, terms)
  if (ranges.length === 0) return query
  const parts: ReactNode[] = []
  let cursor = 0
  for (const [index, range] of ranges.entries()) {
    if (range.start > cursor) parts.push(query.slice(cursor, range.start))
    parts.push(
      <mark className="ltd-mark" key={`${range.start}:${range.end}:${index}`}>
        {query.slice(range.start, range.end)}
      </mark>,
    )
    cursor = range.end
  }
  if (cursor < query.length) parts.push(query.slice(cursor))
  return parts
}


/** 兼容旧宿主：新客户端先于宿主重启时，旧结果只有单条 query。 */
function normalizeResult(value: LemonTokenDebugResult | null): LemonTokenDebugResult | null {
  if (value === null) return null
  if (Array.isArray(value.messages)) return value
  const legacy = value as unknown as {
    query?: string
    updatedAt?: number
    terms?: LemonTokenDebugResult['messages'][number]['terms']
    dropped?: LemonTokenDebugResult['messages'][number]['dropped']
    posMode?: boolean
    segmenter?: string
  }
  if (typeof legacy.query !== 'string' || legacy.query === '') return null
  return {
    messages: [
      {
        query: legacy.query,
        updatedAt: legacy.updatedAt ?? 0,
        terms: legacy.terms ?? [],
        dropped: legacy.dropped ?? [],
        posMode: legacy.posMode ?? false,
      },
    ],
    segmenter: legacy.segmenter ?? '',
  }
}

export function TokenDebugView({ sessionId, memory, t }: TokenDebugViewProps) {
  const [data, setData] = useState<LemonTokenDebugResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const lastSession = useRef<string | null>(null)

  useEffect(() => {
    let cancelled = false
    let timer: number | undefined

    if (lastSession.current !== sessionId) {
      lastSession.current = sessionId
      setData(null)
      setError(null)
    }
    setLoading(true)

    const load = async (showLoading: boolean): Promise<void> => {
      if (showLoading) setLoading(true)
      try {
        const result = await memory.tokenDebug(sessionId)
        if (cancelled) return
        setData(normalizeResult(result))
        setError(null)
      } catch (cause: unknown) {
        if (cancelled) return
        setError(cause instanceof Error ? cause.message : String(cause))
      } finally {
        if (!cancelled && showLoading) setLoading(false)
      }
    }

    void load(true)
    timer = window.setInterval(() => {
      void load(false)
    }, 1500)

    return () => {
      cancelled = true
      if (timer !== undefined) window.clearInterval(timer)
    }
  }, [memory, sessionId, refreshKey])

  return (
    <div className="ltd-view">
      <div className="ltd-shell">
        <header className="ltd-head">
          <div className="ltd-head-text">
            <div className="ltd-kicker">
              <Search size={12} strokeWidth={2} aria-hidden="true" />
              <span>{t('tokenDebug.kicker')}</span>
            </div>
            <h2>{t('tokenDebug.title')}</h2>
            <p>{t('tokenDebug.subtitle')}</p>
          </div>
          <button
            type="button"
            className={loading ? 'ltd-refresh is-busy' : 'ltd-refresh'}
            onClick={() => setRefreshKey((value) => value + 1)}
            disabled={loading}
            aria-label={t('tokenDebug.refresh')}
          >
            <RefreshCw size={12} strokeWidth={1.8} aria-hidden="true" />
            <span>{t('tokenDebug.refresh')}</span>
          </button>
        </header>

        {error !== null ? (
          <div className="ltd-notice is-error" role="alert">
            <strong>{t('tokenDebug.error')}</strong>
            <span>{error}</span>
          </div>
        ) : null}

        {data === null ? (
          loading ? (
            <div className="ltd-empty" role="status">
              <strong>{t('tokenDebug.loading')}</strong>
            </div>
          ) : error === null ? (
            <div className="ltd-empty" role="status">
              <strong>{t('tokenDebug.empty')}</strong>
              <span>{t('tokenDebug.emptyHint')}</span>
            </div>
          ) : null
        ) : data.messages.length === 0 ? (
          <div className="ltd-empty" role="status">
            <strong>{t('tokenDebug.empty')}</strong>
            <span>{t('tokenDebug.emptyHint')}</span>
          </div>
        ) : (
          <>
            <div className="ltd-list">
              {data.messages.map((message, index) => {
                const time = formatTime(message.updatedAt)
                return (
                  <article className="ltd-block" key={`${message.updatedAt}:${index}`}>
                    <div className="ltd-block-head">
                      <span className="ltd-block-index">
                        {t('tokenDebug.message')} {index + 1}
                      </span>
                      {time !== '' ? <span>{time}</span> : null}
                      <span className="ltd-block-mode">
                        {message.posMode ? t('tokenDebug.posMode') : t('tokenDebug.gramMode')}
                      </span>
                      <span className="ltd-block-count">
                        {t('tokenDebug.termsShort')} {message.terms.length}
                        <i>·</i>
                        {t('tokenDebug.droppedShort')} {message.dropped.length}
                      </span>
                    </div>

                    <p className="ltd-query">
                      {renderQuery(
                        message.query,
                        message.terms.map((term) => term.text),
                      )}
                    </p>

                    {message.terms.length > 0 ? (
                      <div className="ltd-final">
                        <span className="ltd-final-label">{t('tokenDebug.finalTerms')}</span>
                        <div className="ltd-chips">
                          {message.terms.map((term, termIndex) => (
                            <span
                              className="ltd-chip ltd-final-chip"
                              key={`${term.text}:${termIndex}`}
                              title={`${channelLabel(term.channel, t)} · ${t('tokenDebug.columnWeight')} ${term.weight.toFixed(2)}`}
                            >
                              <b>{term.text}</b>
                            </span>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {message.terms.length === 0 ? (
                      <p className="ltd-muted">{t('tokenDebug.noTerms')}</p>
                    ) : null}

                    {message.dropped.length > 0 ? (
                      <div className="ltd-dropped">
                        <span className="ltd-dropped-label">{t('tokenDebug.dropped')}</span>
                        <div className="ltd-chips">
                          {message.dropped.map((item, droppedIndex) => (
                            <span
                              className="ltd-chip"
                              key={`${item.text}:${droppedIndex}`}
                              title={item.reason}
                            >
                              <b>{item.text}</b>
                              <span>{item.reason}</span>
                            </span>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {message.terms.length > 0 ? (
                      <details className="ltd-section">
                        <summary className="ltd-section-summary">
                          <ChevronRight
                            size={12}
                            strokeWidth={2}
                            className="ltd-section-chevron"
                            aria-hidden="true"
                          />
                          <span>{t('tokenDebug.termDetails')}</span>
                          <span className="ltd-section-count">{message.terms.length}</span>
                        </summary>
                        <div className="ltd-table-wrap">
                          <table className="ltd-table">
                            <thead>
                              <tr>
                                <th>{t('tokenDebug.columnTerm')}</th>
                                <th>{t('tokenDebug.columnChannel')}</th>
                                <th className="is-num">{t('tokenDebug.columnWeight')}</th>
                                <th className="is-num">{t('tokenDebug.columnTf')}</th>
                              </tr>
                            </thead>
                            <tbody>
                              {message.terms.map((term, termIndex) => (
                                <tr key={`${term.text}:${termIndex}`}>
                                  <td className="ltd-term">{term.text}</td>
                                  <td className="ltd-channel">
                                    {channelLabel(term.channel, t)}
                                  </td>
                                  <td className="is-num">{term.weight.toFixed(2)}</td>
                                  <td className="is-num">{term.tf}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </details>
                    ) : null}
                  </article>
                )
              })}
            </div>

            {data.segmenter !== '' ? (
              <div className="ltd-footer">
                {t('tokenDebug.segmenter')} · {data.segmenter}
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  )
}
