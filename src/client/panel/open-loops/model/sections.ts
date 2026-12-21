/**
 * 正文分节：规则把每组的小节名和顺序都固定了，UI 直接按 `## 节名` 切。
 *
 * 节名对不上时不做猜测，原样作为普通节渲染；日志节由 groups.ts 的 logSection 决定。
 * 列表第二行的预览句由宿主算好（summary.preview），这里不再重复实现。
 */

import type { LoopSectionData } from './types.ts'

/** 把正文切成 `## 节名` + 内容；`# 标题` 之前的内容忽略。 */
export function parseSections(body: string): LoopSectionData[] {
  const lines = body.replace(/\r\n/g, '\n').split('\n')
  const sections: LoopSectionData[] = []
  let current: LoopSectionData | null = null

  for (const line of lines) {
    const heading = /^##\s+(.+?)\s*$/.exec(line)
    if (heading) {
      if (current) sections.push(current)
      current = { name: heading[1] ?? '', text: '' }
      continue
    }
    if (current) {
      current.text = current.text === '' ? line : `${current.text}\n${line}`
    }
  }
  if (current) sections.push(current)

  return sections
    .map((section) => ({ ...section, text: section.text.trim() }))
    .filter((section) => section.name !== '')
}

/** 去掉行内 Markdown 标记，用于列表预览。 */
export function stripInline(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^[*_]+|[*_]+$/g, '')
    .trim()
}

export interface LogEntry {
  date: string
  text: string
}

/** 把日志节解析成「日期 + 一句」的时间线；没写日期的行原样保留。 */
export function logEntries(text: string): LogEntry[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^[-*]\s+/.test(line))
    .map((line) => line.replace(/^[-*]\s+/, ''))
    .map((line) => {
      const match = /^(\d{4}-\d{2}-\d{2}|\d{2}-\d{2})[：:，,\s]*(.*)$/.exec(line)
      if (match) return { date: match[1] ?? '', text: stripInline(match[2] ?? '') }
      return { date: '', text: stripInline(line) }
    })
}
