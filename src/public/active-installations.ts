import { addDays, addMonths, enumerate } from '../date'
import {
  type DataQuality,
  dataQuality,
  dayIsFinal,
  daysOfMonths,
  K,
  monthIsFinal,
  type Range,
  suspectReason,
  withheldPartIsSafe,
} from './common'
import {
  DAILY_ACTIVE_INSTALLATIONS,
  type MetricDefinition,
  MONTHLY_ACTIVE_INSTALLATIONS,
} from './definitions'

interface InstallationRow {
  period: string
  cohort_month: string
  os_family: string
  cpu_arch: string
  app_version: string
  installations: number
}

const DIMENSIONS = {
  osFamily: 'os_family',
  cpuArch: 'cpu_arch',
  appVersion: 'app_version',
  cohortMonth: 'cohort_month',
} as const satisfies Record<string, keyof InstallationRow>

type Dimension = keyof typeof DIMENSIONS

export interface BreakdownValue {
  value: string
  installations: number
}

export interface ActiveInstallationPeriod {
  period: string
  /** False while ingest can still add to the period. */
  final: boolean
  /** Always published, whatever its size. */
  total: number
  /**
   * One dimension at a time. Values below k are withheld, and the whole
   * dimension is empty when the withheld values together cover 1 to k - 1
   * installations, since total minus the published values would reveal them.
   */
  breakdowns: Record<Dimension, BreakdownValue[]>
  suspect: string | null
}

export interface ActiveInstallationsResponse extends MetricDefinition {
  periodKind: 'day' | 'month'
  k: number
  launchCohort: string
  periods: ActiveInstallationPeriod[]
  dataQuality: DataQuality
}

/**
 * Installations per value of one dimension, keeping values of at least k.
 * Returns an empty list when the withheld values together cover 1 to k - 1
 * installations.
 */
function breakdown(rows: InstallationRow[], column: keyof InstallationRow): BreakdownValue[] {
  const sums = new Map<string, number>()
  for (const row of rows) {
    const value = row[column] as string
    sums.set(value, (sums.get(value) ?? 0) + row.installations)
  }
  const withheld = [...sums.values()]
    .filter((installations) => installations < K)
    .reduce((sum, installations) => sum + installations, 0)
  if (!withheldPartIsSafe(withheld)) return []
  return [...sums]
    .filter(([, installations]) => installations >= K)
    .map(([value, installations]) => ({ value, installations }))
    .sort((a, b) => a.value.localeCompare(b.value))
}

/**
 * Daily or Monthly Active Installations for every period in `range`: the
 * total, always published, and one-dimension breakdowns suppressed at k.
 * `launchCohort` is the go-live month (see src/config.ts).
 */
export async function activeInstallations(
  db: D1Database,
  periodKind: 'day' | 'month',
  range: Range,
  today: string,
  launchCohort: string,
): Promise<ActiveInstallationsResponse> {
  const { results } = await db
    .prepare(
      `SELECT period, cohort_month, os_family, cpu_arch, app_version, installations
       FROM active_installations
       WHERE period_kind = ?1 AND period BETWEEN ?2 AND ?3`,
    )
    .bind(periodKind, range.from, range.to)
    .all<InstallationRow>()
  const days = periodKind === 'day' ? range : daysOfMonths(range)
  const quality = await dataQuality(db, days)

  const step =
    periodKind === 'day' ? (day: string) => addDays(day, 1) : (month: string) => addMonths(month, 1)
  const isFinal = periodKind === 'day' ? dayIsFinal : monthIsFinal
  const periods = enumerate(range.from, range.to, step).map((period) => {
    const rows = results.filter((row) => row.period === period)
    const breakdowns = Object.fromEntries(
      Object.entries(DIMENSIONS).map(([name, column]) => [name, breakdown(rows, column)]),
    ) as Record<Dimension, BreakdownValue[]>
    return {
      period,
      final: isFinal(period, today),
      total: rows.reduce((sum, row) => sum + row.installations, 0),
      breakdowns,
      suspect: suspectReason(quality.suspectPeriods, periodKind, period),
    }
  })

  return {
    ...(periodKind === 'day' ? DAILY_ACTIVE_INSTALLATIONS : MONTHLY_ACTIVE_INSTALLATIONS),
    periodKind,
    k: K,
    launchCohort,
    periods,
    dataQuality: quality,
  }
}
