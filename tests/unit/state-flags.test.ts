import { describe, expect, it } from 'vitest'
import { type FlagRate, flagRates, type RateGroup } from '../../src/public/state-flags'

const K = 20

/** Census per schema version, from `[version, batches]` pairs. */
const census = (...pairs: [number, number][]) => new Map(pairs)

/** Totals per flag per schema version. */
const totals = (entries: Record<string, [number, number][]>) =>
  new Map(Object.entries(entries).map(([flag, pairs]) => [flag, new Map(pairs)]))

const NONE = totals({})

const find = (rates: FlagRate[], name: string): FlagRate => {
  const rate = rates.find((candidate) => candidate.name === name)
  if (rate === undefined) throw new Error(`no rate for ${name}`)
  return rate
}

/** A v1 independent flag, a v1 and a v2 reason flag set apart by group. */
const GROUPS: Record<string, RateGroup> = {
  independent: { kind: 'independent', since: 1, flags: ['old.flag'] },
  available: { kind: 'independent', since: 1, flags: ['available'] },
  reasons: { kind: 'reason', since: 2, flags: ['reason.a', 'reason.b'] },
}

describe('flagRates', () => {
  it('reads a schema 1 flag over the census summed over every schema version', () => {
    const rates = flagRates(
      GROUPS,
      census([1, 30], [2, 30]),
      totals({
        'old.flag': [
          [1, 6],
          [2, 24],
        ],
      }),
      K,
    )

    expect(find(rates, 'old.flag')).toEqual({
      name: 'old.flag',
      group: 'independent',
      sinceSchema: 1,
      withheld: false,
      census: 60,
      total: 30,
      rate: 0.5,
    })
  })

  it('reads a reason flag over the schema 2 census with a numerator from schema 2 rows only', () => {
    const rates = flagRates(
      GROUPS,
      census([1, 0], [2, 30]),
      totals({
        'reason.a': [
          [1, 7],
          [2, 15],
        ],
      }),
      K,
    )

    expect(find(rates, 'reason.a')).toMatchObject({
      sinceSchema: 2,
      withheld: false,
      census: 30,
      total: 15,
      rate: 0.5,
    })
  })

  it('reads an exclusive group mixing versions over its latest census and drops older totals of the older value', () => {
    const mixed: Record<string, RateGroup> = {
      layout: {
        kind: 'exclusive',
        since: 1,
        sinceByFlag: { 'layout.newer': 2 },
        flags: ['layout.older', 'layout.newer'],
      },
    }

    const rates = flagRates(
      mixed,
      census([1, 100], [2, 40]),
      totals({
        'layout.older': [
          [1, 100],
          [2, 10],
        ],
        'layout.newer': [[2, 30]],
      }),
      K,
    )

    // The older value counts only its schema 2 batches, so the shares sum to 1.
    expect(find(rates, 'layout.older')).toMatchObject({ sinceSchema: 2, census: 40, total: 10 })
    expect(find(rates, 'layout.newer')).toMatchObject({ sinceSchema: 2, census: 40, total: 30 })
    const shares = rates.map((rate) => (rate.withheld ? 0 : rate.rate))
    expect(shares.reduce((sum, share) => sum + share, 0)).toBe(1)
  })

  it('withholds a flag whose own census is below k, and lists it with its group', () => {
    const rates = flagRates(GROUPS, census([1, 30], [2, K - 1]), NONE, K)

    expect(find(rates, 'reason.b')).toEqual({
      name: 'reason.b',
      group: 'reasons',
      sinceSchema: 2,
      withheld: true,
      reason: 'below_k',
    })
    expect(find(rates, 'old.flag')).toMatchObject({ withheld: false })
  })

  describe('pairwise subtraction rule', () => {
    const reasonAfter = (v1: number, v2: number) =>
      find(flagRates(GROUPS, census([1, v1], [2, v2]), NONE, K), 'reason.a')

    it('withholds the later census as derivable when schema 1 holds between 1 and k - 1 batches', () => {
      expect(reasonAfter(5, 30)).toMatchObject({ withheld: true, reason: 'derivable' })
      expect(reasonAfter(1, 30)).toMatchObject({ withheld: true, reason: 'derivable' })
      expect(reasonAfter(K - 1, 30)).toMatchObject({ withheld: true, reason: 'derivable' })
    })

    it('keeps the earlier rate when it withholds the later one', () => {
      const rates = flagRates(GROUPS, census([1, 5], [2, 30]), NONE, K)

      expect(find(rates, 'available')).toMatchObject({ withheld: false, census: 35 })
    })

    it('publishes the later census when no schema 1 batch exists', () => {
      expect(reasonAfter(0, 30)).toMatchObject({ withheld: false, census: 30 })
    })

    it('publishes the later census when schema 1 alone is at least k', () => {
      expect(reasonAfter(K, 30)).toMatchObject({ withheld: false, census: 30 })
      expect(reasonAfter(25, 30)).toMatchObject({ withheld: false, census: 30 })
    })

    it('compares a third version with every published earlier one, not only the first', () => {
      const three: Record<string, RateGroup> = {
        ...GROUPS,
        third: { kind: 'independent', since: 3, flags: ['third.flag'] },
      }
      // Censuses: v1+ = 41, v2+ = 21, v3+ = 20. v1 to v2 is 20, safe; v2 to v3 is 1.
      const rates = flagRates(three, census([1, 20], [2, 1], [3, 20]), NONE, K)

      expect(find(rates, 'reason.a')).toMatchObject({ withheld: false, census: 21 })
      expect(find(rates, 'third.flag')).toMatchObject({ withheld: true, reason: 'derivable' })
    })

    it('does not compare against a version it withheld', () => {
      const three: Record<string, RateGroup> = {
        ...GROUPS,
        third: { kind: 'independent', since: 3, flags: ['third.flag'] },
      }
      // Censuses: v1+ = 42, v2+ = 37, v3+ = 22. v2+ is 5 from v1+, so it is
      // withheld. v3+ is 20 from v1+, safe, and 15 from v2+, which is not
      // published and so is not compared.
      const rates = flagRates(three, census([1, 5], [2, 15], [3, 22]), NONE, K)

      expect(find(rates, 'reason.a')).toMatchObject({ withheld: true, reason: 'derivable' })
      expect(find(rates, 'third.flag')).toMatchObject({ withheld: false, census: 22 })
    })
  })
})
