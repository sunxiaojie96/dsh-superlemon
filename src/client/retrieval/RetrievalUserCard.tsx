/** 用户消息上方的检索卡：展示这次消息实际用的检索词、命中与 Token 消耗，历史消息也保留。 */

import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { readRetrievalMeta, type LemonRetrievalTokens } from '../../shared/retrieval.ts'
import {
  isRetrievalCardVisible,
  subscribeRetrievalCardVisible,
} from './visibility.ts'

function fmtDuration(ms: number | undefined): string {
  if (ms === undefined) return ''
  return `${(ms / 1000).toFixed(1)}s`
}

function tokenTotal(tokens: LemonRetrievalTokens | undefined): number | undefined {
  if (tokens === undefined) return undefined
  return tokens.totalTokens ?? tokens.inputTokens + tokens.outputTokens
}

function tokenBreakdown(tokens: LemonRetrievalTokens | undefined): string {
  if (tokens === undefined) return ''
  const parts = [`输入 ${tokens.inputTokens}`, `输出 ${tokens.outputTokens}`]
  if (tokens.totalTokens !== undefined) parts.push(`合计 ${tokens.totalTokens}`)
  if (tokens.cacheReadTokens !== undefined && tokens.cacheReadTokens > 0) {
    parts.push(`缓存读 ${tokens.cacheReadTokens}`)
  }
  if (tokens.cacheWriteTokens !== undefined && tokens.cacheWriteTokens > 0) {
    parts.push(`缓存写 ${tokens.cacheWriteTokens}`)
  }
  if (tokens.reasoningTokens !== undefined && tokens.reasoningTokens > 0) {
    parts.push(`思考 ${tokens.reasoningTokens}`)
  }
  return `Token：${parts.join(' · ')}`
}

function ChevronIcon({ expanded }: { expanded: boolean }): ReactNode {
  return (
    <svg
      aria-hidden="true"
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      style={{
        display: 'block',
        flex: 'none',
        transform: expanded ? 'rotate(90deg)' : 'none',
        transition: 'transform 120ms ease',
      }}
    >
      <path
        d="M4.5 2.5 8 6l-3.5 3.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function RetrievalUserCard({ source }: { source?: unknown }): ReactNode {
  const [expanded, setExpanded] = useState(false)
  const visible = useSyncExternalStore(
    subscribeRetrievalCardVisible,
    isRetrievalCardVisible,
    isRetrievalCardVisible,
  )
  const retrieval = readRetrievalMeta(source)
  if (!visible || retrieval === null || retrieval.keywords.length === 0) return null

  const { keywords, hits, tokens } = retrieval
  const totalTokens = tokenTotal(tokens)
  const tokenSummary = totalTokens === undefined ? '' : `Token ${totalTokens}`
  const detail = tokenBreakdown(tokens)
  const summary = retrieval.mode === 'model'
    ? `模型抽词 · ${keywords.length} 个词 · 命中 ${hits.length} 条 · ${fmtDuration(retrieval.durationMs)}${tokenSummary === '' ? '' : ` · ${tokenSummary}`}`
    : `本地拆词 · ${keywords.length} 个词 · 命中 ${hits.length} 条 · ${fmtDuration(retrieval.durationMs)}${tokenSummary === '' ? '' : ` · ${tokenSummary}`}`

  const keywordsNode = (withLabel: boolean): ReactNode => (
    <span
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 4,
        // 折叠时在横向按钮里按宽度分配；展开时父级是纵向 flex，不能给 flex-basis，否则会变成高度。
        flex: withLabel ? 'none' : '1 1 160px',
        width: withLabel ? '100%' : undefined,
        minWidth: 0,
        maxWidth: '100%',
      }}
    >
      {withLabel && <span style={{ flex: 'none' }}>检索词：</span>}
      {keywords.map((keyword, index) => (
        <code
          key={`${keyword}:${index}`}
          style={{
            display: 'inline-block',
            maxWidth: '100%',
            boxSizing: 'border-box',
            padding: '0 4px',
            borderRadius: 4,
            background: 'var(--dsw-alias-bg-layer-3, rgba(127,127,127,0.12))',
            whiteSpace: 'normal',
            overflowWrap: 'anywhere',
            wordBreak: 'break-word',
          }}
        >
          {keyword}
        </code>
      ))}
    </span>
  )

  return (
    <div data-lemon-retrieval-card="" style={{ maxWidth: '100%', minWidth: 0 }}>
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
          maxWidth: '100%',
          minWidth: 0,
          boxSizing: 'border-box',
          margin: '0 0 8px',
          padding: expanded ? '7px 10px' : '4px 8px',
          borderRadius: 10,
          background: 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,0.06))',
          color: 'var(--dsw-alias-text-2, inherit)',
          fontSize: 11,
          lineHeight: 1.5,
        }}
      >
        {expanded ? (
          <>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, minWidth: 0 }}>
              <span
                aria-hidden="true"
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: 'var(--dsw-alias-state-success-primary, #22c55e)',
                  flex: 'none',
                }}
              />
              <span style={{ fontWeight: 500, flex: 'none' }}>对话检索</span>
              <span
                style={{
                  flex: '1 1 auto',
                  minWidth: 0,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  fontSize: 10,
                  opacity: 0.75,
                }}
              >
                {summary}
              </span>
              <button
                type="button"
                aria-expanded={true}
                aria-label="收起检索详情"
                title="收起"
                onClick={() => setExpanded(false)}
                style={{
                  marginLeft: 'auto',
                  display: 'inline-flex',
                  alignItems: 'center',
                  flex: 'none',
                  padding: 0,
                  border: 0,
                  background: 'transparent',
                  color: 'inherit',
                  cursor: 'pointer',
                  opacity: 0.75,
                }}
              >
                <ChevronIcon expanded={true} />
              </button>
            </div>
            {detail !== '' && (
              <div style={{ fontSize: 10, opacity: 0.75, overflowWrap: 'anywhere' }}>{detail}</div>
            )}
            {keywordsNode(true)}
            {hits.length > 0 ? hits.map((hit, index) => (
              <div key={`${hit.id ?? hit.module}:${hit.title}:${index}`} style={{ overflowWrap: 'anywhere' }}>
                {hit.id === undefined ? hit.title : `[${hit.id}] ${hit.title}`}
              </div>
            )) : <div style={{ opacity: 0.65 }}>未命中条目</div>}
          </>
        ) : (
          <button
            type="button"
            aria-expanded={false}
            aria-label="展开检索详情"
            title="展开"
            onClick={() => setExpanded(true)}
            style={{
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 4,
              width: '100%',
              minWidth: 0,
              maxWidth: '100%',
              padding: 0,
              border: 0,
              background: 'transparent',
              color: 'inherit',
              font: 'inherit',
              cursor: 'pointer',
              textAlign: 'left',
              whiteSpace: 'normal',
            }}
          >
            {keywordsNode(false)}
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                flex: '0 0 auto',
                flexWrap: 'wrap',
                gap: 6,
                marginLeft: 'auto',
                maxWidth: '100%',
              }}
            >
              <span style={{ flex: 'none' }}>命中 {hits.length} 条</span>
              {tokenSummary !== '' && <span style={{ flex: 'none' }}>{tokenSummary}</span>}
              <span style={{ display: 'inline-flex', flex: 'none', opacity: 0.75 }}>
                <ChevronIcon expanded={false} />
              </span>
            </span>
          </button>
        )}
      </div>
    </div>
  )
}
