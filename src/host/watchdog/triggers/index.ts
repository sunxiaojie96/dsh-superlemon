/**
 * 兼容入口：具体解析在 `host/triggers/parse.ts`，通用状态原语在 `host/triggers/`。
 */

export {
  commitTriggerState,
  emptyTriggerState,
  triggerDescription,
  triggerDriver,
  triggerSignature,
} from '../../triggers/registry.ts'
export { parseTrigger, type ParseTriggerOptions } from '../../triggers/parse.ts'
