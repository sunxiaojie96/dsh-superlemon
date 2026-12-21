/**
 * open-loops 打分与排序。
 *
 * 规则实现集中在 `src/shared/open-loops-scoring.ts`，宿主工具和客户端共用；
 * 这个文件只保留客户端原有的导入路径。
 */

export {
  DEFAULT_THRESHOLD,
  GROUP_BASE,
  dayDiff,
  isDueSoon,
  isOverdue,
  scoreLoop,
  scoreParts,
  sortLoops,
  staleDays,
  toDayNumber,
  todayIso,
} from '../../../../shared/open-loops-scoring.ts'
export type {
  OpenLoopScoreFacts,
  OpenLoopSort,
  ScorePart,
  ScorePartKey,
} from '../../../../shared/open-loops-scoring.ts'
