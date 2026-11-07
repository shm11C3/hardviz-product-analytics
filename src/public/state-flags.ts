import { FLAG_GROUPS, type FlagGroup, OS_FAMILIES, type OsFamily } from '../contract'
import { addDays, enumerate } from '../date'
import { type DataQuality, dataQuality, dayIsFinal, K, type Range, suspectReason } from './common'
import { type MetricDefinition, STATE_FLAG_RATES } from './definitions'
import { dailyInstallationsByOs } from './feature-usage'

export interface FlagRate {
  name: string
  group: string
  total: number
  /** Flag total over the Flag Census of the same day and OS family. */
  rate: number
}

export type StateFlagDay =
  | {
      day: string
      osFamily: OsFamily
      withheld: false
      final: boolean
      /** Accepted batches that carried a complete flag set. */
      census: number
      /** Withheld (null) below k. */
      dailyActiveInstallations: number | null
      /** Census over Daily Active Installations; null when either is withheld. */
      coverage: number | null
      /** True when coverage exceeds 1, a data-quality signal, even if withheld. */
      coverageAboveOne: boolean
      /** Every flag sampled on this OS family, zero totals included. */
      flags: FlagRate[]
      suspect: string | null
    }
  | { day: string; osFamily: OsFamily; withheld: true; suspect: string | null }

export interface StateFlagsResponse extends MetricDefinition {
  k: number
  days: StateFlagDay[]
  dataQuality: DataQuality
}

/** Every State Flag, with its group, that the client samples on `osFamily`. */
function flagsSampledOn(osFamily: OsFamily): { name: string; group: string }[] {
  return Object.entries(FLAG_GROUPS as Record<string, FlagGroup>)
    .filter(([, group]) => group.osFamilies === undefined || group.osFamilies.includes(osFamily))
    .flatMap(([group, { flags }]) => flags.map((name) => ({ name, group })))
}

/**
 * State Flag rates per (day, OS family), computed only from per-flag totals
 * and the Flag Census. Rows whose census is below k are withheld.
 */
export async function stateFlags(
  db: D1Database,
  range: Range,
  today: string,
): Promise<StateFlagsResponse> {
  const [census, totals] = await db.batch<Record<string, unknown>>([
    db
      .prepare('SELECT day, os_family, batches FROM flag_census WHERE day BETWEEN ?1 AND ?2')
      .bind(range.from, range.to),
    db
      .prepare('SELECT day, name, os_family, total FROM flag_totals WHERE day BETWEEN ?1 AND ?2')
      .bind(range.from, range.to),
  ])
  const censusOf = new Map(
    (census?.results ?? []).map((row) => [`${row.day} ${row.os_family}`, row.batches as number]),
  )
  const totalOf = new Map(
    (totals?.results ?? []).map((row) => [
      `${row.day} ${row.os_family} ${row.name}`,
      row.total as number,
    ]),
  )
  const installations = await dailyInstallationsByOs(db, range)
  const quality = await dataQuality(db, range)

  const days = enumerate(range.from, range.to, (day) => addDays(day, 1)).flatMap((day) =>
    OS_FAMILIES.flatMap((osFamily): StateFlagDay[] => {
      const key = `${day} ${osFamily}`
      const batches = censusOf.get(key) ?? 0
      const suspect = suspectReason(quality.suspectPeriods, 'day', day)
      if (batches === 0) return []
      if (batches < K) return [{ day, osFamily, withheld: true, suspect }]

      const active = installations.get(key) ?? 0
      const activePublished = active >= K
      return [
        {
          day,
          osFamily,
          withheld: false,
          final: dayIsFinal(day, today),
          census: batches,
          dailyActiveInstallations: activePublished ? active : null,
          coverage: activePublished ? batches / active : null,
          coverageAboveOne: batches > active,
          flags: flagsSampledOn(osFamily).map(({ name, group }) => {
            const total = totalOf.get(`${key} ${name}`) ?? 0
            return { name, group, total, rate: total / batches }
          }),
          suspect,
        },
      ]
    }),
  )

  return { ...STATE_FLAG_RATES, k: K, days, dataQuality: quality }
}
