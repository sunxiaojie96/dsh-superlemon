/**
 * 兼容入口：cron 解析已抽到通用层 `host/cron.ts`，这里只做转发。
 * 保留旧路径，避免 job/service/测试里的 import 一次性全改。
 */

export * from '../cron.ts'
