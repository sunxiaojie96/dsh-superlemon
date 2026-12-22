/** 用户认知：从 LemonMemory 快照读取五个维度 + 流转队列 + Expired。 */

import { MemoryModuleView } from '../memory/ui/MemoryModuleView.tsx'
import { userConfig } from '../memory/config/user.ts'
import { useMemoryModule } from '../memory/data/useMemoryModule.ts'
import type { SectionProps } from '../types.ts'

export function UserCognitionSection({ t, active, focus }: SectionProps) {
  const data = useMemoryModule('userCognition', t)
  return (
    <MemoryModuleView
      module="userCognition"
      config={userConfig}
      searchEntries={data.searchEntries}
      t={t}
      items={data.items}
      loading={data.loading}
      error={data.error}
      warning={data.warning}
      readOnly={data.readOnly}
      loadDetail={data.loadDetail}
      saveEntry={data.saveEntry}
      deleteEntry={data.deleteEntry}
      onRetry={data.reload}
      active={active}
      focus={focus}
    />
  )
}
