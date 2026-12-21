/**
 * 组元数据：组的顺序、名称和说明。
 *
 * 每组的正文节、日志节、预览节都由 shared/open-loops.ts 的规格决定，
 * 这里只从规格里取，不在本文件重复维护一份，避免和宿主漂移。
 */

import { OPEN_LOOP_SPECS } from '../../../../shared/open-loops.ts'
import type { LoopGroup } from './types.ts'

/** 未决条目在左栏里的顺序：按组底分从高到低，和「最该看」的逻辑一致。 */
export const GROUP_ORDER: readonly LoopGroup[] = ['W', 'A', 'C', 'B', 'D', 'S']

/** 长期关注单独隔开，不参与打分。 */
export const WATCH_GROUP: LoopGroup = 'N'

export interface LoopGroupMeta {
  /** 左栏徽标里的字母。 */
  letter: LoopGroup
  /** 组的显示名。 */
  labelKey: string
  /** 一句话说明，用在「组怎么选？」里。 */
  descKey: string
  /** 列表第二行取这一节的第一句；null 表示取 summary。 */
  leadSection: string | null
  /** 追加型日志节的名字，详情里默认折叠。 */
  logSection: string
}

function metaOf(code: LoopGroup, labelKey: string, descKey: string): LoopGroupMeta {
  const spec = OPEN_LOOP_SPECS[code]
  return {
    letter: code,
    labelKey,
    descKey,
    leadSection: spec.previewSection,
    logSection: spec.logSection,
  }
}

export const GROUP_META: Record<LoopGroup, LoopGroupMeta> = {
  W: metaOf('W', 'openLoops.group.W', 'openLoops.group.W.desc'),
  A: metaOf('A', 'openLoops.group.A', 'openLoops.group.A.desc'),
  C: metaOf('C', 'openLoops.group.C', 'openLoops.group.C.desc'),
  B: metaOf('B', 'openLoops.group.B', 'openLoops.group.B.desc'),
  D: metaOf('D', 'openLoops.group.D', 'openLoops.group.D.desc'),
  S: metaOf('S', 'openLoops.group.S', 'openLoops.group.S.desc'),
  N: metaOf('N', 'openLoops.group.N', 'openLoops.group.N.desc'),
}

/** 所有组，按左栏展示顺序（未决在前，长期关注在后）。 */
export const ALL_GROUPS: readonly LoopGroup[] = [...GROUP_ORDER, WATCH_GROUP]
