/** Super柠檬面板外壳：顶层 tab + 当前模块内容；设置页占据内容区。 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import { Citrus } from 'lucide-react'
import type { LemonMemoryCatalog } from '../../shared/memory.ts'
import type { LemonMemoryClient } from '../data/lemon-memory-client.ts'
import type { WatchdogClient } from '../data/lemon-watchdog-client.ts'
import type { WorkerClient } from '../data/lemon-worker-client.ts'
import type { DshModelCatalogClient } from '../data/dsh-model-catalog.ts'
import type { DesktopFilesClient } from '../data/desktop-files-client.ts'
import { MemoryDataProvider, useMemoryData } from './data/MemoryDataProvider.tsx'
import { NoticeHost } from '../ui/NoticeHost.tsx'
import { ModuleHeader } from './components/ModuleHeader.tsx'
import { WorkspaceEmptyState } from './components/WorkspaceEmptyState.tsx'
import { WorkspacePicker } from './components/WorkspacePicker.tsx'
import { SettingsView } from './settings/ui/SettingsView.tsx'
import { MEMORY_TABS } from './tabs.ts'
import type { TabId } from './types.ts'
import {
  OPEN_TAB_EVENT,
  TAB_STORAGE_KEY,
  consumePanelFocusRequest,
  type OpenTabDetail,
  type PanelFocusRequest,
} from './open-tab.ts'

const WORKSPACE_STORAGE_KEY = 'dsh-superlemon.memory.workspace'

interface WorkspaceChoice {
  id: string
  title?: string
}

function readStoredWorkspace(): WorkspaceChoice | undefined {
  try {
    const id = globalThis.localStorage?.getItem(WORKSPACE_STORAGE_KEY)
    return id ? { id } : undefined
  } catch {
    return undefined
  }
}

/** 恢复上次打开的模块；存储缺失、不可用或模块已下线时回退到第一个 tab。 */
function readStoredTab(): TabId {
  const fallback = MEMORY_TABS[0]?.id ?? 'facts'
  try {
    const id = globalThis.localStorage?.getItem(TAB_STORAGE_KEY)
    return MEMORY_TABS.some((tab) => tab.id === id) ? (id as TabId) : fallback
  } catch {
    return fallback
  }
}

function storeTab(id: TabId): void {
  try {
    globalThis.localStorage?.setItem(TAB_STORAGE_KEY, id)
  } catch {
    // 隐私模式或 localStorage 不可用时只保留本次会话内的选择。
  }
}

function memoryFileCount(catalog: LemonMemoryCatalog): number {
  return (
    catalog.modules.records.length +
    catalog.modules.knowledge.length +
    catalog.modules.experience.length +
    catalog.modules.openLoops.length +
    catalog.modules.userCognition.length
  )
}

/** 工作区没有任何记忆文件时，用统一空态替换当前记忆 tab 的内容。 */
function WorkspaceEmptyGate({
  t,
  onSwitch,
  children,
}: {
  t: (key: string) => string
  onSwitch: () => void
  children: ReactNode
}) {
  const { catalog, loading, error } = useMemoryData()
  if (loading || error || !catalog) return <>{children}</>
  const { status } = catalog
  const empty = status.memoryRoot === null || memoryFileCount(catalog) === 0
  if (!empty) return <>{children}</>
  const activation = status.activation ?? (status.memoryRoot === null ? 'unconfigured' : 'enabled')
  return (
    <WorkspaceEmptyState
      t={t}
      onSwitch={onSwitch}
      activation={activation}
      diagnostic={status.diagnostic}
    />
  )
}

/** 把当前工作区根目录传给模块；脚本任务和 Worker 用它做过滤。 */
function WorkspaceScope({
  children,
}: {
  children: (workspaceRoot: string | undefined) => ReactNode
}) {
  const { catalog } = useMemoryData()
  return <>{children(catalog?.status.workspace?.root)}</>
}

interface MemoryPanelProps {
  t: (key: string) => string
  memory: LemonMemoryClient
  watchdog: WatchdogClient
  worker: WorkerClient
  modelCatalog: DshModelCatalogClient
  desktopFiles: DesktopFilesClient
}

export function MemoryPanel({ t, memory, watchdog, worker, modelCatalog, desktopFiles }: MemoryPanelProps) {
  const [active, setActive] = useState<TabId>(readStoredTab)
  const [view, setView] = useState<'tabs' | 'settings'>('tabs')
  const [workspace, setWorkspace] = useState<WorkspaceChoice | undefined>(readStoredWorkspace)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [focus, setFocus] = useState<{ tab: TabId; key: string; tick: number } | null>(null)
  const focusTick = useRef(0)
  const focusRef = useRef<{ tab: TabId; key: string } | null>(null)

  const workspaceKey = workspace?.id ?? 'default'
  const scopedMemory = useMemo(
    () => memory.withWorkspace(workspace?.id),
    [memory, workspace?.id],
  )

  const clearFocus = useCallback((): void => {
    focusRef.current = null
    setFocus(null)
  }, [])

  const chooseWorkspace = useCallback(
    (id: string, title: string): void => {
      setWorkspace({ id, title })
      clearFocus()
      try {
        globalThis.localStorage?.setItem(WORKSPACE_STORAGE_KEY, id)
      } catch {
        // 隐私模式或 localStorage 不可用时只保留本次会话内的选择。
      }
    },
    [clearFocus],
  )

  const applyFocus = useCallback(
    (tab: TabId, request: PanelFocusRequest): void => {
      setView('tabs')
      setActive(tab)
      storeTab(tab)
      if (request.workspace !== undefined) {
        chooseWorkspace(request.workspace.id, request.workspace.title ?? request.workspace.id)
      }
      focusTick.current += 1
      focusRef.current = { tab, key: request.key }
      setFocus({ tab, key: request.key, tick: focusTick.current })
    },
    [chooseWorkspace],
  )

  useEffect(() => {
    const onOpenTab = (event: Event): void => {
      const detail = (event as CustomEvent<OpenTabDetail>).detail
      const tab = detail?.tab
      if (!tab || !MEMORY_TABS.some((item) => item.id === tab)) return
      setView('tabs')
      setActive(tab)
      storeTab(tab)
      window.requestAnimationFrame(() => document.getElementById(`dmp-tab-${tab}`)?.focus())
      if (detail.focus === undefined) {
        clearFocus()
        return
      }
      const pending = consumePanelFocusRequest(tab)
      const request: PanelFocusRequest =
        pending ??
        {
          key: detail.focus,
          ...(detail.workspace === undefined ? {} : { workspace: detail.workspace }),
        }
      // 面板懒挂载时 mount 侧已经消费过同一个请求；重复应用只会刷新一次高亮，不会丢目标。
      if (focusRef.current?.tab === tab && focusRef.current.key === request.key && pending === null) return
      applyFocus(tab, request)
    }
    window.addEventListener(OPEN_TAB_EVENT, onOpenTab)
    return () => window.removeEventListener(OPEN_TAB_EVENT, onOpenTab)
  }, [applyFocus, clearFocus])

  // 面板是懒挂载时，事件可能在挂载前就派发完了；挂载后补一次挂起的请求。
  useEffect(() => {
    const request = consumePanelFocusRequest(active)
    if (request !== null) applyFocus(active, request)
    // 只在首次挂载恢复一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const activate = (id: TabId): void => {
    setActive(id)
    clearFocus()
    storeTab(id)
    document.getElementById(`dmp-tab-${id}`)?.focus()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const index = MEMORY_TABS.findIndex((tab) => tab.id === active)
    if (index < 0) return

    let next = -1
    if (event.key === 'ArrowRight') next = (index + 1) % MEMORY_TABS.length
    else if (event.key === 'ArrowLeft') next = (index - 1 + MEMORY_TABS.length) % MEMORY_TABS.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = MEMORY_TABS.length - 1
    if (next < 0) return

    event.preventDefault()
    const target = MEMORY_TABS[next]
    if (target) activate(target.id)
  }

  return (
    <div className="dmp-panel">
      <NoticeHost />
      <MemoryDataProvider key={workspaceKey} client={scopedMemory}>
        <ModuleHeader
          icon={Citrus}
          title={t('title')}
          subtitle={t('panel.subtitle')}
          t={t}
          onSettings={() => {
            setPickerOpen(false)
            setView('settings')
          }}
          workspacePicker={
            view === 'tabs' ? (
              <WorkspacePicker
                t={t}
                memory={memory}
                workspaceId={workspace?.id}
                workspaceTitle={workspace?.title}
                onChange={chooseWorkspace}
                open={pickerOpen}
                onOpenChange={setPickerOpen}
              />
            ) : undefined
          }
        />

        {view === 'settings' ? (
          <SettingsView
            memory={memory}
            t={t}
            modelCatalog={modelCatalog}
            workspaceId={workspace?.id}
            workspaceTitle={workspace?.title}
            onWorkspaceChange={chooseWorkspace}
            onBack={() => setView('tabs')}
          />
        ) : (
          <>
            <div
              className="dmp-tabs"
              role="tablist"
              aria-label={t('panel.aria')}
              onKeyDown={onKeyDown}
            >
              {MEMORY_TABS.map((tab) => {
                const selected = tab.id === active
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    id={`dmp-tab-${tab.id}`}
                    className={selected ? 'dmp-tab is-active' : 'dmp-tab'}
                    aria-selected={selected}
                    aria-controls={`dmp-tabpanel-${tab.id}`}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => activate(tab.id)}
                  >
                    <tab.Icon size={15} strokeWidth={1.8} aria-hidden="true" />
                    <span>{t(tab.labelKey)}</span>
                  </button>
                )
              })}
            </div>

            {MEMORY_TABS.map((tab) => {
              const Section = tab.Component
              const selected = tab.id === active
              const focusForTab =
                selected && focus !== null && focus.tab === tab.id
                  ? { key: focus.key, tick: focus.tick }
                  : null
              const content = (
                <WorkspaceScope>
                  {(workspaceRoot) => (
                    <Section
                      t={t}
                      watchdog={watchdog}
                      worker={worker}
                      modelCatalog={modelCatalog}
                      desktopFiles={desktopFiles}
                      workspaceRoot={workspaceRoot}
                      active={selected}
                      focus={focusForTab}
                    />
                  )}
                </WorkspaceScope>
              )
              return (
                <div
                  key={tab.workspaceScoped ? `${tab.id}:${workspaceKey}` : tab.id}
                  className="dmp-tab-content"
                  role="tabpanel"
                  id={`dmp-tabpanel-${tab.id}`}
                  aria-labelledby={`dmp-tab-${tab.id}`}
                  hidden={!selected}
                >
                  {tab.workspaceScoped ? (
                    <WorkspaceEmptyGate
                      t={t}
                      onSwitch={() => setPickerOpen(true)}
                    >
                      {content}
                    </WorkspaceEmptyGate>
                  ) : (
                    content
                  )}
                </div>
              )
            })}
          </>
        )}
      </MemoryDataProvider>
    </div>
  )
}
