import { CONTRACT_VERSION_CHANGE_MONTHS } from '../contract'
import { addMonths, enumerate } from '../date'
import {
  type DataQuality,
  dataQuality,
  daysOfMonths,
  K,
  monthIsFinal,
  type Range,
  suspectReason,
} from './common'
import { CONSENT_COHORT_RETENTION, type MetricDefinition } from './definitions'

export interface RetentionMonth {
  month: string
  final: boolean
  active: number
  /** Not clamped: above 1 is a data-quality signal, not growth. */
  retention: number
  versionChange: boolean
  suspect: string | null
}

export type RetentionCohort =
  | {
      cohort: string
      suppressed: false
      /** Monthly Active Installations in the cohort's own month that carry it. */
      size: number
      launchCohort: boolean
      suspect: string | null
      months: RetentionMonth[]
    }
  | { cohort: string; suppressed: true }

export interface RetentionResponse extends MetricDefinition {
  k: number
  launchCohort: string
  versionChangeMonths: readonly string[]
  cohorts: RetentionCohort[]
  dataQuality: DataQuality
}

/**
 * Consent Cohort Retention for cohorts in `range`, at every later month up to
 * `range.to`. Derived from monthly counts only: no installation is linked
 * from one month to the next. `launchCohort` is the go-live month (see
 * src/config.ts).
 */
export async function retention(
  db: D1Database,
  range: Range,
  today: string,
  launchCohort: string,
): Promise<RetentionResponse> {
  const { results } = await db
    .prepare(
      `SELECT cohort_month, period, SUM(installations) AS active
       FROM active_installations
       WHERE period_kind = 'month'
         AND cohort_month BETWEEN ?1 AND ?2
         AND period BETWEEN cohort_month AND ?2
       GROUP BY cohort_month, period`,
    )
    .bind(range.from, range.to)
    .all<{ cohort_month: string; period: string; active: number }>()
  const quality = await dataQuality(db, daysOfMonths(range))
  const active = (cohort: string, month: string) =>
    results.find((row) => row.cohort_month === cohort && row.period === month)?.active ?? 0

  const next = (month: string) => addMonths(month, 1)
  const cohorts = enumerate(range.from, range.to, next).flatMap((cohort): RetentionCohort[] => {
    const size = active(cohort, cohort)
    if (size === 0) return []
    // A ratio over fewer than k installations is too noisy to read.
    if (size < K) return [{ cohort, suppressed: true }]
    const later = cohort < range.to ? enumerate(next(cohort), range.to, next) : []
    return [
      {
        cohort,
        suppressed: false,
        size,
        launchCohort: cohort === launchCohort,
        suspect: suspectReason(quality.suspectPeriods, 'month', cohort),
        months: later.map((month) => ({
          month,
          final: monthIsFinal(month, today),
          active: active(cohort, month),
          retention: active(cohort, month) / size,
          versionChange: CONTRACT_VERSION_CHANGE_MONTHS.includes(month),
          suspect: suspectReason(quality.suspectPeriods, 'month', month),
        })),
      },
    ]
  })

  return {
    ...CONSENT_COHORT_RETENTION,
    k: K,
    launchCohort,
    versionChangeMonths: CONTRACT_VERSION_CHANGE_MONTHS,
    cohorts,
    dataQuality: quality,
  }
}
