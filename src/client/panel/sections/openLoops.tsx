/** Open-loops：未决条目的仪表盘。容器在 ../open-loops/containers/ 下，这里只做接线。 */

import { OpenLoopsPage } from '../open-loops/containers/OpenLoopsPage.tsx'
import type { SectionProps } from '../types.ts'

export function OpenLoopsSection({ t, active, focus }: SectionProps) {
  return <OpenLoopsPage t={t} active={active} focus={focus} />
}
