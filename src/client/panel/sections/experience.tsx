/** 经验：从 LemonMemory 快照读取 Active / Expired 两态。 */

import { experienceConfig } from '../memory/config/experience.ts'
import { MemoryModuleView } from '../memory/ui/MemoryModuleView.tsx'
import { useMemoryModule } from '../memory/data/useMemoryModule.ts'
import type { SectionProps } from '../types.ts'

export function ExperienceSection({ t, active, focus }: SectionProps) {
  const data = useMemoryModule('experience', t)
  return (
    <MemoryModuleView
      module="experience"
      config={experienceConfig}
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
