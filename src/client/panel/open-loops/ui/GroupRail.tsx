/** 左栏：全部 + 七个组。未决按底分排序，长期关注用分隔线隔开。 */

import { ALL_GROUPS, GROUP_META, GROUP_ORDER, WATCH_GROUP } from '../model/groups.ts'
import type { LoopFilter, LoopGroup } from '../model/types.ts'

interface GroupRailProps {
  counts: Record<LoopFilter, number>
  hotGroups: ReadonlySet<LoopGroup>
  active: LoopFilter
  onSelect: (filter: LoopFilter) => void
  t: (key: string) => string
}

interface RailButtonProps {
  filter: LoopFilter
  label: string
  count: number
  hot: boolean
  active: boolean
  onSelect: (filter: LoopFilter) => void
}

function RailButton({ filter, label, count, hot, active, onSelect }: RailButtonProps) {
  return (
    <button
      type="button"
      className={active ? 'dmp-ol-rail-item is-active' : 'dmp-ol-rail-item'}
      aria-current={active ? 'true' : undefined}
      onClick={() => onSelect(filter)}
    >
      <span className="dmp-ol-badge" data-group={filter === 'all' ? undefined : filter}>
        {filter === 'all' ? '全' : filter}
      </span>
      <span className="dmp-ol-rail-name">{label}</span>
      {hot ? <span className="dmp-ol-hot" aria-hidden="true" /> : null}
      <span className="dmp-ol-rail-count">{count}</span>
    </button>
  )
}

export function GroupRail({
  counts,
  hotGroups,
  active,
  onSelect,
  t,
}: GroupRailProps) {
  return (
    <nav className="dmp-ol-rail" aria-label={t('openLoops.rail.aria')}>
      <RailButton
        filter="all"
        label={t('openLoops.rail.all')}
        count={counts.all}
        hot={false}
        active={active === 'all'}
        onSelect={onSelect}
      />

      <div className="dmp-ol-rail-label">{t('openLoops.rail.pending')}</div>
      {GROUP_ORDER.map((group) => (
        <RailButton
          key={group}
          filter={group}
          label={t(GROUP_META[group].labelKey)}
          count={counts[group]}
          hot={hotGroups.has(group)}
          active={active === group}
          onSelect={onSelect}
        />
      ))}

      <div className="dmp-ol-rail-label">{t('openLoops.rail.watching')}</div>
      <RailButton
        filter={WATCH_GROUP}
        label={t(GROUP_META[WATCH_GROUP].labelKey)}
        count={counts[WATCH_GROUP]}
        hot={false}
        active={active === WATCH_GROUP}
        onSelect={onSelect}
      />

      <details className="dmp-ol-guide">
        <summary>{t('openLoops.rail.guide')}</summary>
        <ul>
          {ALL_GROUPS.map((group) => (
            <li key={group}>
              <b>{group}</b>
              <span>{t(GROUP_META[group].descKey)}</span>
            </li>
          ))}
        </ul>
      </details>
    </nav>
  )
}
