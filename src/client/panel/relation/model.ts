/**
 * 关系运行图的数据层：把泳道（Worker / Job）之间"谁等谁"的关系抽成一张有向图，
 * 一边做分层布局，一边把死链、死环、节点自身的问题标出来。
 *
 * 这里只做纯计算，不碰 DOM；视图拿到的已经是排好层的节点和画边需要的坐标。
 */

import type { ScheduleKind, ScheduleLane } from '../schedule/model.ts'
import { triggerLabel, upstreamTriggerText, type UpstreamKind } from '../trigger/labels.ts'
import type { SectionProps } from '../types.ts'

export type RiskLevel = 'error' | 'warning'

export type RelationIssueCode = 'missing' | 'disabled' | 'self' | 'cycle' | 'lane'

export interface RelationIssue {
  level: RiskLevel
  code: RelationIssueCode
  /** 出问题的一方（下游节点）。 */
  key: string
  /** 关系类问题指向的上游节点；断链时为空。 */
  upstreamKey: string | null
  /** 断链时上游的名字与声明类型，用于文案。 */
  upstreamName: string | null
  upstreamKind: ScheduleKind | null
  /** 节点自身的问题文案（problems 原文）。 */
  detail: string | null
}

export type EdgeKind = 'worker-done' | 'job-done' | 'self-wake'

export interface RelationEdge {
  from: string
  to: string
  kind: EdgeKind
  /** 触发条件：success / failure / any / 组合；未知时为 null。 */
  on: string | null
  /** 上游找不到：断链。 */
  missing: boolean
  /** 上游存在但已停用：死链。 */
  disabled: boolean
  /** 成环时被拓扑排序剔除的回边。 */
  back: boolean
}

export interface RelationNode {
  key: string
  lane: ScheduleLane
  issues: readonly RelationIssue[]
  /** 节点自身（含它所依赖的上游）里最重的问题级别；null 表示正常。 */
  level: RiskLevel | null
}

export interface RelationGraph {
  nodes: readonly RelationNode[]
  edges: readonly RelationEdge[]
  issues: readonly RelationIssue[]
  /** 节点 key → 下游 / 上游 key，视图里做邻接高亮。 */
  out: ReadonlyMap<string, readonly string[]>
  into: ReadonlyMap<string, readonly string[]>
  /** 没有任何连线的节点。 */
  orphans: readonly RelationNode[]
  /** 有问题（error/warning）的节点数。 */
  problemCount: number
  /** 断链 + 死链 + 死环的总数。 */
  relationCount: number
}

function edgeKindOf(lane: ScheduleLane): EdgeKind | null {
  if (lane.workerDoneAfter !== null) return 'worker-done'
  if (lane.jobDoneAfter !== null) return 'job-done'
  if (lane.wake?.mode === 'worker' && lane.wake.after !== null) return 'self-wake'
  return null
}

function onOf(lane: ScheduleLane, kind: EdgeKind): string | null {
  if (kind === 'self-wake') return lane.wake?.on ?? 'success'
  return lane.upstreamOn
}

/**
 * 解析上游：先按"同名 + 同工作区 + 同 kind"找，找不到再退回"同名 + 同工作区"。
 * 退回这一层是因为作业等作业却写成 worker-done 这类笔误很常见，不该被当成断链。
 */
function resolveUpstream(
  lane: ScheduleLane,
  byKey: ReadonlyMap<string, ScheduleLane>,
  byName: ReadonlyMap<string, ScheduleLane>,
): ScheduleLane | null {
  const upstream = lane.upstream
  if (upstream === null) return null
  const name = `${lane.workspace}\u0000${upstream.name}`
  return byKey.get(`${upstream.kind}:${name}`) ?? byName.get(name) ?? null
}

/** 找出所有环，并把参与环的节点与回边标出来。 */
function detectCycles(
  nodes: readonly RelationNode[],
  edges: readonly RelationEdge[],
): { cycleNodes: Set<string>; backEdges: Set<RelationEdge> } {
  const out = new Map<string, RelationEdge[]>()
  for (const edge of edges) {
    if (edge.missing) continue
    const list = out.get(edge.from) ?? []
    list.push(edge)
    out.set(edge.from, list)
  }
  // 0 未访问 1 递归栈里 2 已完成
  const state = new Map<string, 0 | 1 | 2>()
  const stack: string[] = []
  const cycleNodes = new Set<string>()
  const backEdges = new Set<RelationEdge>()

  const visit = (key: string): void => {
    state.set(key, 1)
    stack.push(key)
    for (const edge of out.get(key) ?? []) {
      const mark = state.get(edge.to) ?? 0
      if (mark === 1) {
        backEdges.add(edge)
        const start = stack.lastIndexOf(edge.to)
        for (const member of stack.slice(start)) cycleNodes.add(member)
        continue
      }
      if (mark === 0 && !state.has(edge.to)) visit(edge.to)
    }
    stack.pop()
    state.set(key, 2)
  }

  for (const node of nodes) {
    if (!state.has(node.key)) visit(node.key)
  }
  return { cycleNodes, backEdges }
}

export function buildGraph(lanes: readonly ScheduleLane[]): RelationGraph {
  const byKey = new Map<string, ScheduleLane>()
  const byName = new Map<string, ScheduleLane>()
  for (const lane of lanes) {
    byKey.set(`${lane.kind}:${lane.workspace}\u0000${lane.name}`, lane)
    byName.set(`${lane.workspace}\u0000${lane.name}`, lane)
  }

  const edges: RelationEdge[] = []
  for (const lane of lanes) {
    const kind = edgeKindOf(lane)
    const upstream = lane.upstream
    if (kind === null || upstream === null) continue
    const target = resolveUpstream(lane, byKey, byName)
    edges.push({
      // 方向固定成"上游 -> 下游"：左边是触发方，右边是等待方。
      from: target?.key ?? `missing:${lane.workspace}\u0000${upstream.kind}:${upstream.name}`,
      to: lane.key,
      kind,
      on: onOf(lane, kind),
      missing: target === null,
      disabled: target !== null && !target.enabled,
      back: false,
    })
  }

  const nodes: RelationNode[] = lanes.map((lane) => ({ key: lane.key, lane, issues: [], level: null }))
  const nodeByKey = new Map(nodes.map((node) => [node.key, node]))

  const push = (issue: RelationIssue): void => {
    const node = nodeByKey.get(issue.key)
    if (node === undefined) return
    ;(node.issues as RelationIssue[]).push(issue)
  }

  const downstreamName = (edge: RelationEdge): string => {
    const lane = nodeByKey.get(edge.to)?.lane
    return lane === undefined ? edge.to : `${lane.kind === 'job' ? 'Job' : 'Worker'}「${lane.name}」`
  }
  const upstreamLabel = (kind: EdgeKind, name: string): string =>
    `${kind === 'job-done' ? 'Job' : 'Worker'}「${name}」`

  for (const edge of edges) {
    // 下游（等待方）才是"谁出了问题"的归属节点。
    const lane = nodeByKey.get(edge.to)?.lane
    if (lane === undefined) continue
    if (edge.missing) {
      const upstream = lane.upstream
      push({
        level: 'error',
        code: 'missing',
        key: edge.to,
        upstreamKey: null,
        upstreamName: upstream?.name ?? null,
        upstreamKind: upstream?.kind ?? null,
        detail: null,
      })
      continue
    }
    if (edge.to === edge.from) {
      push({
        level: 'error',
        code: 'self',
        key: edge.to,
        upstreamKey: null,
        upstreamName: null,
        upstreamKind: null,
        detail: null,
      })
      continue
    }
    if (edge.disabled) {
      push({
        level: 'warning',
        code: 'disabled',
        key: edge.to,
        upstreamKey: edge.from,
        upstreamName: nodeByKey.get(edge.from)?.lane.name ?? null,
        upstreamKind: nodeByKey.get(edge.from)?.lane.kind ?? null,
        detail: null,
      })
    }
  }

  const { cycleNodes, backEdges } = detectCycles(nodes, edges)
  for (const edge of edges) {
    if (backEdges.has(edge)) edge.back = true
  }
  for (const key of cycleNodes) {
    const node = nodeByKey.get(key)
    if (node === undefined) continue
    const others = [...cycleNodes].filter((item) => item !== key)
    push({
      level: 'error',
      code: 'cycle',
      key,
      upstreamKey: others[0] ?? null,
      upstreamName: null,
      upstreamKind: null,
      detail: null,
    })
  }

  for (const node of nodes) {
    for (const problem of node.lane.problems) {
      push({
        level: 'error',
        code: 'lane',
        key: node.key,
        upstreamKey: null,
        upstreamName: null,
        upstreamKind: null,
        detail: problem,
      })
    }
    if (node.lane.problems.length === 0 && node.lane.tone === 'fail') {
      push({
        level: 'error',
        code: 'lane',
        key: node.key,
        upstreamKey: null,
        upstreamName: null,
        upstreamKind: null,
        detail: null,
      })
    }
  }

  for (const node of nodes) {
    let level: RiskLevel | null = null
    for (const issue of node.issues) {
      if (issue.level === 'error') {
        level = 'error'
        break
      }
      level = 'warning'
    }
    node.level = level
  }

  const out = new Map<string, string[]>()
  const into = new Map<string, string[]>()
  for (const edge of edges) {
    if (edge.missing) continue
    out.set(edge.from, [...(out.get(edge.from) ?? []), edge.to])
    into.set(edge.to, [...(into.get(edge.to) ?? []), edge.from])
  }

  const orphans = nodes.filter((node) => !out.has(node.key) && !into.has(node.key))
  const allIssues = nodes.flatMap((node) => node.issues)
  // 同一个节点已经有连线级问题（断链/停用/自环/环）时，不再重复报"本身有问题"，
  // 除非那条问题说的是别的事。
  const edgeIssueKeys = new Set(allIssues.filter((issue) => issue.code !== 'lane').map((issue) => issue.key))
  const issues = allIssues.filter((issue) => !(issue.code === 'lane' && edgeIssueKeys.has(issue.key)))
  const relationCount = issues.filter(
    (issue) => issue.code === 'missing' || issue.code === 'disabled' || issue.code === 'cycle' || issue.code === 'self',
  ).length
  const problemCount = nodes.filter((node) => node.level !== null).length

  // 让下游名字的构造不被类型检查器当成未使用。
  void downstreamName
  void upstreamLabel

  return {
    nodes,
    edges,
    issues,
    out: mapOf(out),
    into: mapOf(into),
    orphans,
    problemCount,
    relationCount,
  }
}

function mapOf(input: Map<string, string[]>): ReadonlyMap<string, readonly string[]> {
  return input
}

// ---------------------------------------------------------------------------
// 布局
// ---------------------------------------------------------------------------

export const NODE_H = 30
export const NODE_ROW_GAP = 24
export const LAYER_GAP = 68
export const PAD_X = 20
export const PAD_Y = 16

function textWidth(text: string): number {
  let width = 0
  for (const char of text) {
    width += /[\u2e80-\u9fff\u3000-\u303f\uff00-\uffef]/.test(char) ? 11.6 : 6.5
  }
  return width
}

export function nodeWidth(lane: ScheduleLane): number {
  // 头像 18 + 间距 + 名字 + kind 标签 + 内边距
  return Math.round(Math.min(230, Math.max(118, 32 + 18 + 6 + textWidth(lane.name) + 8 + 30 + 8)))
}

export interface LayoutNode {
  node: RelationNode
  x: number
  y: number
  width: number
  height: number
}

export interface LayoutEdge {
  edge: RelationEdge
  from: LayoutNode | null
  to: LayoutNode | null
  /** 断链时上游不存在，画成悬空的小尾巴。 */
  x1: number
  y1: number
  x2: number
  y2: number
}

export interface GraphLayout {
  nodes: readonly LayoutNode[]
  edges: readonly LayoutEdge[]
  width: number
  height: number
  layers: number
}

/** 分层：拓扑，层号 = 到最近源的最长路径；回边不参与分层，避免死环把层号顶飞。 */
export function assignLayers(graph: RelationGraph): readonly RelationNode[][] {
  const layerOf = new Map<string, number>()
  const indeg = new Map<string, number>()
  for (const node of graph.nodes) {
    indeg.set(node.key, 0)
    layerOf.set(node.key, 0)
  }
  const children = new Map<string, string[]>()
  for (const edge of graph.edges) {
    if (edge.missing || edge.back || edge.from === edge.to) continue
    children.set(edge.from, [...(children.get(edge.from) ?? []), edge.to])
    indeg.set(edge.to, (indeg.get(edge.to) ?? 0) + 1)
  }
  const queue = graph.nodes.filter((node) => (indeg.get(node.key) ?? 0) === 0).map((node) => node.key)
  const done = new Set<string>()
  for (let index = 0; index < queue.length; index += 1) {
    const key = queue[index]
    if (key === undefined) continue
    done.add(key)
    for (const next of children.get(key) ?? []) {
      layerOf.set(next, Math.max(layerOf.get(next) ?? 0, (layerOf.get(key) ?? 0) + 1))
      const left = (indeg.get(next) ?? 0) - 1
      indeg.set(next, left)
      if (left === 0) queue.push(next)
    }
  }

  // 环上的节点没进拓扑队列：贴到它们非环上游的后面，实在没有就放在第 0 层。
  for (const node of graph.nodes) {
    if (done.has(node.key)) continue
    let layer = 0
    for (const parent of graph.into.get(node.key) ?? []) {
      if (done.has(parent)) layer = Math.max(layer, (layerOf.get(parent) ?? 0) + 1)
    }
    layerOf.set(node.key, layer)
  }

  const maxLayer = Math.max(0, ...graph.nodes.map((node) => layerOf.get(node.key) ?? 0))
  const layers: RelationNode[][] = Array.from({ length: maxLayer + 1 }, () => [])
  for (const node of graph.nodes) {
    const layer = layerOf.get(node.key) ?? 0
    layers[layer]?.push(node)
  }
  const rank = (left: RelationNode, right: RelationNode): number => {
    if (left.lane.kind !== right.lane.kind) return left.lane.kind === 'job' ? -1 : 1
    return left.lane.name.localeCompare(right.lane.name)
  }
  for (const layer of layers) layer.sort(rank)

  // 减少连线交叉：按上下游的平均行号做两轮重心排序（同号时保持原名次）。
  const slot = new Map<string, number>()
  const reseat = (layer: RelationNode[]): void => {
    layer.forEach((node, index) => slot.set(node.key, index))
  }
  for (const layer of layers) reseat(layer)
  const bary = (node: RelationNode, keys: readonly string[]): number => {
    const hits = keys
      .map((key) => slot.get(key))
      .filter((value): value is number => value !== undefined)
    if (hits.length === 0) return slot.get(node.key) ?? 0
    return hits.reduce((sum, value) => sum + value, 0) / hits.length
  }
  const sortBy = (layer: RelationNode[], pick: (node: RelationNode) => readonly string[]): void => {
    const base = new Map(layer.map((node, index) => [node.key, index]))
    layer.sort((left, right) => {
      const delta = bary(left, pick(left)) - bary(right, pick(right))
      if (Math.abs(delta) > 0.001) return delta
      return (base.get(left.key) ?? 0) - (base.get(right.key) ?? 0)
    })
    reseat(layer)
  }
  for (let pass = 0; pass < 2; pass += 1) {
    for (let index = 1; index < layers.length; index += 1) {
      const layer = layers[index]
      if (layer !== undefined) sortBy(layer, (node) => graph.into.get(node.key) ?? [])
    }
    for (let index = layers.length - 2; index >= 0; index -= 1) {
      const layer = layers[index]
      if (layer !== undefined) sortBy(layer, (node) => graph.out.get(node.key) ?? [])
    }
  }
  return layers
}

/** 连线上的文字；success 是默认值，不额外写出来。 */
export function edgeLabel(edge: RelationEdge): string {
  return edge.on !== null && edge.on !== '' && edge.on !== 'success'
    ? `${edge.kind} · ${edge.on}`
    : edge.kind
}

/**
 * 关系图连线的本地化说法：和卡片、详情共用「上游 X「name」· 条件时触发」。
 * 上游节点缺失时仍用问题记录里的名字，保证断链也能看出等的是谁。
 */
export function relationEdgeLabel(
  t: SectionProps['t'],
  graph: RelationGraph,
  edge: RelationEdge,
): string {
  if (edge.kind === 'self-wake') return triggerLabel(t, edge.kind, edge.on)
  const kind: UpstreamKind = edge.kind === 'job-done' ? 'job' : 'worker'
  const upstream = graph.nodes.find((node) => node.key === edge.from)
  if (upstream !== undefined) return upstreamTriggerText(t, kind, upstream.lane.name, edge.on)
  const missing = graph.issues.find(
    (issue) => issue.code === 'missing' && issue.key === edge.to,
  )
  if (missing !== undefined && missing.upstreamName !== null) {
    return upstreamTriggerText(t, kind, missing.upstreamName, edge.on)
  }
  return triggerLabel(t, edge.kind, edge.on)
}

export function layoutGraph(
  graph: RelationGraph,
  opts: {
    width?: number
    height?: number
    /** 连线文字的本地化版本，只用来算列间距；不传时用原始的触发方式名。 */
    labelOf?: (edge: RelationEdge) => string
  } = {},
): GraphLayout {
  const layers = assignLayers(graph)
  if (layers.length === 0) {
    return {
      nodes: [],
      edges: [],
      width: Math.max(opts.width ?? 0, PAD_X * 2),
      height: Math.max(opts.height ?? 0, PAD_Y * 2),
      layers: 0,
    }
  }
  const widthOf = new Map(graph.nodes.map((node) => [node.key, nodeWidth(node.lane)]))
  const columnWidths = layers.map((layer) => Math.max(118, ...layer.map((node) => widthOf.get(node.key) ?? 118)))

  // 列间距：既要有呼吸感，也要装得下这一列到下一列所有连线上的文字。
  const labelOf = opts.labelOf ?? edgeLabel
  const layerOf = new Map<string, number>()
  layers.forEach((layer, index) => layer.forEach((node) => layerOf.set(node.key, index)))
  const gaps = columnWidths.slice(0, -1).map(() => LAYER_GAP)
  for (const edge of graph.edges) {
    if (edge.back || edge.missing) continue
    const from = layerOf.get(edge.from)
    const to = layerOf.get(edge.to)
    if (from === undefined || to === undefined || to !== from + 1) continue
    gaps[from] = Math.max(gaps[from] ?? LAYER_GAP, textWidth(labelOf(edge)) + 28)
  }

  // 列距只由连线文字决定（触发文案就那几种，长度可控），线不会被拉长；
  // 内容比容器窄时把整张图水平居中，宽时保持自然宽度交给容器滚动。
  const natural = PAD_X * 2 + columnWidths.reduce((sum, width) => sum + width, 0) + gaps.reduce((sum, gap) => sum + gap, 0)
  const width = Math.max(opts.width ?? 0, natural)
  const offsetX = Math.max(0, width - natural) / 2
  const columnX: number[] = []
  {
    let cursor = offsetX + PAD_X
    for (let index = 0; index < columnWidths.length; index += 1) {
      columnX.push(cursor)
      cursor += columnWidths[index]! + (gaps[index] ?? 0)
    }
  }

  // 逐列放置：第一列顺序排；后面的列尽量对齐它的上游，这样同一条链基本是一条直线。
  const step = NODE_H + NODE_ROW_GAP
  const placed: LayoutNode[] = []
  const byKey = new Map<string, LayoutNode>()
  const yOf = new Map<string, number>()
  let maxY = 0
  layers.forEach((layer, column) => {
    const x = columnX[column] ?? PAD_X
    const wanted = layer.map((node) => {
      const parents = (graph.into.get(node.key) ?? [])
        .map((key) => yOf.get(key))
        .filter((value): value is number => value !== undefined)
      const want = parents.length === 0
        ? null
        : parents.reduce((sum, value) => sum + value, 0) / parents.length
      return { node, want }
    })
    wanted.sort((left, right) => {
      if (left.want === null && right.want === null) return 0
      if (left.want === null) return 1
      if (right.want === null) return -1
      return left.want - right.want
    })
    let next = PAD_Y
    for (const entry of wanted) {
      // 想对齐上游，但不能和上一个节点重叠；被顶下去后只往下让，保证整体仍按上游顺序。
      const y = entry.want === null ? next : Math.max(entry.want, next)
      const width = widthOf.get(entry.node.key) ?? 118
      const item: LayoutNode = { node: entry.node, x, y, width, height: NODE_H }
      placed.push(item)
      byKey.set(entry.node.key, item)
      yOf.set(entry.node.key, y)
      maxY = Math.max(maxY, y + NODE_H)
      next = y + step
    }
  })

  // 内容比可视区矮时整体下移居中，别顶在最上面。
  const naturalHeight = maxY + PAD_Y
  const height = Math.max(opts.height ?? 0, naturalHeight)
  const dy = (height - naturalHeight) / 2
  if (dy > 0.5) for (const item of placed) item.y += dy

  const edges: LayoutEdge[] = graph.edges.map((edge) => {
    const up = byKey.get(edge.from) ?? null
    const down = byKey.get(edge.to) ?? null
    let x1 = 0
    let y1 = 0
    let x2 = 0
    let y2 = 0
    if (down === null) return { edge, from: null, to: null, x1, y1, x2, y2 }
    if (edge.missing || up === null) {
      // 断链：从下游左侧拉出一小段悬空的虚线头。
      x2 = down.x
      y2 = down.y + down.height / 2
      x1 = Math.max(PAD_X, x2 - 30)
      y1 = y2
      return { edge, from: null, to: down, x1, y1, x2, y2 }
    }
    if (up === down) {
      // 自环：从右侧兜一小圈回到自己。
      x1 = up.x + up.width
      y1 = up.y + 6
      x2 = up.x + up.width
      y2 = up.y + up.height - 6
      return { edge, from: up, to: down, x1, y1, x2, y2 }
    }
    if (edge.back) {
      // 回边：从上游右侧出发，绕过整张图最右缘再折回下游。
      x1 = up.x + up.width
      y1 = up.y + up.height / 2
      x2 = down.x + down.width
      y2 = down.y + down.height / 2
      return { edge, from: up, to: down, x1, y1, x2, y2 }
    }
    x1 = up.x + up.width
    y1 = up.y + up.height / 2
    x2 = down.x
    y2 = down.y + down.height / 2
    return { edge, from: up, to: down, x1, y1, x2, y2 }
  })

  // 自环和回边会绕到最右缘外面兜一圈，留出空间。
  const brace = graph.edges.some((edge) => edge.back || edge.from === edge.to) ? 44 : 0
  return { nodes: placed, edges, width: width + brace, height, layers: layers.length }
}
