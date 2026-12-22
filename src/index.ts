/**
 * dsh-superlemon · 宿主半边。
 *
 * 注册 LemonMemory 服务、系统提示词段落和 agent 工具。
 * 服务方法通过 Typert Remote 暴露为 `ctx.remote.lemonMemory`。
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'

import { readContextSettings, type ContextConfig } from './host/config.ts'
import { registerMemoryContext } from './host/agent/context.ts'
import { registerWorkspaceToolGate } from './host/agent/tool-activation.ts'
import { registerMemoryPrompt } from './host/agent/prompt.ts'
import { registerMemoryTools } from './host/agent/tools.ts'
import { LemonMemoryService } from './host/lemon-memory-service.ts'
import { normalizeMemoryDir } from './host/memory/layout.ts'
import { registerBundledSkills } from './host/skills.ts'
import { registerWatchdog } from './host/watchdog/register.ts'
import type { WatchdogPluginConfig } from './host/watchdog/daemon/scheduler.ts'
import { registerWorkers } from './host/worker/register.ts'
import type { WorkerPluginConfig } from './host/worker/service.ts'
import { registerWorkspaceActivationReconcile } from './host/workspace-reconcile.ts'
import {
  MEMORY_TOOL_MODES,
  RETRIEVAL_MODES,
  type MemoryToolMode,
} from './shared/settings.ts'

export const Config = z.object({
  memoryDir: z.string().default('.lemon'),
  toolsMode: z.union([...MEMORY_TOOL_MODES]).default('full'),
  context: z.object({
    enabled: z.boolean().default(true).volatile(),
    brief: z.boolean().default(true).volatile(),
    related: z.boolean().default(false).volatile(),
    layers: z.object({
      user: z.boolean().default(true).volatile(),
      loops: z.boolean().default(true).volatile(),
      knowledge: z.boolean().default(true).volatile(),
      records: z.boolean().default(true).volatile(),
    }),
    budget: z.number().min(500).max(20000).step(100).default(3000).volatile(),
    dedupeWindow: z.number().min(0).max(50).step(1).default(10).volatile(),
    showTokenDebug: z.boolean().default(false).volatile(),
    showMemoryActivity: z.boolean().default(true).volatile(),
    retrieval: z.object({
      mode: z.union([...RETRIEVAL_MODES]).default('lexical').volatile(),
      provider: z.string().default('').volatile(),
      model: z.string().default('').volatile(),
      reasoningEffort: z.string().default('off').volatile(),
      contextTurns: z.number().min(0).max(10).step(1).default(3).volatile(),
      timeoutSeconds: z.number().min(1).max(120).step(1).default(15).volatile(),
      maxContextChars: z.number().min(500).max(8000).step(100).default(2000).volatile(),
      maxKeywords: z.number().min(1).max(10).step(1).default(6).volatile(),
      showCard: z.boolean().default(false).volatile(),
    }),
  }),
  watchdog: z.object({
    enabled: z.boolean().default(true),
    maxConcurrent: z.number().min(1).max(8).default(2),
    minAvailableMb: z.number().min(0).max(16384).default(0),
  }).default({}),
  worker: z.object({
    enabled: z.boolean().default(true),
  }).default({}),
})

/** 由宿主在启用插件时调用。 */
export type LemonConfig = Schemastery.TypeT<typeof Config>

export function apply(ctx: Context, config: LemonConfig): void {
  const memoryDir = normalizeMemoryDir(config.memoryDir)
  const context = (): ReturnType<typeof readContextSettings> => readContextSettings(config.context)
  new LemonMemoryService(ctx, memoryDir, config.toolsMode, context)
  registerWorkspaceActivationReconcile(ctx, memoryDir)
  registerWorkspaceToolGate(ctx, memoryDir)
  if (config.toolsMode !== 'off') registerMemoryPrompt(ctx, memoryDir, config.toolsMode)
  registerMemoryTools(ctx, memoryDir, config.toolsMode)
  registerMemoryContext(ctx, undefined, memoryDir, context)
  registerBundledSkills(ctx)
  const watchdog = registerWatchdog(ctx, memoryDir, config.watchdog as WatchdogPluginConfig)
  registerWorkers(ctx, memoryDir, config.worker as WorkerPluginConfig, {
    // watchdog 停用/没起来时一律非 leader：两个宿主同时跑 worker 的代价
    // 是两次真实 agent 会话，宁可 worker 停摆等用户处理。
    isLeader: () => watchdog?.isSchedulerLeader() ?? false,
  })
}
