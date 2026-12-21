/** 日记录页面容器：只负责取数，展示交给 ../ui/RecordsView。 */

import type { SectionProps } from '../../types.ts'
import { useRecords } from '../data/useRecords.ts'
import { RecordsView } from '../ui/RecordsView.tsx'

export function RecordsPage({ t, active, focus }: SectionProps) {
  const data = useRecords(t)
  return <RecordsView t={t} data={data} active={active} focus={focus} />
}
