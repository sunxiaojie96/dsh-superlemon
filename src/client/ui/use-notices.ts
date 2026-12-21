import { useSyncExternalStore } from 'react'

import { getNotices, subscribeNotices } from './notify.ts'

/** 订阅插件级轻提示队列。 */
export function useNotices() {
  return useSyncExternalStore(subscribeNotices, getNotices, getNotices)
}
