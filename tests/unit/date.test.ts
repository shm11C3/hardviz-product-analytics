import { describe, expect, it } from 'vitest'
import {
  addDays,
  addMonths,
  daysBetween,
  enumerate,
  isUtcDay,
  isUtcMonth,
  lastDayOfMonth,
  utcDay,
  utcMonth,
} from '../../src/date'

describe('utcDay and utcMonth', () => {
  it('read the UTC calendar, not the local one', () => {
    const lateEvening = new Date('2026-12-31T23:59:59.999Z')
    expect(utcDay(lateEvening)).toBe('2026-12-31')
    expect(utcMonth(lateEvening)).toBe('2026-12')

    const offset = new Date('2027-01-01T08:30:00+09:00')
    expect(utcDay(offset)).toBe('2026-12-31')
    expect(utcMonth(offset)).toBe('2026-12')
  })
})

describe('isUtcDay', () => {
  it.each(['2026-12-04', '2024-02-29', '2000-02-29', '1970-01-01', '2026-01-31'])(
    'accepts the calendar date %s',
    (value) => {
      expect(isUtcDay(value)).toBe(true)
    },
  )

  it.each([
    ['not a leap day', '2026-02-29'],
    ['a century that is not a leap year', '1900-02-29'],
    ['day 31 of a 30-day month', '2026-04-31'],
    ['day 0', '2026-12-00'],
    ['month 13', '2026-13-01'],
    ['month 0', '2026-00-10'],
    ['a one-digit day', '2026-12-4'],
    ['a leading character', 'x2026-12-04'],
    ['a trailing character', '2026-12-04x'],
    ['a trailing newline', '2026-12-04\n'],
    ['a time of day', '2026-12-04T00:00:00Z'],
    ['a month', '2026-12'],
    ['an empty string', ''],
  ])('refuses %s', (_, value) => {
    expect(isUtcDay(value)).toBe(false)
  })
})

describe('isUtcMonth', () => {
  it.each(['1970-01', '2026-01', '2026-09', '2026-10', '2026-12', '9999-12'])(
    'accepts %s',
    (value) => {
      expect(isUtcMonth(value)).toBe(true)
    },
  )

  it.each([
    ['month 0', '2026-00'],
    ['month 13', '2026-13'],
    ['a year before 1970', '1969-12'],
    ['a one-digit month', '2026-1'],
    ['a day', '2026-12-01'],
    ['a leading space', ' 2026-12'],
    ['a trailing character', '2026-12x'],
    ['a three-digit year', '202-12'],
    ['an empty string', ''],
  ])('refuses %s', (_, value) => {
    expect(isUtcMonth(value)).toBe(false)
  })
})

describe('daysBetween', () => {
  it('counts whole days in either direction', () => {
    expect(daysBetween('2026-12-04', '2026-12-04')).toBe(0)
    expect(daysBetween('2026-12-04', '2026-12-06')).toBe(2)
    expect(daysBetween('2026-12-06', '2026-12-04')).toBe(-2)
  })

  it('crosses month, year, and leap-day boundaries', () => {
    expect(daysBetween('2026-12-31', '2027-01-01')).toBe(1)
    expect(daysBetween('2024-02-28', '2024-03-01')).toBe(2)
    expect(daysBetween('2026-01-01', '2027-01-01')).toBe(365)
    expect(daysBetween('2024-01-01', '2025-01-01')).toBe(366)
  })

  it('throws when either side is not a day', () => {
    expect(() => daysBetween('2026-02-30', '2026-12-04')).toThrow(RangeError)
    expect(() => daysBetween('2026-12-04', '2026-12')).toThrow(RangeError)
    expect(() => daysBetween('2026-12-04', '2026-12')).toThrow(
      'Not a UTC day: 2026-12-04 or 2026-12',
    )
  })
})

describe('addDays', () => {
  it('moves forwards and backwards across boundaries', () => {
    expect(addDays('2026-12-04', 0)).toBe('2026-12-04')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31')
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29')
    expect(addDays('2026-12-04', -30)).toBe('2026-11-04')
  })

  it('throws on a value that is not a day', () => {
    expect(() => addDays('2026-02-29', 1)).toThrow(RangeError)
    expect(() => addDays('2026-02-29', 1)).toThrow('Not a UTC day: 2026-02-29')
  })
})

describe('addMonths', () => {
  it('moves across year boundaries in both directions', () => {
    expect(addMonths('2026-12', 0)).toBe('2026-12')
    expect(addMonths('2026-12', 1)).toBe('2027-01')
    expect(addMonths('2027-01', -1)).toBe('2026-12')
    expect(addMonths('2026-12', -11)).toBe('2026-01')
    expect(addMonths('2026-12', 25)).toBe('2029-01')
  })
})

describe('lastDayOfMonth', () => {
  it.each([
    ['2026-12', '2026-12-31'],
    ['2026-11', '2026-11-30'],
    ['2026-02', '2026-02-28'],
    ['2024-02', '2024-02-29'],
  ])('of %s is %s', (month, last) => {
    expect(lastDayOfMonth(month)).toBe(last)
  })
})

describe('enumerate', () => {
  const nextDay = (day: string) => addDays(day, 1)

  it('includes both ends', () => {
    expect(enumerate('2026-12-30', '2027-01-02', nextDay)).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
    ])
  })

  it('yields one value for a one-value range and none for a reversed one', () => {
    expect(enumerate('2026-12-04', '2026-12-04', nextDay)).toEqual(['2026-12-04'])
    expect(enumerate('2026-12-05', '2026-12-04', nextDay)).toEqual([])
  })
})
