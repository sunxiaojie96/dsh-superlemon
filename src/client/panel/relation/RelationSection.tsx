/**
 * 关系运行图：把 Worker / Job 之间的触发关系画成分层图。
 *
 * 这块的核心不是"能看关系"，而是"一眼看出关系坏了"：上游被停用、引用了不存在的
 * 任务、互相依赖成环、节点自身有配置问题，都会在节点和连线上直接标红/标黄。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react'
import { AlertTriangle, Bot, Loader2, Network, RefreshCw, Terminal } from 'lucide-react'

import type { SectionProps } from '../types.ts'
import type { WatchdogJobRow } from '../../../shared/watchdog.ts'
import type { WorkerRow } from '../../../shared/worker.ts'
import { avatarOf } from '../worker/model/avatar.ts'
import { buildLanes, formatWhen, outcomeLabel, runningMap, type ScheduleLane } from '../schedule/model.ts'
import {
  buildGraph,
  layoutGraph,
  relationEdgeLabel,
  type LayoutEdge,
  type RelationEdge,
  type RelationGraph,
  type RelationIssue,
} from './model.ts'
import { consumePanelFocus, OPEN_TAB_EVENT, requestPanelTab, type OpenTabDetail } from '../open-tab.ts'
import { runTriggerLabel } from '../trigger/labels.ts'
import { InfoTip, TipRow, useHoverTip } from '../tip/InfoTip.tsx'

const POLL_MS = 5000

interface Snapshot {
  jobs: readonly WatchdogJobRow[]
  workers: readonly WorkerRow[]
  jobRunning: ReadonlyMap<string, string>
  workerRunning: ReadonlyMap<string, string>
  avatars: ReadonlyMap<string, string>
  errors: readonly string[]
}

interface SideClient<Row> {
  jobs(): Promise<Row[]>
  status(): Promise<{ running: readonly { workspace: string; name: string; startedAt: string }[] }>
}

interface SideSnapshot<Row> {
  jobs: readonly Row[]
  running: ReadonlyMap<string, string>
  error: string | null
}

async function loadSide<Row>(client: SideClient<Row>): Promise<SideSnapshot<Row>> {
  const [jobs, status] = await Promise.allSettled([client.jobs(), client.status()])
  return {
    jobs: jobs.status === 'fulfilled' ? jobs.value : [],
    running: status.status === 'fulfilled' ? runningMap(status.value.running) : new Map(),
    error: jobs.status === 'rejected' ? messageOf(jobs.reason) : null,
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_match, name: string) => String(vars[name] ?? `{${name}}`))
}

function avatarKey(lane: ScheduleLane): string {
  return `${lane.workspace}\u0000${lane.name}`
}

function kindText(t: SectionProps['t'], kind: 'job' | 'worker'): string {
  return t(kind === 'job' ? 'rel.node.job' : 'rel.node.worker')
}

function workspaceLabel(workspace: string): string {
  const name = workspace.split('/').filter((part) => part !== '').pop()
  return name ?? workspace
}

function issueText(t: SectionProps['t'], issue: RelationIssue, graph: RelationGraph): string {
  const node = graph.nodes.find((item) => item.key === issue.key)
  const lane = node?.lane
  const down =
    lane === undefined ? issue.key : `${kindText(t, lane.kind)}「${lane.name}」`
  const upstream = issue.upstreamKey === null ? null : graph.nodes.find((item) => item.key === issue.upstreamKey)
  const upKind = upstream?.lane.kind ?? issue.upstreamKind
  const upName = upstream?.lane.name ?? issue.upstreamName
  const up = upName === null ? '' : `${kindText(t, upKind ?? 'worker')}「${upName}」`
  if (issue.code === 'missing') return fill(t('rel.issue.missing'), { down, up })
  if (issue.code === 'disabled') return fill(t('rel.issue.disabled'), { down, up })
  if (issue.code === 'self') return fill(t('rel.issue.self'), { down })
  if (issue.code === 'cycle') return fill(t('rel.issue.cycle'), { down })
  if (issue.detail !== null) return fill(t('rel.issue.detail'), { down, detail: issue.detail })
  return fill(t('rel.issue.lane'), { down })
}

function pathOf(item: LayoutEdge): string {
  const from = item.from
  if (item.to === null) return ''
  if (from === null) {
    // 断链：只有一小段指向下游的悬空虚线。
    return `M ${item.x1} ${item.y1} H ${item.x2}`
  }
  if (item.edge.back) {
    // 同一排的回边（互等）从上方兜一个弧，避免和正向连线叠在一起看不出方向。
    if (Math.abs(item.y2 - item.y1) < 8) {
      const mid = (item.x1 + item.x2) / 2
      const lift = Math.max(item.y1 - 30, 8)
      return `M ${item.x1} ${item.y1} C ${mid} ${lift}, ${mid} ${lift}, ${item.x2} ${item.y2}`
    }
    const right = Math.max(item.x1, item.x2) + 26
    return `M ${item.x1} ${item.y1} H ${right} V ${item.y2} H ${item.x2}`
  }
  if (item.to === from) {
    return `M ${item.x1} ${item.y1} C ${item.x1 + 34} ${item.y1 - 12}, ${item.x2 + 34} ${item.y2 + 12}, ${item.x2} ${item.y2}`
  }
  const mid = (item.x1 + item.x2) / 2
  return `M ${item.x1} ${item.y1} C ${mid} ${item.y1}, ${mid} ${item.y2}, ${item.x2} ${item.y2}`
}

export function RelationSection({ t, watchdog, worker, workspaceRoot, active = true }: SectionProps) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [selected, setSelected] = useState<string | null>(null)
  const [hover, setHover] = useState<string | null>(null)
  const { tip, open: openTip, keep: keepTip, closeSoon: closeTipSoon, closeNow: closeTipNow } = useHoverTip<null>()
  const [view, setView] = useState({ scale: 1, x: 0, y: 0 })
  const [fitted, setFitted] = useState(false)
  const panRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLDivElement | null>(null)
  const moveTimer = useRef<number | null>(null)
  const alive = useRef(true)

  const load = useCallback(async (): Promise<void> => {
    try {
      const [jobs, workers] = await Promise.all([
        watchdog === undefined ? Promise.resolve(null) : loadSide(watchdog as SideClient<WatchdogJobRow>),
        worker === undefined ? Promise.resolve(null) : loadSide(worker as SideClient<WorkerRow>),
      ])
      const workerRows = workers?.jobs ?? []
      const avatars = new Map<string, string>()
      if (worker !== undefined) {
        const entries = await Promise.all(
          workerRows.map(async (row) => {
            try {
              const src = await avatarOf(worker, row)
              if (src === null) return null
              return [`${row.workspace}\u0000${row.name}`, src] as const
            } catch {
              return null
            }
          }),
        )
        for (const entry of entries) {
          if (entry !== null) avatars.set(entry[0], entry[1])
        }
      }
      if (!alive.current) return
      setSnapshot({
        jobs: jobs?.jobs ?? [],
        workers: workerRows,
        jobRunning: jobs?.running ?? new Map(),
        workerRunning: workers?.running ?? new Map(),
        avatars,
        errors: [jobs?.error ?? null, workers?.error ?? null].filter(
          (item): item is string => item !== null,
        ),
      })
    } catch (error) {
      if (!alive.current) return
      setSnapshot({
        jobs: [],
        workers: [],
        jobRunning: new Map(),
        workerRunning: new Map(),
        avatars: new Map(),
        errors: [messageOf(error)],
      })
    } finally {
      if (alive.current) setLoading(false)
    }
  }, [watchdog, worker])

  useEffect(() => {
    alive.current = true
    void load()
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load()
    }, POLL_MS)
    const onFocus = (): void => {
      void load()
    }
    window.addEventListener('focus', onFocus)
    return () => {
      alive.current = false
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [load])

  const lanes = useMemo(() => {
    if (snapshot === null) return []
    const now = Date.now()
    return buildLanes({
      jobs: snapshot.jobs,
      workers: snapshot.workers,
      jobRunning: snapshot.jobRunning,
      workerRunning: snapshot.workerRunning,
      workspaceRoot,
      windowStart: now - 60_000,
      windowEnd: now + 60_000,
    })
  }, [snapshot, workspaceRoot])

  const graph = useMemo(() => buildGraph(lanes), [lanes])
  // 画布至少要铺满可视区：量出滚动容器，把多余的宽度均摊成列距，内容不够一屏时垂直居中。
  // 用回调 ref 而不是 effect：首屏是"加载中"，滚动容器要等数据回来才挂上。
  const [box, setBox] = useState({ width: 0, height: 0 })
  const observerRef = useRef<ResizeObserver | null>(null)
  const attachScroll = useCallback((element: HTMLDivElement | null) => {
    observerRef.current?.disconnect()
    observerRef.current = null
    if (element === null) return
    scrollRef.current = element
    const measure = (): void => {
      const width = element.clientWidth
      const height = element.clientHeight
      // 隐藏的 tab 会量出 0×0：忽略掉，保留上一次的尺寸。
      // 否则布局会先按自然尺寸重排，切回来时节点整体右移/下移，视图就对不上了。
      if (width === 0 || height === 0) return
      setBox((prev) => (prev.width === width && prev.height === height ? prev : { width, height }))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    observerRef.current = observer
  }, [])
  useEffect(() => () => observerRef.current?.disconnect(), [])

  const layout = useMemo(() => {
    const opts: {
      width?: number
      height?: number
      labelOf: (edge: RelationEdge) => string
    } = { labelOf: (edge) => relationEdgeLabel(t, graph, edge) }
    if (box.width > 0) opts.width = box.width
    if (box.height > 0) opts.height = box.height
    return layoutGraph(graph, opts)
  }, [graph, box.width, box.height, t])
  // 画板：滚轮缩放（以指针为中心）、空白处按住拖拽、按钮重置到适配大小。
  const fitView = useCallback((): void => {
    closeTipNow()
    if (box.width === 0 || box.height === 0 || layout.width === 0) return
    const scale = Math.min(
      1.1,
      Math.max(0.4, Math.min((box.width - 24) / layout.width, (box.height - 24) / layout.height)),
    )
    setView({
      scale,
      x: (box.width - layout.width * scale) / 2,
      y: (box.height - layout.height * scale) / 2,
    })
  }, [box.width, box.height, layout.width, layout.height])

  useEffect(() => {
    if (fitted || box.width === 0 || layout.width === 0) return
    fitView()
    setFitted(true)
  }, [fitted, box.width, layout.width, fitView])

  // 聚焦：跳转进来时把节点选中、挪到画板正中并闪三次。
  // 节点要等数据回来、tab 显示并且容器量到真实尺寸之后才有意义；
  // 先把 key 挂起，条件满足再应用，避免用隐藏时的 0×0 尺寸算视图。
  const [pendingFocus, setPendingFocus] = useState<string | null>(null)
  useEffect(() => {
    const initial = consumePanelFocus('relation')
    if (initial !== null) setPendingFocus(initial)
    const onOpen = (event: Event): void => {
      const detail = (event as CustomEvent<OpenTabDetail>).detail
      if (detail.tab !== 'relation' || detail.focus === undefined) return
      // 事件路径已经处理过了，清掉挂起值，避免下次重新挂载时再闪一次。
      consumePanelFocus('relation')
      setPendingFocus(detail.focus)
    }
    window.addEventListener(OPEN_TAB_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_TAB_EVENT, onOpen)
  }, [])

  useEffect(() => {
    if (pendingFocus === null || !active) return
    const canvas = scrollRef.current
    // 聚焦必须等 tab 真正显示、容器量到真实尺寸之后再算：
    // 隐藏时量到的是 0×0，布局会按自然尺寸重排，用旧坐标算出来的视图会偏。
    if (canvas !== null) {
      const width = canvas.clientWidth
      const height = canvas.clientHeight
      if (width > 0 && height > 0 && (width !== box.width || height !== box.height)) {
        setBox({ width, height })
        return
      }
    }
    if (box.width === 0 || box.height === 0) return
    const item = layout.nodes.find((entry) => entry.node.key === pendingFocus)
    if (item === undefined) return
    setPendingFocus(null)
    setSelected(pendingFocus)
    setView((prev) => {
      const scale = prev.scale < 0.8 ? 1 : prev.scale
      return {
        scale,
        x: box.width / 2 - (item.x + item.width / 2) * scale,
        y: box.height / 2 - (item.y + item.height / 2) * scale,
      }
    })
    setFlash((prev) => ({ key: pendingFocus, tick: (prev?.tick ?? 0) + 1 }))
    if (flashTimer.current !== null) window.clearTimeout(flashTimer.current)
    flashTimer.current = window.setTimeout(() => setFlash(null), 2400)
  }, [pendingFocus, layout, active, box.width, box.height])

  const [flash, setFlash] = useState<{ key: string; tick: number } | null>(null)
  const flashTimer = useRef<number | null>(null)
  useEffect(() => () => {
    if (flashTimer.current !== null) window.clearTimeout(flashTimer.current)
  }, [])

  // tab 面板常驻、切换只改 hidden：切走时清掉高亮和还没应用的聚焦，
  // 免得 display:none 取消动画后，切回来浏览器又从头闪一遍。
  useEffect(() => {
    if (active) return
    if (flashTimer.current !== null) {
      window.clearTimeout(flashTimer.current)
      flashTimer.current = null
    }
    setFlash(null)
    setPendingFocus(null)
  }, [active])

  // 缩放/拖拽期间临时把画布提成合成层，手势跟手；停手后撤掉。
  // 常驻 will-change 会让 Chrome 一直复用放大前的位图，文字和线条发虚，
  // 撤掉合成层时浏览器才会按最终比例重新栅格化画布。
  const markMoving = useCallback((): void => {
    const canvas = canvasRef.current
    if (canvas !== null) canvas.classList.add('is-moving')
    if (moveTimer.current !== null) window.clearTimeout(moveTimer.current)
    moveTimer.current = window.setTimeout(() => {
      canvasRef.current?.classList.remove('is-moving')
      moveTimer.current = null
    }, 200)
  }, [])

  useEffect(() => () => {
    if (moveTimer.current !== null) window.clearTimeout(moveTimer.current)
  }, [])

  const zoomAt = useCallback((factor: number, px: number, py: number): void => {
    // 一缩放画布，弹窗锚点就跟着挪位置了，直接关掉，免得挂在错的地方。
    markMoving()
    closeTipNow()
    setView((prev) => {
      const next = Math.min(3.5, Math.max(0.3, prev.scale * factor))
      const ratio = next / prev.scale
      return { scale: next, x: px - (px - prev.x) * ratio, y: py - (py - prev.y) * ratio }
    })
  }, [markMoving])

  useEffect(() => {
    const element = scrollRef.current
    if (element === null) return
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault()
      const rect = element.getBoundingClientRect()
      zoomAt(Math.exp(-event.deltaY * 0.0016), event.clientX - rect.left, event.clientY - rect.top)
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [zoomAt, box.width])

  // 拖动过画布再松手，浏览器仍会补一个 click：用 movedRef 区分「点空白」和「拖完松手」。
  const movedRef = useRef(false)

  const panStart = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    if ((event.target as HTMLElement).closest('.dmp-rel-node') !== null) return
    // 拖动画布时指针被 capture 到容器上，节点收不到 mouseleave，弹窗会一直挂着；这里显式关。
    closeTipNow()
    movedRef.current = false
    event.currentTarget.setPointerCapture(event.pointerId)
    panRef.current = { x: event.clientX, y: event.clientY, ox: view.x, oy: view.y }
  }

  const panMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const pan = panRef.current
    if (pan === null) return
    markMoving()
    if (Math.abs(event.clientX - pan.x) + Math.abs(event.clientY - pan.y) > 4) {
      movedRef.current = true
    }
    setView((prev) => ({
      ...prev,
      x: pan.ox + event.clientX - pan.x,
      y: pan.oy + event.clientY - pan.y,
    }))
  }

  const panEnd = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (panRef.current === null) return
    panRef.current = null
    event.currentTarget.releasePointerCapture?.(event.pointerId)
  }

  // 点空白处取消聚焦，并顺手关掉弹窗。
  const blankClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if ((event.target as HTMLElement).closest('.dmp-rel-node') !== null) return
    if (movedRef.current) {
      movedRef.current = false
      return
    }
    setSelected(null)
    closeTipNow()
  }

  const tipNode = tip === null ? null : graph.nodes.find((node) => node.key === tip.key) ?? null
  const tipNext = tipNode === null
    ? null
    : tipNode.lane.points.find((ts) => ts > Date.now()) ?? null
  const tipIssue = tipNode === null ? null : tipNode.issues[0] ?? null
  // lane.schedule 在「非 cron」时可能是 null（类型写的是 string），直接用 !== '' 判断会把 null 当内容渲染成空。
  const tipTrigger = tipNode === null
    ? ''
    : (tipNode.lane.schedule ?? '') !== ''
      ? tipNode.lane.schedule ?? ''
      : runTriggerLabel(
        t,
        tipNode.lane.trigger,
        tipNode.lane.trigger === 'job-done' ? tipNode.lane.jobDoneAfter : tipNode.lane.workerDoneAfter,
        tipNode.lane.upstreamOn,
      )

  const focusKey = hover ?? selected
  const neighbors = useMemo(() => {
    if (focusKey === null) return null
    return new Set([
      focusKey,
      ...(graph.out.get(focusKey) ?? []),
      ...(graph.into.get(focusKey) ?? []),
    ])
  }, [focusKey, graph])
  const selectedNode = selected === null ? null : graph.nodes.find((node) => node.key === selected) ?? null
  const errors = graph.issues.filter((issue) => issue.level === 'error')
  const warnings = graph.issues.filter((issue) => issue.level === 'warning')
  const shownIssues = [...errors, ...warnings].slice(0, 3)
  const hasData = lanes.length > 0

  const badEdge = (item: LayoutEdge): boolean => item.edge.missing
  const warnEdge = (item: LayoutEdge): boolean => !item.edge.missing && item.edge.disabled
  const hotEdge = (item: LayoutEdge): boolean =>
    focusKey !== null && (item.edge.from === focusKey || item.edge.to === focusKey)
  const liveEdge = (item: LayoutEdge): boolean =>
    item.to !== null && item.to.node.lane.running && item.to !== item.from

  const edgeClass = (item: LayoutEdge): string => {
    const classes = ['dmp-rel-edge']
    if (badEdge(item)) classes.push('is-problem')
    else if (warnEdge(item)) classes.push('is-warn')
    if (item.edge.back) classes.push('is-back')
    if (liveEdge(item) && !badEdge(item) && !warnEdge(item) && !item.edge.back) classes.push('is-live')
    if (hotEdge(item)) classes.push('is-hot')
    if (neighbors !== null && !hotEdge(item)) classes.push('is-dim')
    return classes.join(' ')
  }

  const pick = (key: string | null): void => {
    setSelected((prev) => (key !== null && prev === key ? null : key))
    if (key === null) closeTipNow()
  }

  // 一对节点互相依赖时，回边会从上方兜弧，正向标签正好落在弧上——这一对不画标签，
  // 环本身已经有异常提示，标签只会糊成一团。
  const hasReverse = (item: LayoutEdge): boolean =>
    item.from !== null && item.to !== null && graph.edges.some(
      (edge) =>
        edge.back &&
        item.to !== null &&
        item.from !== null &&
        edge.from === item.to.node.key &&
        edge.to === item.from.node.key,
    )
  const showLabel = (item: LayoutEdge): boolean =>
    item.from !== null && item.to !== null && item.to !== item.from && !item.edge.back &&
    !hasReverse(item) && (graph.edges.length <= 16 || hotEdge(item))

  // 连线文字与卡片、详情共用上游名称 + 条件的说法，不再各写一套。
  const labelText = (item: LayoutEdge): string => relationEdgeLabel(t, graph, item.edge)

  return (
    <div className="dmp-rel">
      <div className="dmp-rel-bar">
        <div className="dmp-rel-heading">
          <Network size={16} strokeWidth={1.7} aria-hidden="true" />
          <span className="dmp-rel-heading-title">{t('rel.title')}</span>
          <span className="dmp-rel-count">
            {fill(t('rel.count'), { nodes: graph.nodes.length, edges: graph.edges.length })}
          </span>
        </div>
        <div className="dmp-rel-bar-right">
          {hasData ? (
            errors.length > 0 ? (
              <span className="dmp-rel-pill is-error">
                <AlertTriangle size={11} strokeWidth={1.9} aria-hidden="true" />
                {fill(t('rel.problem'), { n: errors.length })}
              </span>
            ) : warnings.length > 0 ? (
              <span className="dmp-rel-pill is-warn">
                <AlertTriangle size={11} strokeWidth={1.9} aria-hidden="true" />
                {fill(t('rel.warning'), { n: warnings.length })}
              </span>
            ) : (
              <span className="dmp-rel-pill is-ok">{t('rel.healthy')}</span>
            )
          ) : null}
          <div className="dmp-rel-zoom">
            <button
              type="button"
              className="dmp-rel-btn is-icon"
              title={t('rel.zoomOut')}
              onClick={() => zoomAt(1 / 1.25, box.width / 2, box.height / 2)}
            >
              −
            </button>
            <button
              type="button"
              className="dmp-rel-btn is-icon"
              title={t('rel.zoomIn')}
              onClick={() => zoomAt(1.25, box.width / 2, box.height / 2)}
            >
              +
            </button>
            <button
              type="button"
              className="dmp-rel-btn"
              onClick={() => {
                closeTipNow()
                setFitted(false)
              }}
            >
              {t('rel.resetView')}
            </button>
          </div>
          <button type="button" className="dmp-rel-btn" onClick={() => void load()} title={t('rel.refresh')}>
            <RefreshCw size={11} strokeWidth={1.9} aria-hidden="true" />
            {t('rel.refresh')}
          </button>
        </div>
      </div>

      {loading && snapshot === null ? (
        <div className="dmp-rel-state" aria-busy="true">
          <Loader2 size={20} className="dmp-rel-spin" aria-hidden="true" />
          <p>{t('rel.loading')}</p>
        </div>
      ) : snapshot !== null && snapshot.errors.length > 0 ? (
        <div className="dmp-rel-state">
          <AlertTriangle size={18} aria-hidden="true" />
          <p>{t('rel.error')}</p>
          <p>{snapshot.errors[0]}</p>
          <button type="button" className="dmp-rel-btn" onClick={() => void load()}>
            {t('rel.retry')}
          </button>
        </div>
      ) : !hasData ? (
        <div className="dmp-rel-state">
          <Network size={18} aria-hidden="true" />
          <p><strong>{t('rel.empty')}</strong></p>
          <p>{t('rel.emptyHint')}</p>
        </div>
      ) : (
        <>
          {shownIssues.length > 0 && (
            <div className="dmp-rel-alerts">
              {shownIssues.map((issue) => (
                <button
                  key={`${issue.code}:${issue.key}:${issue.upstreamKey ?? ''}:${issue.detail ?? ''}`}
                  type="button"
                  className={`dmp-rel-alert${issue.level === 'warning' ? ' is-warn' : ''}`}
                  onClick={() => setSelected(issue.key)}
                >
                  <AlertTriangle className="dmp-rel-alert-icon" size={11} strokeWidth={1.9} aria-hidden="true" />
                  <span>{issueText(t, issue, graph)}</span>
                </button>
              ))}
              {errors.length + warnings.length > shownIssues.length && (
                <span className="dmp-rel-alert-more">
                  {fill(t('rel.more'), { n: errors.length + warnings.length - shownIssues.length })}
                </span>
              )}
            </div>
          )}

          <div
            className="dmp-rel-scroll"
            ref={attachScroll}
            onPointerDown={panStart}
            onPointerMove={panMove}
            onPointerUp={panEnd}
            onPointerCancel={panEnd}
            onPointerLeave={panEnd}
            onClick={blankClick}
          >
            <div
              className="dmp-rel-canvas"
              ref={canvasRef}
              style={{
                width: layout.width,
                height: layout.height,
                transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
              }}
            >
              <svg
                className="dmp-rel-edges"
                width={layout.width}
                height={layout.height}
                aria-hidden="true"
              >
                {layout.edges.map((item, index) => (
                  <path key={`e${index}`} d={pathOf(item)} className={edgeClass(item)} />
                ))}
                {layout.edges.map((item, index) => {
                  if (!showLabel(item)) return null
                  const x = (item.x1 + item.x2) / 2
                  const y = (item.y1 + item.y2) / 2 - 6
                  return (
                    <text
                      key={`l${index}`}
                      className={`dmp-rel-edge-label${hotEdge(item) ? ' is-hot' : ''}`}
                      x={x}
                      y={y}
                      textAnchor="middle"
                    >
                      {labelText(item)}
                    </text>
                  )
                })}
              </svg>

              {layout.nodes.map((item) => {
                const node = item.node
                const lane = node.lane
                const avatar = snapshot?.avatars.get(avatarKey(lane)) ?? null
                const classes = ['dmp-rel-node']
                if (lane.kind === 'job') classes.push('is-job')
                if (lane.running) classes.push('is-running')
                if (!lane.enabled) classes.push('is-muted')
                if (node.level === 'error') classes.push('is-error')
                else if (node.level === 'warning') classes.push('is-warn')
                if (selected === node.key) classes.push('is-selected')
                if (neighbors !== null && !neighbors.has(node.key)) classes.push('is-dim')
                if (flash !== null && flash.key === node.key) classes.push('is-flash')
                return (
                  <button
                    key={flash !== null && flash.key === node.key ? `${node.key}#${flash.tick}` : node.key}
                    type="button"
                    className={classes.join(' ')}
                    style={{ left: item.x, top: item.y, width: item.width }}
                    onClick={() => pick(node.key)}
                    onMouseEnter={(event) => {
                      setHover(node.key)
                      openTip(node.key, event.currentTarget, null)
                    }}
                    onMouseLeave={() => {
                      setHover((prev) => (prev === node.key ? null : prev))
                      closeTipSoon()
                    }}
                    title={`${kindText(t, lane.kind)}「${lane.name}」`}
                  >
                    {lane.running ? (
                      <span className="dmp-rel-run" aria-hidden="true">
                        <Loader2 size={12} strokeWidth={2} className="dmp-rel-spin" />
                      </span>
                    ) : (
                      <span className="dmp-rel-avatar">
                        {avatar === null ? (
                          lane.kind === 'job'
                            ? <Terminal size={10} strokeWidth={1.9} aria-hidden="true" />
                            : <Bot size={10} strokeWidth={1.9} aria-hidden="true" />
                        ) : (
                          <img src={avatar} alt="" />
                        )}
                      </span>
                    )}
                    <span className="dmp-rel-name">{lane.name}</span>
                    <span className="dmp-rel-kind">{kindText(t, lane.kind)}</span>
                    {node.level !== null && (
                      <span className="dmp-rel-badge" aria-hidden="true">
                        <AlertTriangle size={8} strokeWidth={2.2} />
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          </div>

          {tip !== null && tipNode !== null && (
            <InfoTip
              placement="vertical"
              anchor={tip.anchor}
              onEnter={keepTip}
              onLeave={closeTipSoon}
              head={(
                <>
                  <strong>{tipNode.lane.name}</strong>
                  <span className="dmp-tip-kind">{kindText(t, tipNode.lane.kind)}</span>
                </>
              )}
            >
              <TipRow label={t('rel.workspace')}>{workspaceLabel(tipNode.lane.workspace)}</TipRow>
              <TipRow label={t('rel.trigger')}>
                {tipTrigger}
              </TipRow>
              {tipNode.lane.running && <TipRow label={t('rel.state')}>{t('rel.running')}</TipRow>}
              {!tipNode.lane.enabled && <TipRow label={t('rel.state')}>{t('rel.disabled')}</TipRow>}
              {tipNext !== null && <TipRow label={t('rel.next')}>{formatWhen(tipNext, Date.now(), t)}</TipRow>}
              {tipNode.lane.lastAt !== null && (
                <TipRow label={t('rel.last')}>
                  {formatWhen(tipNode.lane.lastAt, Date.now(), t)}
                  {tipNode.lane.lastOutcome === null ? '' : ` · ${outcomeLabel(t, tipNode.lane.lastOutcome)}`}
                </TipRow>
              )}
              {tipIssue !== null && (
                <div className="dmp-tip-problem">
                  <AlertTriangle size={11} strokeWidth={1.8} aria-hidden="true" />
                  <span>{issueText(t, tipIssue, graph)}</span>
                </div>
              )}
              <div className="dmp-tip-actions">
                <button type="button" className="dmp-tip-action" onClick={() => requestPanelTab('schedule', tipNode.key)}>
                  {t('rel.openSchedule')}
                </button>
                <button
                  type="button"
                  className="dmp-tip-action"
                  onClick={() => {
                    requestPanelTab(tipNode.lane.kind === 'worker' ? 'workers' : 'script-tasks', tipNode.key)
                    closeTipNow()
                  }}
                >
                  {tipNode.lane.kind === 'worker' ? t('rel.openWorker') : t('rel.openJob')}
                </button>
              </div>
            </InfoTip>
          )}
        </>
      )}
    </div>
  )
}
