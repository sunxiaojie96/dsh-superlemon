/** 知识：从 LemonMemory 快照读取 Items / Expired。 */

import { knowledgeConfig } from '../memory/config/knowledge.ts'
import { MemoryModuleView } from '../memory/ui/MemoryModuleView.tsx'
import { useMemoryModule } from '../memory/data/useMemoryModule.ts'
import type { SectionProps } from '../types.ts'

export function KnowledgeSection({ t, active, focus }: SectionProps) {
  const data = useMemoryModule('knowledge', t)
  return (
    <MemoryModuleView
      module="knowledge"
      config={knowledgeConfig}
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
