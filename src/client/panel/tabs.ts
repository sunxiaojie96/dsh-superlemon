/** 顶层 tab 注册表：每个模块一个独立组件，互不耦合。 */

import type { ComponentType } from 'react'
import { BookOpen, Bot, Brain, CalendarRange, Lightbulb, Network, Repeat2, Terminal, UserRound } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { SectionProps, TabId } from './types.ts'
import { FactsSection } from './sections/facts.tsx'
import { OpenLoopsSection } from './sections/openLoops.tsx'
import { KnowledgeSection } from './sections/knowledge.tsx'
import { ExperienceSection } from './sections/experience.tsx'
import { UserCognitionSection } from './sections/userCognition.tsx'
import { WatchdogSection } from './watchdog/WatchdogSection.tsx'
import { WorkerSection } from './worker/WorkerSection.tsx'
import { ScheduleSection } from './schedule/ScheduleSection.tsx'
import { RelationSection } from './relation/RelationSection.tsx'

export interface MemoryTab {
  id: TabId
  labelKey: string
  Icon: LucideIcon
  Component: ComponentType<SectionProps>
  /** 内容跟随面板选择的工作区；脚本任务与 Worker 也按工作区过滤。 */
  workspaceScoped?: boolean
}

export const MEMORY_TABS: readonly MemoryTab[] = [
  {
    id: 'open-loops',
    labelKey: 'tabs.openLoops',
    Icon: Repeat2,
    Component: OpenLoopsSection,
    workspaceScoped: true,
  },
  {
    id: 'knowledge',
    labelKey: 'tabs.knowledge',
    Icon: BookOpen,
    Component: KnowledgeSection,
    workspaceScoped: true,
  },
  {
    id: 'experience',
    labelKey: 'tabs.experience',
    Icon: Lightbulb,
    Component: ExperienceSection,
    workspaceScoped: true,
  },
  {
    id: 'user-cognition',
    labelKey: 'tabs.userCognition',
    Icon: UserRound,
    Component: UserCognitionSection,
    workspaceScoped: true,
  },
  {
    id: 'facts',
    labelKey: 'tabs.facts',
    Icon: Brain,
    Component: FactsSection,
    workspaceScoped: true,
  },
  { id: 'script-tasks', labelKey: 'tabs.scripts', Icon: Terminal, Component: WatchdogSection },
  { id: 'workers', labelKey: 'tabs.workers', Icon: Bot, Component: WorkerSection },
  { id: 'schedule', labelKey: 'tabs.schedule', Icon: CalendarRange, Component: ScheduleSection },
  { id: 'relation', labelKey: 'tabs.relation', Icon: Network, Component: RelationSection },
]
