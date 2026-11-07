const DAY_MS = 24 * 60 * 60 * 1000
const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
const MONTH_PATTERN = /^(\d{4})-(\d{2})$/

/** The UTC calendar date of `date` as `YYYY-MM-DD`. */
export function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10)
}

/** The UTC month of `date` as `YYYY-MM`. */
export function utcMonth(date: Date): string {
  return date.toISOString().slice(0, 7)
}

/** Milliseconds since the epoch at 00:00 UTC of `day`, or null when `day` is not a real date. */
function dayStart(day: string): number | null {
  const match = DAY_PATTERN.exec(day)
  if (!match) return null
  const [, year, month, date] = match.map(Number) as [number, number, number, number]
  const time = Date.UTC(year, month - 1, date)
  return utcDay(new Date(time)) === day ? time : null
}

export function isUtcDay(value: string): boolean {
  return dayStart(value) !== null
}

export function isUtcMonth(value: string): boolean {
  const match = MONTH_PATTERN.exec(value)
  if (!match) return false
  const month = Number(match[2])
  return Number(match[1]) >= 1970 && month >= 1 && month <= 12
}

/** Whole days from `from` to `to`; both must be valid days. */
export function daysBetween(from: string, to: string): number {
  const start = dayStart(from)
  const end = dayStart(to)
  if (start === null || end === null) throw new RangeError(`Not a UTC day: ${from} or ${to}`)
  return Math.round((end - start) / DAY_MS)
}

/** `day` moved by `days` whole days. */
export function addDays(day: string, days: number): string {
  const start = dayStart(day)
  if (start === null) throw new RangeError(`Not a UTC day: ${day}`)
  return utcDay(new Date(start + days * DAY_MS))
}
