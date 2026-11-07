import { addDays, enumerate } from '../date'
import {
  type DataQuality,
  dataQuality,
  dayIsFinal,
  K,
  type Range,
  suspectReason,
  withheldPartIsSafe,
} from './common'
import { type MetricDefinition, PRODUCT_EVENT_TOTALS } from './definitions'

/** Daily Active Installations per (day, OS family), the base of every OS breakdown. */
export async function dailyInstallationsByOs(
  db: D1Database,
  range: Range,
): Promise<Map<string, number>> {
  const { results } = await db
    .prepare(
      `SELECT period AS day, os_family, SUM(installations) AS installations
       FROM active_installations
       WHERE period_kind = 'day' AND period BETWEEN ?1 AND ?2
       GROUP BY period, os_family`,
    )
    .bind(range.from, range.to)
    .all<{ day: string; os_family: string; installations: number }>()
  return new Map(results.map((row) => [`${row.day} ${row.os_family}`, row.installations]))
}

export interface EventTotal {
  name: string
  /** Always published: a total for the day. */
  total: number
  /**
   * Only OS families with at least k Daily Active Installations that day, and
   * empty when the other OS families with this event that day together have 1
   * to k - 1, since total minus the published values would reveal them.
   */
  byOsFamily: { osFamily: string; total: number }[]
}

export interface FeatureUsageDay {
  day: string
  final: boolean
  events: EventTotal[]
  suspect: string | null
}

export interface FeatureUsageResponse extends MetricDefinition {
  k: number
  days: FeatureUsageDay[]
  dataQuality: DataQuality
}

/**
 * Product Event totals for every day in `range`. Each total is published;
 * the OS-family split only when it cannot reveal a group below k.
 */
export async function featureUsage(
  db: D1Database,
  range: Range,
  today: string,
): Promise<FeatureUsageResponse> {
  const { results } = await db
    .prepare(
      `SELECT day, name, os_family, total FROM event_counters
       WHERE day BETWEEN ?1 AND ?2 ORDER BY name, os_family`,
    )
    .bind(range.from, range.to)
    .all<{ day: string; name: string; os_family: string; total: number }>()
  const installations = await dailyInstallationsByOs(db, range)
  const quality = await dataQuality(db, range)

  const days = enumerate(range.from, range.to, (day) => addDays(day, 1)).map((day) => {
    const rows = results.filter((row) => row.day === day)
    const names = [...new Set(rows.map((row) => row.name))]
    const installationsOn = (osFamily: string) => installations.get(`${day} ${osFamily}`) ?? 0
    // Each event's total minus its published split discloses that event's
    // withheld OS families as one figure, so the check is per event: the
    // families below k that have the event must together have zero or at
    // least k installations, and none may have events without installations.
    const splitIsSafe = (familiesWithEvent: string[]) => {
      const withheld = familiesWithEvent.filter((osFamily) => installationsOn(osFamily) < K)
      const withheldInstallations = withheld.reduce(
        (sum, osFamily) => sum + installationsOn(osFamily),
        0,
      )
      return (
        withheld.length === 0 ||
        (withheldInstallations > 0 && withheldPartIsSafe(withheldInstallations))
      )
    }
    return {
      day,
      final: dayIsFinal(day, today),
      events: names.map((name) => {
        const byName = rows.filter((row) => row.name === name)
        return {
          name,
          total: byName.reduce((sum, row) => sum + row.total, 0),
          byOsFamily: splitIsSafe(byName.map((row) => row.os_family))
            ? byName
                .filter((row) => installationsOn(row.os_family) >= K)
                .map((row) => ({ osFamily: row.os_family, total: row.total }))
            : [],
        }
      }),
      suspect: suspectReason(quality.suspectPeriods, 'day', day),
    }
  })

  return { ...PRODUCT_EVENT_TOTALS, k: K, days, dataQuality: quality }
}
