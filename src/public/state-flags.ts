import { FLAG_GROUPS, type FlagGroup, OS_FAMILIES, type OsFamily } from '../contract'
import { addDays, enumerate } from '../date'
import { type DataQuality, dataQuality, dayIsFinal, K, type Range, suspectReason } from './common'
import { type MetricDefinition, STATE_FLAG_RATES } from './definitions'
import { dailyInstallationsByOs } from './feature-usage'

/**
 * One flag's published rate. `sinceSchema` is the schema version that
 * introduced the value the rate is read over; the rate itself is read over the
 * Flag Census of that schema version or later, with a numerator from the same
 * versions. A withheld rate carries no total, rate, or census, so nothing
 * published lets a reader subtract a small population out of another rate.
 */
export type FlagRate =
  | {
      name: string
      group: string
      sinceSchema: number
      withheld: false
      /** The census the rate is read over: batches of `sinceSchema` or later. */
      census: number
      total: number
      rate: number
    }
  | {
      name: string
      group: string
      sinceSchema: number
      withheld: true
      /** `below_k`: the census is below k. `derivable`: it would expose a population below k by subtraction. */
      reason: 'below_k' | 'derivable'
    }

/** What flagRates needs of a group; contract.ts `FlagGroup` satisfies it. */
export interface RateGroup {
  readonly kind: FlagGroup['kind']
  readonly flags: readonly string[]
  readonly since: number
  readonly sinceByFlag?: Readonly<Record<string, number>>
}

/**
 * The schema version a flag's rate is read from. Exclusive and reason groups
 * are read as one breakdown over the census of their latest value, so their
 * shares still sum to 1; any other flag is read over its own.
 */
function rateSince(group: RateGroup, flag: string): number {
  const own = (name: string) => group.sinceByFlag?.[name] ?? group.since
  if (group.kind === 'exclusive' || group.kind === 'reason') {
    return Math.max(...group.flags.map(own))
  }
  return own(flag)
}

/**
 * Every flag's rate for one (day, OS family) row whose summed census is
 * already known to be at least k.
 *
 * `censusBySchema` maps a schema version to its batches; `totalsBySchema`
 * maps a flag to its total per schema version. A rate over schema `N` sums
 * the census and the flag total over versions `N` and later.
 *
 * A census is withheld below k. For `N` above 1, taking versions in ascending
 * order, it is also withheld as `derivable` when the census of the versions
 * from an already published `M` below `N` up to `N - 1` is between 1 and
 * k - 1: the two rates together would expose that small group's outcome.
 * Version 1, the summed census, is always the first to be compared against.
 */
export function flagRates(
  groups: Readonly<Record<string, RateGroup>>,
  censusBySchema: ReadonlyMap<number, number>,
  totalsBySchema: ReadonlyMap<string, ReadonlyMap<number, number>>,
  k: number,
): FlagRate[] {
  const sumFrom = (since: number, byVersion: ReadonlyMap<number, number> | undefined): number => {
    let sum = 0
    for (const [version, value] of byVersion ?? []) if (version >= since) sum += value
    return sum
  }

  const withheldReason = new Map<number, 'below_k' | 'derivable'>()
  const published: number[] = [1]
  const versions = new Set<number>([1])
  for (const group of Object.values(groups)) {
    for (const flag of group.flags) versions.add(rateSince(group, flag))
  }
  for (const since of [...versions].sort((a, b) => a - b)) {
    const census = sumFrom(since, censusBySchema)
    if (census < k) {
      withheldReason.set(since, 'below_k')
      continue
    }
    const derivable = published.some((earlier) => {
      if (earlier >= since) return false
      const gap = sumFrom(earlier, censusBySchema) - census
      return gap >= 1 && gap <= k - 1
    })
    if (derivable) withheldReason.set(since, 'derivable')
    else published.push(since)
  }

  return Object.entries(groups).flatMap(([group, { flags, ...rest }]) =>
    flags.map((name): FlagRate => {
      const sinceSchema = rateSince({ flags, ...rest }, name)
      const reason = withheldReason.get(sinceSchema)
      if (reason !== undefined) return { name, group, sinceSchema, withheld: true, reason }
      const census = sumFrom(sinceSchema, censusBySchema)
      const total = sumFrom(sinceSchema, totalsBySchema.get(name))
      return { name, group, sinceSchema, withheld: false, census, total, rate: total / census }
    }),
  )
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
      /** Every flag sampled on this OS family, zero totals included; each over its own census. */
      flags: FlagRate[]
      suspect: string | null
    }
  | { day: string; osFamily: OsFamily; withheld: true; suspect: string | null }

export interface StateFlagsResponse extends MetricDefinition {
  k: number
  days: StateFlagDay[]
  dataQuality: DataQuality
}

/** The groups the client samples on `osFamily`. */
function groupsSampledOn(osFamily: OsFamily): Record<string, FlagGroup> {
  return Object.fromEntries(
    Object.entries(FLAG_GROUPS as Record<string, FlagGroup>).filter(
      ([, group]) => group.osFamilies === undefined || group.osFamilies.includes(osFamily),
    ),
  )
}

/**
 * State Flag rates per (day, OS family), computed only from per-flag totals
 * and the Flag Census. Rows whose summed census is below k are withheld; inside
 * a published row each rate is read over its own census (see {@link flagRates}).
 */
export async function stateFlags(
  db: D1Database,
  range: Range,
  today: string,
): Promise<StateFlagsResponse> {
  const [census, totals] = await db.batch<Record<string, unknown>>([
    db
      .prepare(
        'SELECT day, os_family, schema_version, batches FROM flag_census WHERE day BETWEEN ?1 AND ?2',
      )
      .bind(range.from, range.to),
    db
      .prepare(
        'SELECT day, name, os_family, schema_version, total FROM flag_totals WHERE day BETWEEN ?1 AND ?2',
      )
      .bind(range.from, range.to),
  ])
  // Per (day, OS family): batches per schema version, and per flag its total per version.
  const censusOf = new Map<string, Map<number, number>>()
  for (const row of census?.results ?? []) {
    const key = `${row.day} ${row.os_family}`
    const byVersion = censusOf.get(key) ?? new Map<number, number>()
    byVersion.set(row.schema_version as number, row.batches as number)
    censusOf.set(key, byVersion)
  }
  const totalsOf = new Map<string, Map<string, Map<number, number>>>()
  for (const row of totals?.results ?? []) {
    const key = `${row.day} ${row.os_family}`
    const byFlag = totalsOf.get(key) ?? new Map<string, Map<number, number>>()
    const byVersion = byFlag.get(row.name as string) ?? new Map<number, number>()
    byVersion.set(row.schema_version as number, row.total as number)
    byFlag.set(row.name as string, byVersion)
    totalsOf.set(key, byFlag)
  }
  const installations = await dailyInstallationsByOs(db, range)
  const quality = await dataQuality(db, range)

  const days = enumerate(range.from, range.to, (day) => addDays(day, 1)).flatMap((day) =>
    OS_FAMILIES.flatMap((osFamily): StateFlagDay[] => {
      const key = `${day} ${osFamily}`
      const censusBySchema = censusOf.get(key) ?? new Map<number, number>()
      const batches = [...censusBySchema.values()].reduce((sum, value) => sum + value, 0)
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
          flags: flagRates(
            groupsSampledOn(osFamily),
            censusBySchema,
            totalsOf.get(key) ?? new Map(),
            K,
          ),
          suspect,
        },
      ]
    }),
  )

  return { ...STATE_FLAG_RATES, k: K, days, dataQuality: quality }
}
