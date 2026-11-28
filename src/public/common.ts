import { DAY_WINDOW_DAYS } from '../contract'
import {
  addDays,
  addMonths,
  daysBetween,
  isUtcDay,
  isUtcMonth,
  lastDayOfMonth,
  utcMonth,
} from '../date'
import type { QualityCounter } from '../ingest/store'

/**
 * Suppression threshold. A dimension breakdown, a retention row, or a State
 * Flag rate whose base is below it is withheld; period totals are not.
 */
export const K = 20

/**
 * Whether a breakdown may be published beside its always-published total.
 * The withheld part equals the total minus the published values, so it is
 * disclosed as one figure; that figure must cover zero or at least k
 * installations, or the whole breakdown is withheld.
 */
export function withheldPartIsSafe(withheldInstallations: number): boolean {
  return withheldInstallations === 0 || withheldInstallations >= K
}

/** Longest range one request may read, to bound D1 reads per request. */
export const MAX_RANGE_DAYS = 366
export const MAX_RANGE_MONTHS = 36
export const DEFAULT_RANGE_DAYS = 30
export const DEFAULT_RANGE_MONTHS = 12

export class InvalidQuery extends Error {}

export interface Range {
  from: string
  to: string
}

/**
 * Reads `from` and `to` from the query, falling back to `defaults`. Throws
 * InvalidQuery for a malformed or reversed range or one longer than `maxLength`.
 */
function rangeOf(
  query: Record<string, string | undefined>,
  isValid: (value: string) => boolean,
  defaults: Range,
  length: (range: Range) => number,
  maxLength: number,
): Range {
  const from = query.from ?? defaults.from
  const to = query.to ?? defaults.to
  if (!isValid(from) || !isValid(to) || from > to) throw new InvalidQuery()
  const range = { from, to }
  if (length(range) > maxLength) throw new InvalidQuery()
  return range
}

/** `from` and `to` as inclusive UTC days; the last 30 days by default. */
export function dayRange(query: Record<string, string | undefined>, today: string): Range {
  return rangeOf(
    query,
    isUtcDay,
    { from: addDays(today, 1 - DEFAULT_RANGE_DAYS), to: today },
    ({ from, to }) => daysBetween(from, to) + 1,
    MAX_RANGE_DAYS,
  )
}

/** Whole months from `from` to `to`, both `YYYY-MM`. */
function monthsBetween(from: string, to: string): number {
  const [fromYear, fromMonth] = from.split('-').map(Number) as [number, number]
  const [toYear, toMonth] = to.split('-').map(Number) as [number, number]
  return (toYear - fromYear) * 12 + toMonth - fromMonth
}

/** `from` and `to` as inclusive UTC months; the last 12 months by default. */
export function monthRange(query: Record<string, string | undefined>, today: string): Range {
  const month = utcMonth(new Date(`${today}T00:00:00Z`))
  return rangeOf(
    query,
    isUtcMonth,
    { from: addMonths(month, 1 - DEFAULT_RANGE_MONTHS), to: month },
    ({ from, to }) => monthsBetween(from, to) + 1,
    MAX_RANGE_MONTHS,
  )
}

/** The days a month range covers. */
export function daysOfMonths(range: Range): Range {
  return { from: `${range.from}-01`, to: lastDayOfMonth(range.to) }
}

/**
 * Whether a day's counts can still change. Once a day is more than
 * DAY_WINDOW_DAYS behind the Worker's date, ingest refuses it.
 */
export function dayIsFinal(day: string, today: string): boolean {
  return daysBetween(day, today) > DAY_WINDOW_DAYS
}

export function monthIsFinal(month: string, today: string): boolean {
  return dayIsFinal(lastDayOfMonth(month), today)
}

export interface QualityDay {
  day: string
  accepted: number
  repeatedBatchId: number
  invalid: number
  tooLarge: number
  rateLimited: number
  outsideDayWindow: number
  unsupportedMediaType: number
}

export interface SuspectPeriod {
  periodKind: 'day' | 'month'
  period: string
  reason: string
  markedOn: string
}

export interface DataQuality {
  /** Requests per UTC day of receipt, by outcome. */
  counters: QualityDay[]
  /** Periods the maintainer marked suspect after an anomaly review. */
  suspectPeriods: SuspectPeriod[]
}

const QUALITY_FIELDS: Record<QualityCounter, keyof Omit<QualityDay, 'day'>> = {
  accepted: 'accepted',
  repeated_batch_id: 'repeatedBatchId',
  invalid: 'invalid',
  too_large: 'tooLarge',
  rate_limited: 'rateLimited',
  outside_day_window: 'outsideDayWindow',
  unsupported_media_type: 'unsupportedMediaType',
}

/** Quality counters and suspect marks for the days in `days`, published beside every metric. */
export async function dataQuality(db: D1Database, days: Range): Promise<DataQuality> {
  const fromMonth = days.from.slice(0, 7)
  const toMonth = days.to.slice(0, 7)
  const [counters, suspects] = await db.batch<Record<string, unknown>>([
    db
      .prepare(
        'SELECT day, counter, value FROM quality_counters WHERE day BETWEEN ?1 AND ?2 ORDER BY day',
      )
      .bind(days.from, days.to),
    db
      .prepare(
        `SELECT period_kind, period, reason, marked_on FROM suspect_periods
         WHERE (period_kind = 'day' AND period BETWEEN ?1 AND ?2)
            OR (period_kind = 'month' AND period BETWEEN ?3 AND ?4)
         ORDER BY period, period_kind`,
      )
      .bind(days.from, days.to, fromMonth, toMonth),
  ])

  const byDay = new Map<string, QualityDay>()
  for (const row of counters?.results ?? []) {
    const day = row.day as string
    const entry = byDay.get(day) ?? {
      day,
      accepted: 0,
      repeatedBatchId: 0,
      invalid: 0,
      tooLarge: 0,
      rateLimited: 0,
      outsideDayWindow: 0,
      unsupportedMediaType: 0,
    }
    entry[QUALITY_FIELDS[row.counter as QualityCounter]] = row.value as number
    byDay.set(day, entry)
  }

  return {
    counters: [...byDay.values()],
    suspectPeriods: (suspects?.results ?? []).map((row) => ({
      periodKind: row.period_kind as 'day' | 'month',
      period: row.period as string,
      reason: row.reason as string,
      markedOn: row.marked_on as string,
    })),
  }
}

/** The suspect reason for a day, from its own mark or its month's. */
export function suspectReason(
  suspects: SuspectPeriod[],
  periodKind: 'day' | 'month',
  period: string,
): string | null {
  const marks = suspects.filter(
    (mark) =>
      (mark.periodKind === periodKind && mark.period === period) ||
      (periodKind === 'day' && mark.periodKind === 'month' && mark.period === period.slice(0, 7)),
  )
  return marks.length === 0 ? null : marks.map((mark) => mark.reason).join('; ')
}
