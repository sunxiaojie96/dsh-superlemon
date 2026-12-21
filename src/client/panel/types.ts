/** 面板共享类型。 */

/** 顶层模块 id。 */
export type TabId =
  | 'facts'
  | 'open-loops'
  | 'knowledge'
  | 'experience'
  | 'user-cognition'
  | 'script-tasks'
  | 'workers'
  | 'schedule'
  | 'relation'

import type { WatchdogClient } from '../data/lemon-watchdog-client.ts'
import type { WorkerClient } from '../data/lemon-worker-client.ts'
import type { DshModelCatalogClient } from '../data/dsh-model-catalog.ts'
import type { DesktopFilesClient } from '../data/desktop-files-client.ts'

/** 一次带高亮的跳转聚焦请求；tick 让重复点击同一个目标也能重新触发。 */
export interface PanelFocus {
  key: string
  tick: number
}

/** 各模块组件统一接收的文案函数；脚本任务用 watchdog 客户端，Worker 用真实 Worker 客户端。 */
export interface SectionProps {
  t: (key: string) => string
  watchdog?: WatchdogClient
  worker?: WorkerClient
  /** DSH 模型目录读取器（Worker 编辑器用）；其它模块忽略。 */
  modelCatalog?: DshModelCatalogClient
  /** 宿主桌面文件打开能力；未启用时 Worker 交付物不显示打开按钮。 */
  desktopFiles?: DesktopFilesClient | undefined
  /** 面板当前选中的工作区根目录；脚本任务和 Worker 用它过滤列表。 */
  workspaceRoot?: string | undefined
  /**
   * 该模块是否是当前可见的顶层 tab。
   *
   * tab 面板常驻挂载，切换只改 hidden；跳转高亮要在这里变成 false 时清掉，
   * 否则 display:none 取消动画后，切回来浏览器会把残留动画从头再放一遍。
   */
  active?: boolean | undefined
  /** 面板跳转带来的聚焦目标；模块加载数据后定位并高亮对应条目。 */
  focus?: PanelFocus | null | undefined
}
