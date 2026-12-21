/** 三个记忆模块共用的小工具。 */

/** 把 {n}（以及可选的 {m}）替换成实际值。 */
export function fill(template: string, value: number | string, second?: number | string): string {
  const first = template.replace('{n}', String(value))
  return second === undefined ? first : first.replace('{m}', String(second))
}

/** 2026-12-05 → 12-05。 */
export function shortDate(date: string): string {
  return date.length === 10 ? date.slice(5) : date
}

/** 本地日期，格式 YYYY-MM-DD。 */
export function todayIso(): string {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}
