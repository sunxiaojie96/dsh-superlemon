/**
 * 用户认知的文件格式定义。
 *
 * 状态由目录表示，frontmatter 不存 status/confidence。
 * 这里只放纯数据：维度、队列、kind 的正文节；界面文案和排序不放在这里。
 */

export type UserStatus = 'hypothesis' | 'observed' | 'confirmed' | 'expired'

export type UserKind = 'fact' | 'rule' | 'pattern'

export type UserDimension =
  | 'capabilities'
  | 'preferences'
  | 'constraints'
  | 'behavior'
  | 'blind_spot'

export const USER_STATUSES: readonly UserStatus[] = [
  'hypothesis',
  'observed',
  'confirmed',
  'expired',
]

export const USER_KINDS: readonly UserKind[] = ['fact', 'rule', 'pattern']

export const USER_DIMENSIONS: readonly UserDimension[] = [
  'capabilities',
  'preferences',
  'constraints',
  'behavior',
  'blind_spot',
]

export const USER_DIMENSION_FOLDERS: Record<UserDimension, string> = {
  capabilities: 'Capabilities',
  preferences: 'Preferences',
  constraints: 'Constraints',
  behavior: 'Behavior',
  blind_spot: 'BlindSpot',
}

export const USER_QUEUE_FOLDERS: Record<Exclude<UserStatus, 'confirmed'>, string> = {
  hypothesis: 'Hypotheses',
  observed: 'Observed',
  expired: 'Expired',
}

export const USER_LOG_SECTION = '变更记录'
export const USER_SOURCE_SECTION = '来源'
export const USER_VERIFY_SECTION = '验证记录'

export const USER_SECTION_ORDER: Record<UserKind, readonly string[]> = {
  fact: ['说明', '来源', '变更记录'],
  rule: ['规则', '来源', '例外', '变更记录'],
  pattern: ['说明', '来源', '反证', '验证记录', '变更记录'],
}

export const USER_BASE_SECTIONS: Record<UserKind, readonly string[]> = {
  fact: ['说明', '来源'],
  rule: ['规则', '来源'],
  pattern: ['说明', '来源', '反证'],
}

export const USER_OPTIONAL_SECTIONS: Record<UserKind, readonly string[]> = {
  fact: [],
  rule: ['例外'],
  pattern: ['验证记录'],
}

export const USER_OBSERVED_AT = 3

export function isUserStatus(value: unknown): value is UserStatus {
  return typeof value === 'string' && (USER_STATUSES as readonly string[]).includes(value)
}

export function isUserKind(value: unknown): value is UserKind {
  return typeof value === 'string' && (USER_KINDS as readonly string[]).includes(value)
}

export function isUserDimension(value: unknown): value is UserDimension {
  return typeof value === 'string' && (USER_DIMENSIONS as readonly string[]).includes(value)
}
