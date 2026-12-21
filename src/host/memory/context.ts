/**
 * 组装每轮注入的「记忆简报」。
 *
 * 规则和约束常驻；当前关注只取真正紧急的；首轮是完整简报，
 * 置顶知识/经验排在最前，其余知识/经验也全量带出摘要（受字符预算限制）。
 * 今天/昨天给条目时间和标题。完整正文始终留给工具。
 */

import { relevanceScore } from '../../shared/query.ts'
import { DEFAULT_THRESHOLD, dayDiff, scoreLoop } from '../../shared/open-loops-scoring.ts'
import { ExperienceStore } from './experience.ts'
import type { ExperienceSummary } from './experience.ts'
import { KnowledgeStore } from './knowledge.ts'
import type { KnowledgeSummary } from './knowledge.ts'
import { OpenLoopsStore } from './open-loops.ts'
import type { OpenLoopSummary } from './open-loops.ts'
import { RecordsStore } from './records.ts'
import { UserStore } from './user.ts'
import { localDate } from './validation.ts'

export interface MemoryContextSection {
  name: string
  text: string
}

export interface MemoryContextResult {
  sections: MemoryContextSection[]
  text: string
}

export interface BuildMemoryContextOptions {
  root: string
  query: string
  now?: Date
  budget?: number
}

const DEFAULT_BUDGET = 3000
const LINE_MAX = 240
const RELEVANT_USER_LIMIT = 3
const LOOP_LIMIT = 5

const HEADER = '以下是从项目记忆库自动带出的概括信息，可能过时；需要细节时请按 id 调用 lemon_memory_get。'

function oneLine(value: string): string {
  const text = value.replace(/\s+/g, ' ').trim()
  return text.length > LINE_MAX ? `${text.slice(0, LINE_MAX)}…` : text
}

function addDays(date: string, delta: number): string {
  const value = new Date(`${date}T00:00:00Z`)
  value.setUTCDate(value.getUTCDate() + delta)
  return value.toISOString().slice(0, 10)
}

function section(name: string, heading: string, lines: readonly string[]): MemoryContextSection | null {
  if (lines.length === 0) return null
  return { name, text: `${heading}\n${lines.join('\n')}` }
}

function urgencyRank(item: OpenLoopSummary, today: string): number | null {
  if (item.group === 'N' || item.group === 'S') return null
  if (scoreLoop(item, today) < DEFAULT_THRESHOLD) return null
  const due = item.due === undefined ? null : dayDiff(item.due, today)
  const review = item.nextReview === undefined ? null : dayDiff(item.nextReview, today)

  if (due !== null && due < 0) return 0
  if (due === 0) return 1
  if (review !== null && review < 0) return 2
  if (review === 0) return 3
  if (item.group === 'W') return 4
  if (due !== null && due <= 3) return 5
  return 6
}

export async function buildMemoryContext(
  options: BuildMemoryContextOptions,
): Promise<MemoryContextResult> {
  const now = options.now ?? new Date()
  const today = localDate(now)
  const query = options.query.trim()
  const budget = Math.max(200, options.budget ?? DEFAULT_BUDGET)

  const userStore = new UserStore(options.root)
  const users = (await userStore.list()).items
  const ruleItems = users.filter(
    (item) => item.status === 'confirmed' && item.kind === 'rule',
  )
  const constraintItems = users.filter(
    (item) => item.status === 'confirmed' && item.dimension === 'constraints',
  )
  const otherConfirmed = users.filter(
    (item) =>
      item.status === 'confirmed' &&
      item.kind !== 'rule' &&
      item.dimension !== 'constraints',
  )

  const ruleLines: string[] = []
  for (const item of ruleItems) {
    try {
      const view = await userStore.get(item.id)
      const rule = view.sections['规则'] ?? item.preview
      const exception = view.sections['例外']
      ruleLines.push(
        `- [${item.id}] ${oneLine(rule)}${exception === undefined ? '' : `（例外：${oneLine(exception)}）`}`,
      )
    } catch {
      ruleLines.push(`- [${item.id}] ${oneLine(item.preview)}`)
    }
  }

  const constraintLines = constraintItems.map(
    (item) => `- [${item.id}] ${oneLine(item.preview)}`,
  )

  const relevantUsers = otherConfirmed
    .map((item) => ({
      item,
      score: relevanceScore(query, `${item.title}\n${item.preview}`, item.tags),
    }))
    .filter((entry) => entry.score > 0)
    .sort(
      (left, right) =>
        right.score - left.score ||
        right.item.updateTime.localeCompare(left.item.updateTime) ||
        left.item.id.localeCompare(right.item.id),
    )
    .slice(0, RELEVANT_USER_LIMIT)
    .map(({ item }) => `- [${item.id}] ${oneLine(item.preview)}`)

  const loops = (await new OpenLoopsStore(options.root).list()).items
  const urgentLoops = loops
    .flatMap((item) => {
      const rank = urgencyRank(item, today)
      if (rank === null) return []
      return [{ item, rank, score: scoreLoop(item, today) }]
    })
    .sort(
      (left, right) =>
        left.rank - right.rank ||
        right.score - left.score ||
        (left.item.due ?? '').localeCompare(right.item.due ?? '') ||
        (left.item.nextReview ?? '').localeCompare(right.item.nextReview ?? ''),
    )
    .slice(0, LOOP_LIMIT)

  const loopLines: string[] = []
  for (const { item, score } of urgentLoops) {
    const facts = [
      `score ${score}`,
      ...(item.due === undefined ? [] : [`due ${item.due}`]),
      ...(item.nextReview === undefined ? [] : [`next ${item.nextReview}`]),
    ].join('；')
    loopLines.push(`- [${item.id}][${item.group}] ${oneLine(item.title)}（${facts}）`)
    if (item.preview) loopLines.push(`  ${oneLine(item.preview)}`)
  }

  const knowledge = await new KnowledgeStore(options.root).list({
    status: 'items',
    sort: 'id',
  })
  const pinnedKnowledge = knowledge
    .filter((item) => item.pinned)
    .sort(
      (left, right) =>
        right.updateTime.localeCompare(left.updateTime) ||
        left.id.localeCompare(right.id),
    )
  const pinnedKnowledgeIds = new Set(pinnedKnowledge.map((item) => item.id))
  // 首轮是完整简报：不做相关性筛选，带出全部知识摘要；置顶项单独排在最前。
  const briefKnowledge = knowledge
    .filter((item) => !pinnedKnowledgeIds.has(item.id))
    .sort(
      (left, right) =>
        right.updateTime.localeCompare(left.updateTime) ||
        left.id.localeCompare(right.id),
    )
  const knowledgeLine = (item: KnowledgeSummary): string => {
    const attention = item.negativeUses >= 3 ? '；待处理（负向≥3）' : ''
    return `- [${item.id}] ${oneLine(item.title)} — ${oneLine(item.preview)}${attention}`
  }

  const experience = await new ExperienceStore(options.root).list({
    status: 'active',
    sort: 'update_time',
  })
  const pinnedExperience = experience
    .filter((item) => item.pinned)
    .sort(
      (left, right) =>
        right.updateTime.localeCompare(left.updateTime) ||
        left.id.localeCompare(right.id),
    )
  const pinnedExperienceIds = new Set(pinnedExperience.map((item) => item.id))
  const briefExperience = experience
    .filter((item) => !pinnedExperienceIds.has(item.id))
    .sort(
      (left, right) =>
        right.updateTime.localeCompare(left.updateTime) ||
        left.id.localeCompare(right.id),
    )
  const experienceLine = (item: ExperienceSummary): string =>
    `- [${item.id}] ${oneLine(item.title)} — ${oneLine(item.preview)}`

  const flexible = [
    {
      name: 'dsh-superlemon:knowledge',
      heading: '## 相关知识',
      pinnedLines: pinnedKnowledge.map(knowledgeLine),
      briefLines: briefKnowledge.map(knowledgeLine),
    },
    {
      name: 'dsh-superlemon:experience',
      heading: '## 相关经验',
      pinnedLines: pinnedExperience.map(experienceLine),
      briefLines: briefExperience.map(experienceLine),
    },
  ]

  const recordsStore = new RecordsStore(options.root)
  const records = await recordsStore.list()
  const byDate = new Set(records.map((item) => item.date))
  const recordBlocks: string[] = []
  for (const [label, date] of [
    ['今天', today],
    ['昨天', addDays(today, -1)],
  ] as const) {
    if (!byDate.has(date)) continue
    try {
      const record = await recordsStore.get(date)
      if (record.entries.length === 0) continue
      const lines = [`${label}：`]
      for (const entry of record.entries) {
        lines.push(`${entry.time} ${oneLine(entry.title)}`)
      }
      recordBlocks.push(lines.join('\n'))
    } catch {
      continue
    }
  }

  const coreSections = [
    section('dsh-superlemon:rules', '## 用户规则（必须遵守）', ruleLines),
    section('dsh-superlemon:constraints', '## 用户约束', constraintLines),
    section('dsh-superlemon:user', '## 相关用户认知', relevantUsers),
    section('dsh-superlemon:loops', '## 紧急事项', loopLines),
  ].filter((item): item is MemoryContextSection => item !== null)

  const sections: MemoryContextSection[] = []
  let used = HEADER.length
  // 固定层永远保留；即使超出预算也不截断规则、约束、用户认知和紧急事项。
  for (const item of coreSections) {
    sections.push(item)
    used += item.text.length + 2
  }

  // 置顶层永久注入：不限条数，也不占预算；置顶再多也不挤掉普通内容。
  for (const item of flexible) {
    if (item.pinnedLines.length === 0) continue
    const text = `${item.heading}\n${item.pinnedLines.join('\n')}`
    sections.push({ name: item.name, text })
  }

  // 记录优先：先今天，再昨天；记录放不下时，剩余预算仍给知识/经验。
  let recordsText = ''
  const recordsHeading = '## 最近记录'
  for (const block of recordBlocks) {
    const candidate =
      recordsText === ''
        ? `${recordsHeading}\n${block}`
        : `${recordsText}\n${block}`
    if (used + candidate.length + 2 > budget) break
    recordsText = candidate
  }
  if (recordsText !== '') {
    sections.push({ name: 'dsh-superlemon:records', text: recordsText })
    used += recordsText.length + 2
  }

  for (const item of flexible) {
    if (item.briefLines.length === 0) continue
    const existing = sections.find((entry) => entry.name === item.name)
    let text = existing?.text ?? ''
    let added = 0
    for (const line of item.briefLines) {
      const addition = text === '' ? `${item.heading}\n${line}` : `\n${line}`
      const next =
        existing === undefined
          ? used + text.length + addition.length + 2
          : used + added + addition.length
      if (next > budget) break
      text += addition
      added += addition.length
    }
    if (added === 0) continue
    if (existing === undefined) {
      sections.push({ name: item.name, text })
      used += text.length + 2
    } else {
      existing.text = text
      used += added
    }
  }

  if (sections.length === 0) return { sections: [], text: '' }

  const order = new Map(
    ['dsh-superlemon:rules', 'dsh-superlemon:constraints', 'dsh-superlemon:user', 'dsh-superlemon:loops', 'dsh-superlemon:knowledge', 'dsh-superlemon:experience', 'dsh-superlemon:records'].map(
      (name, index) => [name, index],
    ),
  )
  sections.sort((left, right) => (order.get(left.name) ?? 99) - (order.get(right.name) ?? 99))

  return {
    sections,
    text: `${HEADER}\n\n${sections.map((item) => item.text).join('\n\n')}`,
  }
}

