/**
 * 设置页的排版原语：分组、行、开关、分段、胶囊、滑杆。
 *
 * 只负责结构和语义，视觉全部走 panel.css 里的 dmp-set-* 类。
 * 行是唯一的排版母版：左边说明（标题 + 一句话），右边控件。
 */

import type { CSSProperties, ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

interface SettingGroupProps {
  title: string
  hint?: string
  icon?: LucideIcon
  dirty?: boolean
  children: ReactNode
}

/** 一个设置区块：标题在卡片外面，卡片只装行。 */
export function SettingGroup({ title, hint, icon: Icon, dirty, children }: SettingGroupProps) {
  return (
    <section className="dmp-set-group">
      <div className="dmp-set-group-head">
        {Icon === undefined ? null : (
          <Icon className="dmp-set-group-icon" size={14} strokeWidth={1.8} aria-hidden="true" />
        )}
        <h3>{title}</h3>
        {dirty === true ? <span className="dmp-set-group-dirty" aria-hidden="true" /> : null}
        {hint === undefined ? null : <p>{hint}</p>}
      </div>
      <div className="dmp-set-card">{children}</div>
    </section>
  )
}

interface SettingRowProps {
  title: string
  hint?: string
  /** 个别需要特殊排版的设置行可以附加自己的类名。 */
  className?: string
  /** 有值时标题变成 <label>，点标题能把焦点送到控件上。 */
  htmlFor?: string
  control: ReactNode
  disabled?: boolean
  /** 子项：在卡片里再缩进一级，表达「受上一行总开关约束」。 */
  nested?: boolean
}

export function SettingRow({
  title,
  hint,
  className,
  htmlFor,
  control,
  disabled,
  nested,
}: SettingRowProps) {
  const titleClass = 'dmp-set-title'
  const rowClass = [
    'dmp-set-row',
    nested === true ? 'is-nested' : '',
    disabled === true ? 'is-disabled' : '',
    className ?? '',
  ]
    .filter((part) => part.length > 0)
    .join(' ')

  return (
    <div className={rowClass}>
      <div className="dmp-set-text">
        {htmlFor === undefined ? (
          <span className={titleClass}>{title}</span>
        ) : (
          <label className={titleClass} htmlFor={htmlFor}>
            {title}
          </label>
        )}
        {hint === undefined ? null : <p className="dmp-set-hint">{hint}</p>}
      </div>
      <div className="dmp-set-control">{control}</div>
    </div>
  )
}

interface SettingNoteProps {
  tone?: 'neutral' | 'warning'
  children: ReactNode
}

/** 卡片底的整行注记，用来放重载提示这类跨项说明。 */
export function SettingNote({ tone = 'neutral', children }: SettingNoteProps) {
  return (
    <p className={tone === 'warning' ? 'dmp-set-note tone-warning' : 'dmp-set-note'}>
      {tone === 'warning' ? <AlertTriangle size={12} strokeWidth={2} aria-hidden="true" /> : null}
      <span>{children}</span>
    </p>
  )
}

interface SwitchProps {
  id: string
  label: string
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}

/** 开关。视觉是轨道 + 滑块，语义仍是 checkbox + role="switch"。 */
export function Switch({ id, label, checked, disabled, onChange }: SwitchProps) {
  return (
    <span className={checked ? 'dmp-set-switch is-on' : 'dmp-set-switch'}>
      <input
        id={id}
        type="checkbox"
        role="switch"
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="dmp-set-switch-track" aria-hidden="true">
        <span className="dmp-set-switch-thumb" />
      </span>
    </span>
  )
}

export interface SegmentedOption<T extends string> {
  value: T
  label: string
  icon?: LucideIcon
}

interface SegmentedProps<T extends string> {
  name: string
  label: string
  value: T
  options: readonly SegmentedOption<T>[]
  disabled?: boolean
  onChange: (value: T) => void
}

/** 分段控件。底层是同名 radio，方向键切换沿用浏览器原生行为。 */
export function Segmented<T extends string>({
  name,
  label,
  value,
  options,
  disabled,
  onChange,
}: SegmentedProps<T>) {
  return (
    <div className="dmp-set-segmented" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <label key={option.value} className="dmp-set-segment">
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={value === option.value}
            disabled={disabled}
            onChange={() => onChange(option.value)}
          />
          <span>
            {option.icon === undefined ? null : (
              <option.icon size={12} strokeWidth={1.9} aria-hidden="true" />
            )}
            <span className="dmp-set-segment-label">{option.label}</span>
          </span>
        </label>
      ))}
    </div>
  )
}

interface ChipToggleProps {
  label: string
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}

/** 可切换的胶囊，用来替代一堆同权重的勾选框。 */
export function ChipToggle({ label, checked, disabled, onChange }: ChipToggleProps) {
  return (
    <label className={checked ? 'dmp-set-chip is-on' : 'dmp-set-chip'}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>{label}</span>
    </label>
  )
}

interface SliderProps {
  id: string
  label: string
  value: number
  min: number
  max: number
  step: number
  /** 右侧数值胶囊里显示的文本，已带单位。 */
  display: string
  minLabel: string
  maxLabel: string
  disabled?: boolean
  onChange: (value: number) => void
}

/** 滑杆：右侧挂当前值，下方给两端刻度，避免只有一个孤零零的滑块。 */
export function Slider({
  id,
  label,
  value,
  min,
  max,
  step,
  display,
  minLabel,
  maxLabel,
  disabled,
  onChange,
}: SliderProps) {
  const span = max - min
  const fill = span > 0 ? Math.min(100, Math.max(0, ((value - min) / span) * 100)) : 0

  return (
    <div className="dmp-set-slider">
      <div className="dmp-set-slider-line">
        <input
          id={id}
          type="range"
          aria-label={label}
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          style={{ '--dmp-fill': `${fill}%` } as CSSProperties}
          onChange={(event) => onChange(Number(event.target.value))}
        />
        <span className="dmp-set-value">{display}</span>
      </div>
      <div className="dmp-set-scale" aria-hidden="true">
        <span>{minLabel}</span>
        <span>{maxLabel}</span>
      </div>
    </div>
  )
}
