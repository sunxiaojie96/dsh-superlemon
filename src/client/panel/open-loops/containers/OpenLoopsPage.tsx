/** Open-loops 页面容器：只负责取数，展示交给 ../ui/OpenLoopsView。 */

import type { SectionProps } from '../../types.ts'
import { useOpenLoops } from '../data/useOpenLoops.ts'
import { OpenLoopsView } from '../ui/OpenLoopsView.tsx'

export function OpenLoopsPage({ t, active, focus }: SectionProps) {
  const data = useOpenLoops(t)
  return <OpenLoopsView t={t} data={data} active={active} focus={focus} />
}
