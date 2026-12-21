/** 记忆事实 = 日记录：一天一条，按月份看，右侧是当天的条目时间线。 */

import { RecordsPage } from '../records/containers/RecordsPage.tsx'
import type { SectionProps } from '../types.ts'

export function FactsSection({ t, active, focus }: SectionProps) {
  return <RecordsPage t={t} active={active} focus={focus} />
}
