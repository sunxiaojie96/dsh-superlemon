/**
 * 置顶字段的统一解析。
 *
 * 置顶理由必填且必须是单行；取消置顶时一并清掉理由。
 * 只改置顶不触发内容变更日志和更新时间，由各 Store 自行决定。
 */

import { FieldError, ValidationError } from './errors.ts'
import { requireText } from './validation.ts'

export interface PinState {
  pinned: boolean
  pinnedReason?: string
}

export interface PinPatch {
  pinned?: boolean
  pinnedReason?: string
}

export function resolvePin(current: PinState, patch: PinPatch): PinState {
  if (patch.pinned !== undefined && typeof patch.pinned !== 'boolean') {
    throw new ValidationError([new FieldError('pinned', '必须是 true 或 false')])
  }
  if (patch.pinned === false && patch.pinnedReason !== undefined) {
    throw new ValidationError([new FieldError('pinnedReason', '取消置顶时不要写理由')])
  }
  if (patch.pinned !== true && patch.pinnedReason !== undefined && !current.pinned) {
    throw new ValidationError([new FieldError('pinnedReason', '只有置顶时才能写理由')])
  }

  const pinned = patch.pinned ?? current.pinned
  if (!pinned) return { pinned: false }

  const reason = patch.pinnedReason ?? current.pinnedReason
  if (reason === undefined) {
    throw new ValidationError([new FieldError('pinnedReason', '置顶必须写理由')])
  }
  return { pinned: true, pinnedReason: requireText(reason, 'pinnedReason') }
}
