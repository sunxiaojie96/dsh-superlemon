/**
 * 编辑草稿的工具：从 WorkerView 取初始草稿，以及判断草稿是否有改动。
 *
 * 草稿和宿主返回的 WorkerRow 分开维护，保存时只提交差异无关的整份 patch；
 * 判断 dirty 用逐字段比较，避免 JSON 序列化在字段顺序变化时误报。
 */

import type { WorkerConfigDraft, WorkerView } from './types.ts'

export function workerDraftOf(worker: WorkerView): WorkerConfigDraft {
  return {
    avatar: worker.avatar,
    description: worker.description,
    enabled: worker.enabled,
    timeoutMinutes: worker.timeoutMinutes,
    maxRunsPerDay: worker.maxRunsPerDay,
    conversation: {
      reuse: worker.conversation.reuse,
      maxAgeHours: worker.conversation.maxAgeHours,
      maxRuns: worker.conversation.maxRuns,
      onFailure: worker.conversation.onFailure,
    },
    space: worker.space,
    sessionWorkspace: worker.sessionWorkspace,
    sessionWorkspaceName: worker.sessionWorkspaceName,
    memory: worker.memory,
    permission: worker.permission,
    model: worker.model,
    agentPreset: worker.agentPreset,
  }
}

function sameModel(a: WorkerConfigDraft['model'], b: WorkerConfigDraft['model']): boolean {
  if (a === null || b === null) return a === b
  return a.provider === b.provider && a.model === b.model
}

export function draftEquals(a: WorkerConfigDraft, b: WorkerConfigDraft): boolean {
  return a.avatar === b.avatar
    && a.description === b.description
    && a.enabled === b.enabled
    && a.timeoutMinutes === b.timeoutMinutes
    && a.maxRunsPerDay === b.maxRunsPerDay
    && a.conversation.reuse === b.conversation.reuse
    && a.conversation.maxAgeHours === b.conversation.maxAgeHours
    && a.conversation.maxRuns === b.conversation.maxRuns
    && a.conversation.onFailure === b.conversation.onFailure
    && a.space === b.space
    && a.sessionWorkspace === b.sessionWorkspace
    && a.sessionWorkspaceName === b.sessionWorkspaceName
    && a.memory === b.memory
    && a.permission === b.permission
    && sameModel(a.model, b.model)
    && a.agentPreset === b.agentPreset
}
