import { describe, expect, it } from 'vitest'
import {
  DEFAULT_RANGE_DAYS,
  DEFAULT_RANGE_MONTHS,
  dayIsFinal,
  dayRange,
  daysOfMonths,
  InvalidQuery,
  K,
  MAX_RANGE_DAYS,
  MAX_RANGE_MONTHS,
  monthIsFinal,
  monthRange,
  type SuspectPeriod,
  suspectReason,
  withheldPartIsSafe,
} from '../../src/public/common'

const TODAY = '2026-12-04'

describe('published constants', () => {
  it('match the published thresholds and range limits', () => {
    expect(K).toBe(20)
    expect(MAX_RANGE_DAYS).toBe(366)
    expect(MAX_RANGE_MONTHS).toBe(36)
    expect(DEFAULT_RANGE_DAYS).toBe(30)
    expect(DEFAULT_RANGE_MONTHS).toBe(12)
  })
})

describe('withheldPartIsSafe', () => {
  it('allows a withheld part of zero or at least k', () => {
    expect(withheldPartIsSafe(0)).toBe(true)
    expect(withheldPartIsSafe(K)).toBe(true)
    expect(withheldPartIsSafe(K + 1)).toBe(true)
  })

  it('refuses a withheld part of 1 to k - 1', () => {
    expect(withheldPartIsSafe(1)).toBe(false)
    expect(withheldPartIsSafe(K - 1)).toBe(false)
  })
})

describe('dayRange', () => {
  it('defaults to the last 30 days, today included', () => {
    expect(dayRange({}, TODAY)).toEqual({ from: '2026-11-05', to: TODAY })
  })

  it('defaults each end on its own', () => {
    expect(dayRange({ from: '2026-12-01' }, TODAY)).toEqual({ from: '2026-12-01', to: TODAY })
    expect(dayRange({ to: '2026-11-30' }, TODAY)).toEqual({ from: '2026-11-05', to: '2026-11-30' })
  })

  it('accepts a one-day range and one of exactly 366 days', () => {
    expect(dayRange({ from: TODAY, to: TODAY }, TODAY)).toEqual({ from: TODAY, to: TODAY })
    const longest = { from: '2025-01-01', to: '2026-01-01' }
    expect(dayRange(longest, TODAY)).toEqual(longest)
  })

  it('refuses a range of 367 days', () => {
    expect(() => dayRange({ from: '2025-01-01', to: '2026-01-02' }, TODAY)).toThrow(InvalidQuery)
  })

  it('refuses a malformed or reversed range', () => {
    for (const query of [
      { from: '2026-02-30' },
      { to: '2026-12' },
      { from: '', to: TODAY },
      { from: '2026-12-05', to: '2026-12-04' },
    ]) {
      expect(() => dayRange(query, TODAY)).toThrow(InvalidQuery)
    }
  })
})

describe('monthRange', () => {
  it('defaults to the last 12 months, the current one included', () => {
    expect(monthRange({}, TODAY)).toEqual({ from: '2026-01', to: '2026-12' })
    expect(monthRange({}, '2026-01-31')).toEqual({ from: '2025-02', to: '2026-01' })
  })

  it('defaults each end on its own', () => {
    expect(monthRange({ from: '2026-06' }, TODAY)).toEqual({ from: '2026-06', to: '2026-12' })
    expect(monthRange({ to: '2026-03' }, TODAY)).toEqual({ from: '2026-01', to: '2026-03' })
  })

  it('accepts one month and exactly 36 months across years', () => {
    expect(monthRange({ from: '2026-12', to: '2026-12' }, TODAY)).toEqual({
      from: '2026-12',
      to: '2026-12',
    })
    const longest = { from: '2024-01', to: '2026-12' }
    expect(monthRange(longest, TODAY)).toEqual(longest)
    const acrossYears = { from: '2024-11', to: '2027-10' }
    expect(monthRange(acrossYears, TODAY)).toEqual(acrossYears)
  })

  it('refuses 37 months', () => {
    expect(() => monthRange({ from: '2023-12', to: '2026-12' }, TODAY)).toThrow(InvalidQuery)
    expect(() => monthRange({ from: '2024-11', to: '2027-11' }, TODAY)).toThrow(InvalidQuery)
  })

  it('refuses a malformed or reversed range', () => {
    for (const query of [
      { from: '2026-13' },
      { to: '2026-12-01' },
      { from: '2026-12', to: '2026-11' },
    ]) {
      expect(() => monthRange(query, TODAY)).toThrow(InvalidQuery)
    }
  })
})

describe('daysOfMonths', () => {
  it('spans the first day of the first month to the last day of the last', () => {
    expect(daysOfMonths({ from: '2026-11', to: '2027-02' })).toEqual({
      from: '2026-11-01',
      to: '2027-02-28',
    })
  })
})

describe('dayIsFinal and monthIsFinal', () => {
  it('finalizes a day once it is more than two days behind today', () => {
    expect(dayIsFinal('2026-12-01', TODAY)).toBe(true)
    expect(dayIsFinal('2026-12-02', TODAY)).toBe(false)
    expect(dayIsFinal(TODAY, TODAY)).toBe(false)
    expect(dayIsFinal('2026-12-05', TODAY)).toBe(false)
  })

  it('finalizes a month once its last day is final', () => {
    expect(monthIsFinal('2026-11', '2026-12-03')).toBe(true)
    expect(monthIsFinal('2026-11', '2026-12-02')).toBe(false)
    expect(monthIsFinal('2026-12', TODAY)).toBe(false)
  })
})

describe('suspectReason', () => {
  const mark = (periodKind: 'day' | 'month', period: string, reason: string): SuspectPeriod => ({
    periodKind,
    period,
    reason,
    markedOn: '2026-12-10',
  })
  const marks = [
    mark('day', '2026-12-04', 'spike'),
    mark('month', '2026-12', 'outage'),
    mark('day', '2026-11-30', 'other day'),
    mark('month', '2026-11', 'other month'),
  ]

  it('joins a day mark with its month mark', () => {
    expect(suspectReason(marks, 'day', '2026-12-04')).toBe('spike; outage')
  })

  it('applies a month mark to each of its days', () => {
    expect(suspectReason(marks, 'day', '2026-12-05')).toBe('outage')
  })

  it('applies only the month mark to a month, never a day mark', () => {
    expect(suspectReason(marks, 'month', '2026-12')).toBe('outage')
    expect(suspectReason([mark('day', '2026-12-04', 'spike')], 'month', '2026-12')).toBeNull()
  })

  it('does not apply a day mark to a month that shares its prefix', () => {
    expect(suspectReason([mark('day', '2026-12', 'odd')], 'day', '2026-12-04')).toBeNull()
  })

  it('matches the period kind as well as the period', () => {
    expect(suspectReason([mark('day', '2026-12', 'odd')], 'month', '2026-12')).toBeNull()
  })

  it('is null without a matching mark', () => {
    expect(suspectReason(marks, 'day', '2027-01-01')).toBeNull()
    expect(suspectReason([], 'month', '2026-12')).toBeNull()
  })
})
