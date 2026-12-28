/**
 * dsh-superlemon · 浏览器半边。
 *
 * 入口只做两件事：
 *   1. 往侧边栏的 `sidebar.panellist` 注册「Super柠檬」入口；
 *   2. 往 `main` 注册同名面板。
 *
 * 面板内部按 tab 拆分在 `./panel/` 下，入口不参与具体界面逻辑。
 */

import type { Context } from '@deepseek-ai/cordis'
import { createElement, type ComponentType } from 'react'

// 纯类型导入：让 ctx.slots / ctx.locale 使用宿主声明的真实类型。
// 这些包在运行时由宿主提供，构建时不会产生 import。
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { ILayout, MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-api-gateway/client'
import { Citrus } from 'lucide-react'

import { MemoryPanel } from './panel/MemoryPanel.tsx'
import { modulesEn, modulesZh } from './panel/i18n/modules.ts'
import { openLoopsEn, openLoopsZh } from './panel/i18n/open-loops.ts'
import { settingsEn, settingsZh } from './panel/i18n/settings.ts'
import { watchdogEn, watchdogZh } from './panel/i18n/watchdog.ts'
import { workerEn, workerZh } from './panel/i18n/worker.ts'
import { scheduleEn, scheduleZh } from './panel/i18n/schedule.ts'
import { relationEn, relationZh } from './panel/i18n/relation.ts'
import { triggerEn, triggerZh } from './panel/i18n/trigger.ts'
import { tokenDebugEn, tokenDebugZh } from './panel/i18n/token-debug.ts'
import { memoryActivityEn, memoryActivityZh } from './panel/i18n/memory-activity.ts'
import panelCss from './panel/panel.css'
import mosaicCss from './panel/components/BlockMosaic.css'
import workerCss from './panel/worker/worker.css'
import scheduleCss from './panel/schedule/schedule.css'
import relationCss from './panel/relation/relation.css'
import tipCss from './panel/tip/tip.css'
import tokenDebugCss from './token-debug/token-debug.css'
import memoryActivityCss from './conversation/memory-activity.css'
import { TokenDebugView } from './token-debug/TokenDebugView.tsx'
import { RetrievalUserCard } from './retrieval/RetrievalUserCard.tsx'
import { WorkerActivity } from './panel/worker/ui/WorkerActivity.tsx'
import { requestPanelTab } from './panel/open-tab.ts'
import type { TabId } from './panel/types.ts'
import { MemoryActivityCard } from './conversation/MemoryActivityCard.tsx'
import type { MemoryActivityEventFeed } from './conversation/memory-activity.ts'
import {
  isTokenDebugVisible,
  subscribeTokenDebugVisible,
} from './token-debug/visibility.ts'
import type { LemonMemoryClient } from './data/lemon-memory-client.ts'
import { createLemonMemoryClient } from './data/lemon-memory-client.ts'
import { LEMON_REMOTE_CONTRIBUTION } from './data/lemon-remote.ts'
import { createWatchdogClient } from './data/lemon-watchdog-client.ts'
import { createWorkerClient } from './data/lemon-worker-client.ts'
import { createDshModelCatalogClient } from './data/dsh-model-catalog.ts'
import {
  createDesktopFilesClient,
  type DesktopFilesRemote,
} from './data/desktop-files-client.ts'

/** Client locale 命名空间。 */
const NS = 'dsh-superlemon'
/** 侧边栏条目 id 与主面板 key 必须是同一个字符串。 */
const PANEL_KEY = 'dsh-superlemon'

interface TokenDebugComponentProps {
  sessionId: string
  memory: LemonMemoryClient
  t: (key: string) => string
}

/**
 * 聊天视图带 `conversation.view` 槽位，但 dsh-superlemon 不把
 * dsh-client-ui-conversation 作为构建依赖；这里只声明用到的最小接口。
 */
interface ConversationViewSlots {
  inject(name: 'conversation.view', callback: () => () => void): () => void
  register(
    options: {
      name: 'conversation.view'
      id: string
      order: number
      locale: string
      label: () => string
      inject: () => { memory: LemonMemoryClient; t: (key: string) => string }
    },
    component: ComponentType<TokenDebugComponentProps>,
  ): () => void
}

/** 会话列表里解析工作区只需要目录相关的字段。 */
interface SessionSummaryLike {
  cwd?: string
  projectionValues?: Record<string, unknown>
}

interface SessionDirectoryProjectionLike {
  values?: Record<string, unknown>
}

interface SessionsServiceLike {
  list?: {
    getSnapshot?: () => {
      byId?: Record<string, SessionSummaryLike | undefined>
      projectionsBySession?: Record<string, SessionDirectoryProjectionLike | undefined>
    }
  }
  binding?: (sessionId: string) => {
    eventSource?: MemoryActivityEventFeed
  }
}

/** 本插件的类型依赖里没有会话/对话 UI 包，这里只声明用到的最小接口。 */
interface MemoryActivitySlots {
  inject(name: string, callback: () => () => void): () => void
  register(
    options: {
      name: string
      id: string
      order: number
      locale: string
      inject: (sessionId: string) => {
        t: (key: string) => string
        onOpen: (tab: TabId, key?: string) => void
        getEventFeed: () => MemoryActivityEventFeed | undefined
      }
    },
    component: typeof MemoryActivityCard,
  ): () => void
}

interface DynamicInjectContext {
  inject(names: readonly string[], callback: (child: Record<string, unknown>) => (() => void) | void): void
}

function normalizeWorkspaceRoot(root: string): string {
  return root.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

const zh: Record<string, string> = {
  title: 'Super柠檬',
  'footer.runningTitle': '正在运行',
  'footer.preview': '预览',
  'footer.worker': 'Worker',
  'footer.job': '脚本',
  'footer.elapsed': '已运行',
  'panel.aria': 'Super柠檬面板',
  'panel.subtitle': '记住重要的，托管重复的，定制真正替你工作的智能体。',
  'panel.switchWorkspace': '切换工作区',
  'panel.workspaceFallback': '工作区',
  'panel.noWorkspaceOptions': '没有可切换的工作区',
  'panel.noMemoryRoot': '无记忆库',
  'panel.workspaceEmpty': '记忆库为空',
  'panel.emptyWorkspaceTitle': '这个工作区还没有记忆文件',
  'panel.emptyWorkspaceHint': '换一个有记忆的工作区看看。',
  'panel.emptyWorkspaceSwitch': '切换工作区',
  'panel.workspaceDisabled': '已停用',
  'panel.workspaceUnconfigured': '未启用',
  'panel.workspaceUnavailable': '工作区不可用',
  'panel.workspaceEnableAction': '启用 Super Lemon',
  'panel.workspaceDisableAction': '停用 Super Lemon',
  'panel.workspaceActivationFailed': '切换失败，请检查工作区目录和设置文件权限。',
  'panel.workspaceScopeHint': '这里只决定面板查看和操作的工作区；对话中的记忆始终自动跟随各自所属的工作区。',
  'panel.workspaceToggleHint': '右侧开关控制 Super Lemon 是否在该工作区启用；关闭会停止其中的任务并保留已有数据。',
  'panel.openWorkspaceMenu': '打开工作区菜单',
  'panel.workspaceInactive.disabled.title': '这个工作区已停用 Super Lemon',
  'panel.workspaceInactive.disabled.hint': '已有数据和任务配置都保留。停用期间不会提供记忆工具、注入记忆或运行任务；可在顶部工作区菜单或设置 →「工作区」中重新启用。',
  'panel.workspaceInactive.unconfigured.title': '尚未在这个工作区启用 Super Lemon',
  'panel.workspaceInactive.unconfigured.hint': '新打开的工作区默认不启用。可在顶部工作区菜单或设置 →「工作区」中开启；开启后才会在这里创建记忆库、提供记忆工具并托管任务。',
  'panel.workspaceUnavailableTitle': '这个工作区当前不可用',
  'panel.workspaceUnavailableHint': '无法读取工作区状态。请检查工作区目录和设置文件；可在顶部工作区菜单或设置 →「工作区」中查看各工作区状态。',
  'panel.workspaceLoading': '正在读取…',
  'panel.workspaceCountsUnknown': '数量未知',
  'panel.workspaceCountsFailed': '数量读取失败',
  'panel.workspaceCounts':
    '记录 {records} · 知识 {knowledge} · 经验 {experience} · 事件流 {openLoops} · 用户 {userCognition}',
  'tabs.facts': '记录',
  'tabs.openLoops': '事件流',
  'tabs.knowledge': '知识',
  'tabs.experience': '经验',
  'tabs.userCognition': '用户认知',
  'tabs.scripts': '脚本任务',
  ...openLoopsZh,
  ...modulesZh,
  ...settingsZh,
  ...watchdogZh,
  ...workerZh,
  ...scheduleZh,
  ...relationZh,
  ...triggerZh,
  ...tokenDebugZh,
  ...memoryActivityZh,
}

const en: Record<string, string> = {
  title: 'Super Lemon',
  'footer.runningTitle': 'Running',
  'footer.preview': 'Preview',
  'footer.worker': 'Worker',
  'footer.job': 'Jobs',
  'footer.elapsed': 'Elapsed',
  'panel.aria': 'Super Lemon modules',
  'panel.subtitle': 'Remember what matters, delegate repeatable work to Jobs, and tailor Workers that think and deliver for you.',
  'panel.switchWorkspace': 'Switch workspace',
  'panel.workspaceFallback': 'Workspace',
  'panel.noWorkspaceOptions': 'No workspace to switch',
  'panel.noMemoryRoot': 'No memory library',
  'panel.workspaceEmpty': 'Memory library is empty',
  'panel.emptyWorkspaceTitle': 'This workspace has no memory files yet',
  'panel.emptyWorkspaceHint': 'Try a workspace that already has memory files.',
  'panel.emptyWorkspaceSwitch': 'Switch workspace',
  'panel.workspaceDisabled': 'Disabled',
  'panel.workspaceUnconfigured': 'Not enabled',
  'panel.workspaceUnavailable': 'Workspace unavailable',
  'panel.workspaceEnableAction': 'Enable Super Lemon',
  'panel.workspaceDisableAction': 'Disable Super Lemon',
  'panel.workspaceActivationFailed': 'Could not switch this workspace. Check its directory and settings-file permissions.',
  'panel.workspaceScopeHint': 'This selector only changes which workspace the panel views and edits. Conversations always use the memory of their own workspace automatically.',
  'panel.workspaceToggleHint': 'The switches on the right control whether Super Lemon is enabled in each workspace. Turning one off stops its tasks and keeps existing data.',
  'panel.openWorkspaceMenu': 'Open workspace menu',
  'panel.workspaceInactive.disabled.title': 'Super Lemon is turned off in this workspace',
  'panel.workspaceInactive.disabled.hint': 'Your data and task setup is kept. No memory tools, injection, or tasks run while it is off; re-enable it from the workspace menu at the top or Settings → Workspace.',
  'panel.workspaceInactive.unconfigured.title': 'Super Lemon is not enabled in this workspace yet',
  'panel.workspaceInactive.unconfigured.hint': 'Newly opened workspaces start off. Turn it on from the workspace menu at the top or Settings → Workspace to create the memory store and enable memory tools and tasks here.',
  'panel.workspaceUnavailableTitle': 'This workspace is currently unavailable',
  'panel.workspaceUnavailableHint': 'Workspace status cannot be read. Check the workspace directory and settings file; the workspace menu at the top or Settings → Workspace shows each workspace’s status.',
  'panel.workspaceLoading': 'Reading…',
  'panel.workspaceCountsUnknown': 'Counts unavailable',
  'panel.workspaceCountsFailed': 'Could not read counts',
  'panel.workspaceCounts':
    'Records {records} · Knowledge {knowledge} · Experience {experience} · Open loops {openLoops} · User {userCognition}',
  'tabs.facts': 'Records',
  'tabs.openLoops': 'Open loops',
  'tabs.knowledge': 'Knowledge',
  'tabs.experience': 'Experience',
  'tabs.userCognition': 'User model',
  ...openLoopsEn,
  ...modulesEn,
  ...settingsEn,
  ...watchdogEn,
  ...workerEn,
  ...scheduleEn,
  ...relationEn,
  ...triggerEn,
  ...tokenDebugEn,
  ...memoryActivityEn,
}

/** 侧边栏图标：Super柠檬。 */
function SuperLemonIcon({ size }: { size?: number }) {
  return <Citrus size={typeof size === 'number' && size > 0 ? size : 16} strokeWidth={1.7} aria-hidden="true" />
}

/** 本插件依赖的客户端服务。 */
export const inject = ['slots', 'locale', 'remote']

/** 插件主函数。 */
export function apply(ctx: Context): void {
  // 挂载 dsh-superlemon 的 Remote 命名空间（lemonMemory + lemonWatchdog + lemonWorker
  // 合并成同一份 contribution：Typert 以 package 为注册粒度，一个包只能注册一次）。
  // $mount 会先整体校验所有 descriptor；任何一个非法都会拒绝整个 contribution，
  // 所以新增 wire 方法时要避开 RemoteNamespaceService 的保留名（如 remove）。
  ctx.effect(() => {
    let stopped = false
    let dispose: (() => Promise<void>) | undefined
    void ctx.remote.$mount(LEMON_REMOTE_CONTRIBUTION).then((fn) => {
      if (stopped) {
        void fn()
        return
      }
      dispose = fn
    }).catch((error: unknown) => {
      console.error('[dsh-superlemon] 挂载 Remote 命名空间失败', error)
    })
    return () => {
      stopped = true
      void dispose?.()
    }
  }, 'dsh-superlemon: remote namespaces')
  // 面板样式：插件卸载时自动移除；data-plugin 也让宿主能统一清理。
  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.plugin = 'dsh-superlemon'
    style.textContent = `${panelCss}\n${mosaicCss}\n${workerCss}\n${scheduleCss}\n${relationCss}\n${tipCss}\n${tokenDebugCss}\n${memoryActivityCss}`
    document.head.appendChild(style)
    return () => style.remove()
  }, 'dsh-superlemon: styles')

  // 字典注册；disposer 由 ctx.effect 持有，插件卸载时自动清理。
  ctx.effect(() => {
    const disposeZh = ctx.locale.register(NS, 'zh', zh)
    const disposeEn = ctx.locale.register(NS, 'en', en)
    return () => {
      disposeZh()
      disposeEn()
    }
  }, 'dsh-superlemon: dictionaries')

  // 侧边栏入口：标签由侧边栏在宽展开时渲染，图标由本组件渲染。
  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register(
      {
        name: 'sidebar.panellist',
        id: PANEL_KEY,
        order: 40,
        label: () => ctx.locale.bind(NS)('title'),
      },
      SuperLemonIcon,
    ),
  )

  // Remote 命名空间是 $mount 动态创建的。直接拿 apply 的 ctx 访问会报
  // "cannot get property remote.lemonMemory without inject"；这里用动态
  // inject 等命名空间就绪，再拿一个带注入的 child ctx。
  let memoryCtx: Context | undefined
  ctx.inject(['remote', 'remote:lemonMemory'], (child) => {
    memoryCtx = child
    return () => {
      memoryCtx = undefined
    }
  })

  let watchdogCtx: Context | undefined
  ctx.inject(['remote', 'remote:lemonWatchdog'], (child) => {
    watchdogCtx = child
    return () => {
      watchdogCtx = undefined
    }
  })

  let workerCtx: Context | undefined
  ctx.inject(['remote', 'remote:lemonWorker'], (child) => {
    workerCtx = child
    return () => {
      workerCtx = undefined
    }
  })

  // 宿主桌面文件能力：没有安装/启用打开文件能力时不调用，按钮自动隐藏。
  let desktopCtx: Context | undefined
  ctx.inject(['remote', 'remote:desktopFiles'], (child) => {
    desktopCtx = child
    return () => {
      desktopCtx = undefined
    }
  })

  // 点击侧边栏入口会执行 layout.selectPanel(PANEL_KEY)，
  // 所以必须同时注册同名 main 面板。
  const memory = createLemonMemoryClient(() => memoryCtx?.remote.lemonMemory)
  const watchdog = createWatchdogClient(() => watchdogCtx?.remote.lemonWatchdog)
  const worker = createWorkerClient(() => workerCtx?.remote.lemonWorker)
  const desktopFiles = createDesktopFilesClient(() =>
    (desktopCtx as unknown as { remote?: { desktopFiles?: DesktopFilesRemote } } | undefined)?.remote
      ?.desktopFiles,
  )
  const modelCatalog = createDshModelCatalogClient(() => memory.modelCatalog())
  // 设置里的 showTokenDebug 决定聊天入口是否注册；先读一次。
  // 之后设置页的读取/保存都会通过 client 同步到 visibility store。
  ctx.inject(['remote:lemonMemory'], () => {
    void memory.getSettings().catch(() => {})
  })
  // 运行状态点击：打开 Super柠檬主面板，并切到对应 tab。
  // 面板尚未挂载时，requestPanelTab 会先把 tab 写进 localStorage；
  // 已挂载时通过窗口事件立即切换。
  // layout 是另一个服务，必须通过 inject 取，不能在根 ctx 上直接读。
  let layout: ILayout | undefined
  ctx.inject(['layout'], (child) => {
    layout = (child as unknown as { layout: ILayout }).layout
    return () => {
      layout = undefined
    }
  })

  // 当前会话所属工作区：点击对话里的记忆条目时，先问宿主该会话归属哪个工作区目录；
  // cwd 只作为旧宿主或会话没有归属时的回退，避免面板切错工作区。
  let sessions: SessionsServiceLike | undefined
  const dynamicCtx = ctx as unknown as DynamicInjectContext
  dynamicCtx.inject(['sessions'], (child) => {
    sessions = (child as unknown as { sessions?: SessionsServiceLike }).sessions
    return () => {
      sessions = undefined
    }
  })

  const sessionCwd = (sessionId: string): string | undefined => {
    try {
      const state = sessions?.list?.getSnapshot?.()
      const projected =
        state?.projectionsBySession?.[sessionId]?.values?.workingDirectory ??
        state?.byId?.[sessionId]?.projectionValues?.workingDirectory
      if (typeof projected === 'string' && projected !== '') return projected
      return state?.byId?.[sessionId]?.cwd
    } catch {
      return undefined
    }
  }

  const resolveWorkspaceForSession = async (
    sessionId: string,
  ): Promise<{ id: string; title?: string } | undefined> => {
    try {
      const resolved = await memory.workspaceForSession(sessionId)
      if (resolved.status === 'resolved' && resolved.workspace !== null) {
        return { id: resolved.workspace.id, title: resolved.workspace.title }
      }
      // 会话有工作区归属但主目录不可用：不能退回 cwd 猜一个可能不同的空间。
      if (resolved.status === 'unavailable') return undefined
    } catch {
      // 旧宿主没有这个远程方法时继续用 cwd 匹配。
    }
    const cwd = sessionCwd(sessionId)
    if (cwd === undefined) return undefined
    const wanted = normalizeWorkspaceRoot(cwd)
    try {
      const overviews = await memory.workspaces()
      let found = overviews.find((item) => normalizeWorkspaceRoot(item.workspace.root) === wanted)
      if (found === undefined) {
        const candidates = overviews.filter((item) => {
          const root = normalizeWorkspaceRoot(item.workspace.root)
          return root !== '' && (wanted === root || wanted.startsWith(`${root}/`))
        })
        candidates.sort(
          (left, right) => right.workspace.root.length - left.workspace.root.length,
        )
        found = candidates[0]
      }
      if (found === undefined) return undefined
      return { id: found.workspace.id, title: found.workspace.title }
    } catch {
      return undefined
    }
  }

  let memoryOpenRequest = 0
  const revealPanel = (): void => {
    try {
      layout?.selectPanel(PANEL_KEY as unknown as MainPanelId)
    } catch {
      // 主面板还没注册时只切 tab 存储，下一次进入面板会恢复。
    }
  }
  const openMemoryTarget = (sessionId: string, tab: TabId, key?: string): void => {
    const requestId = ++memoryOpenRequest
    if (key === undefined) {
      revealPanel()
      requestPanelTab(tab)
      return
    }
    void resolveWorkspaceForSession(sessionId).then((workspace) => {
      if (requestId !== memoryOpenRequest) return
      revealPanel()
      requestPanelTab(tab, key, workspace)
    })
  }

  const openPanelTab = (tab: 'workers' | 'script-tasks'): void => {
    try {
      layout?.selectPanel(PANEL_KEY as unknown as MainPanelId)
    } catch {
      // 主面板还没注册时只切 tab 存储，下一次进入面板会恢复。
    }
    requestPanelTab(tab)
  }

  const memoryEventFeed = (sessionId: string): MemoryActivityEventFeed | undefined => {
    try {
      return sessions?.binding?.(sessionId)?.eventSource
    } catch {
      return undefined
    }
  }

  // 左下角运行状态：叠在设置项上方；没有运行时组件自己不渲染。
  ctx.slots.inject('sidebar.footer.action', () =>
    ctx.slots.register(
      {
        name: 'sidebar.footer.action',
        id: 'lemon-activity',
        order: 5,
        locale: NS,
        label: () => ctx.locale.bind(NS)('footer.runningTitle'),
        inject: () => ({ t: ctx.locale.bind(NS), worker, watchdog, onOpen: openPanelTab }),
      },
      WorkerActivity,
    ),
  )

  // 对话检索卡：读用户消息 source 上落盘的检索摘要；历史消息也能保留。
  ctx.slots.inject('conversation.chat.user.before', () =>
    ctx.slots.register(
      {
        name: 'conversation.chat.user.before',
        id: 'lemon-retrieval-user-card',
        order: 40,
        locale: NS,
        select: () => ({}),
      },
      (props: { source?: unknown }) => createElement(RetrievalUserCard, { source: props.source }),
    ),
  )

  // 对话尾部：本轮 Agent 查看/更新了哪些记忆条目，点击跳转到面板并高亮。
  const memoryActivitySlots = ctx.slots as unknown as MemoryActivitySlots
  memoryActivitySlots.inject('conversation.chat.turnTail', () =>
    memoryActivitySlots.register(
      {
        name: 'conversation.chat.turnTail',
        id: 'lemon-memory-activity',
        order: 30,
        locale: NS,
        inject: (sessionId) => ({
          t: ctx.locale.bind(NS),
          onOpen: (tab, key) => openMemoryTarget(sessionId, tab, key),
          getEventFeed: () => memoryEventFeed(sessionId),
        }),
      },
      MemoryActivityCard,
    ),
  )

  ctx.slots.inject('main', () =>
    ctx.slots.register(
      {
        name: 'main',
        key: PANEL_KEY,
        inject: () => ({ t: ctx.locale.bind(NS), memory, watchdog, worker, modelCatalog, desktopFiles }),
      },
      MemoryPanel,
    ),
  )

  // 聊天视图 header 的「分词检索」tab：排在 Chat 之后、Trajectory 之前。
  // 设置里的 showTokenDebug 关闭时不注册，避免 tab 仍然占位。
  const conversationViews = ctx.slots as unknown as ConversationViewSlots
  ctx.slots.inject('conversation.view', () => {
    let registered = false
    let dispose: (() => void) | undefined

    const sync = (): void => {
      const visible = isTokenDebugVisible()
      if (visible === registered) return
      if (visible) {
        dispose = conversationViews.register(
          {
            name: 'conversation.view',
            id: 'lemon-token-debug',
            order: 5,
            locale: NS,
            label: () => ctx.locale.bind(NS)('view.tokenDebug'),
            inject: () => ({ memory, t: ctx.locale.bind(NS) }),
          },
          TokenDebugView,
        )
        registered = true
      } else {
        dispose?.()
        dispose = undefined
        registered = false
      }
    }

    sync()
    const unsubscribe = subscribeTokenDebugVisible(sync)
    return () => {
      unsubscribe()
      dispose?.()
      dispose = undefined
      registered = false
    }
  })
}
