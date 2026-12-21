/**
 * 安全的最小 Markdown 渲染器。
 *
 * 只支持骨架需要的子集：标题、段落、无序/有序列表、引用、围栏代码块，
 * 以及行内的粗体、斜体、行内代码和 http(s)/mailto 链接。
 *
 * 刻意不解析原始 HTML，也不使用 dangerouslySetInnerHTML：
 * 记忆内容后续可能来自模型或用户，构造 React 元素比拼 HTML 更安全。
 */

import { useMemo } from 'react'
import type { ReactNode } from 'react'
import { isSafeHref, parseBlocks } from '../utils/markdown.ts'

/** 行内 token：粗体、行内代码、链接、斜体。 */
const INLINE_TOKEN = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\)|\*[^*]+\*)/g

/** 把一行文本拆成普通文本与 React 元素；分节渲染也复用它。 */
export function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = []
  let cursor = 0
  let index = 0
  INLINE_TOKEN.lastIndex = 0

  for (const match of text.matchAll(INLINE_TOKEN)) {
    const token = match[0]
    const start = match.index
    if (start === undefined) continue
    if (start > cursor) nodes.push(text.slice(cursor, start))
    cursor = start + token.length
    index += 1

    if (token.startsWith('**')) {
      nodes.push(<strong key={`inline-${index}`}>{token.slice(2, -2)}</strong>)
      continue
    }
    if (token.startsWith('`')) {
      nodes.push(<code key={`inline-${index}`}>{token.slice(1, -1)}</code>)
      continue
    }
    if (token.startsWith('[')) {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token)
      const label = link?.[1] ?? token
      const href = link?.[2] ?? ''
      nodes.push(
        isSafeHref(href)
          ? <a key={`inline-${index}`} href={href} target="_blank" rel="noreferrer">{label}</a>
          : label,
      )
      continue
    }
    nodes.push(<em key={`inline-${index}`}>{token.slice(1, -1)}</em>)
  }

  if (cursor < text.length) nodes.push(text.slice(cursor))
  return nodes
}

/** 渲染一段 Markdown 文本。 */
export function Markdown({ source }: { source: string }) {
  const blocks = useMemo(() => parseBlocks(source), [source])

  return (
    <div className="dmp-markdown">
      {blocks.map((block, index) => {
        const key = `block-${index}`
        switch (block.type) {
          case 'heading': {
            const Tag = (`h${Math.min(6, Math.max(1, block.level))}`) as
              'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
            return <Tag key={key}>{renderInline(block.text)}</Tag>
          }
          case 'paragraph':
            return <p key={key}>{renderInline(block.text)}</p>
          case 'list': {
            const items = block.items.map((item, itemIndex) => (
              <li key={`${key}-${itemIndex}`}>{renderInline(item)}</li>
            ))
            return block.ordered ? <ol key={key}>{items}</ol> : <ul key={key}>{items}</ul>
          }
          case 'quote':
            return <blockquote key={key}>{renderInline(block.text)}</blockquote>
          case 'code':
            return (
              <pre key={key} className="dmp-code-block">
                <code>{block.code}</code>
              </pre>
            )
          case 'table':
            return (
              <table key={key}>
                <thead>
                  <tr>
                    {block.headers.map((header, headerIndex) => (
                      <th key={`${key}-h-${headerIndex}`}>{renderInline(header)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rowIndex) => (
                    <tr key={`${key}-r-${rowIndex}`}>
                      {row.map((cell, cellIndex) => (
                        <td key={`${key}-c-${rowIndex}-${cellIndex}`}>{renderInline(cell)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          default:
            return null
        }
      })}
    </div>
  )
}
