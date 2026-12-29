import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { incrementQuality, type QualityCounter } from '../../src/ingest/store'
import { activeInstallations } from '../../src/public/active-installations'
import { dataQuality, K } from '../../src/public/common'
import { featureUsage } from '../../src/public/feature-usage'
import { retention } from '../../src/public/retention'
import { stateFlags } from '../../src/public/state-flags'
import { TODAY } from '../helpers'

// These tests call the metric functions on D1 directly and seed the aggregate
// tables with SQL, so each case states exactly the rows it depends on.

async function seedInstallations(
  periodKind: 'day' | 'month',
  period: string,
  installations: number,
  dimensions: { osFamily?: string; cohortMonth?: string } = {},
) {
  await env.DB.prepare(
    `INSERT INTO active_installations
       (period_kind, period, cohort_month, os_family, cpu_arch, app_version, installations)
     VALUES (?, ?, ?, ?, 'x86_64', '1.12.0', ?)`,
  )
    .bind(
      periodKind,
      period,
      dimensions.cohortMonth ?? '2026-12',
      dimensions.osFamily ?? 'windows',
      installations,
    )
    .run()
}

async function seedEvent(day: string, name: string, osFamily: string, total: number) {
  await env.DB.prepare(
    'INSERT INTO event_counters (day, name, os_family, total) VALUES (?, ?, ?, ?)',
  )
    .bind(day, name, osFamily, total)
    .run()
}

async function seedCensus(day: string, osFamily: string, batches: number, schemaVersion = 1) {
  await env.DB.prepare(
    'INSERT INTO flag_census (day, os_family, schema_version, batches) VALUES (?, ?, ?, ?)',
  )
    .bind(day, osFamily, schemaVersion, batches)
    .run()
}

async function seedFlagTotal(
  day: string,
  name: string,
  osFamily: string,
  total: number,
  schemaVersion = 1,
) {
  await env.DB.prepare(
    'INSERT INTO flag_totals (day, name, os_family, schema_version, total) VALUES (?, ?, ?, ?, ?)',
  )
    .bind(day, name, osFamily, schemaVersion, total)
    .run()
}

async function markSuspect(periodKind: 'day' | 'month', period: string, reason: string) {
  await env.DB.prepare(
    `INSERT INTO suspect_periods (period_kind, period, reason, marked_on)
     VALUES (?, ?, ?, '2026-12-10')`,
  )
    .bind(periodKind, period, reason)
    .run()
}

describe('dataQuality', () => {
  it('maps every stored counter to its published field', async () => {
    const counters: QualityCounter[] = [
      'accepted',
      'repeated_batch_id',
      'repeated_batch_id',
      'invalid',
      'too_large',
      'too_large',
      'too_large',
      'rate_limited',
      'outside_day_window',
      'unsupported_media_type',
    ]
    for (const counter of counters) await incrementQuality(env.DB, TODAY, counter)

    const quality = await dataQuality(env.DB, { from: TODAY, to: TODAY })
    expect(quality.counters).toEqual([
      {
        day: TODAY,
        accepted: 1,
        repeatedBatchId: 2,
        invalid: 1,
        tooLarge: 3,
        rateLimited: 1,
        outsideDayWindow: 1,
        unsupportedMediaType: 1,
      },
    ])
  })

  it('lists days in order and only those inside the range', async () => {
    for (const day of ['2026-12-05', '2026-12-03', '2026-12-02', '2026-12-06']) {
      await incrementQuality(env.DB, day, 'accepted')
    }
    const quality = await dataQuality(env.DB, { from: '2026-12-03', to: '2026-12-05' })
    expect(quality.counters.map(({ day }) => day)).toEqual(['2026-12-03', '2026-12-05'])
  })

  it('returns day marks in the range and month marks of the months it touches', async () => {
    await markSuspect('day', '2026-12-04', 'inside')
    await markSuspect('day', '2026-12-10', 'outside')
    await markSuspect('month', '2026-11', 'first month')
    await markSuspect('month', '2026-12', 'last month')
    await markSuspect('month', '2027-01', 'later month')

    const quality = await dataQuality(env.DB, { from: '2026-11-30', to: '2026-12-04' })
    expect(quality.suspectPeriods.map(({ reason }) => reason)).toEqual([
      'first month',
      'last month',
      'inside',
    ])
    expect(quality.suspectPeriods[0]).toEqual({
      periodKind: 'month',
      period: '2026-11',
      reason: 'first month',
      markedOn: '2026-12-10',
    })
  })
})

describe('activeInstallations', () => {
  it('names the metric by period kind', async () => {
    const day = await activeInstallations(
      env.DB,
      'day',
      { from: TODAY, to: TODAY },
      TODAY,
      '2026-12',
    )
    const month = await activeInstallations(
      env.DB,
      'month',
      { from: '2026-12', to: '2026-12' },
      TODAY,
      '2026-12',
    )
    expect(day).toMatchObject({ metric: 'Daily Active Installations', periodKind: 'day', k: K })
    expect(month).toMatchObject({ metric: 'Monthly Active Installations', periodKind: 'month' })
    expect(day.launchCohort).toBe('2026-12')
  })

  it('lists every month of a month range and reads quality for its days', async () => {
    await seedInstallations('month', '2026-11', 5)
    await seedInstallations('month', '2027-01', 7)
    await incrementQuality(env.DB, '2026-11-15', 'accepted')
    await incrementQuality(env.DB, '2027-01-31', 'accepted')
    await incrementQuality(env.DB, '2027-02-01', 'accepted')

    const response = await activeInstallations(
      env.DB,
      'month',
      { from: '2026-11', to: '2027-01' },
      '2027-01-10',
      '2026-11',
    )
    expect(response.periods.map(({ period, total, final }) => ({ period, total, final }))).toEqual([
      { period: '2026-11', total: 5, final: true },
      { period: '2026-12', total: 0, final: true },
      { period: '2027-01', total: 7, final: false },
    ])
    expect(response.dataQuality.counters.map(({ day }) => day)).toEqual([
      '2026-11-15',
      '2027-01-31',
    ])
  })

  it('sorts breakdown values and sums each one across rows', async () => {
    await seedInstallations('day', TODAY, 15, { osFamily: 'windows', cohortMonth: '2026-12' })
    await seedInstallations('day', TODAY, 10, { osFamily: 'windows', cohortMonth: '2027-01' })
    await seedInstallations('day', TODAY, 20, { osFamily: 'linux', cohortMonth: '2026-12' })
    await seedInstallations('day', TODAY, 20, { osFamily: 'macos', cohortMonth: '2026-12' })

    const response = await activeInstallations(
      env.DB,
      'day',
      { from: TODAY, to: TODAY },
      TODAY,
      '2026-12',
    )
    const [period] = response.periods
    expect(period?.total).toBe(65)
    expect(period?.breakdowns.osFamily).toEqual([
      { value: 'linux', installations: 20 },
      { value: 'macos', installations: 20 },
      { value: 'windows', installations: 25 },
    ])
    // 2027-01 alone has 10 installations: 1 to k - 1 withheld, so the dimension is empty.
    expect(period?.breakdowns.cohortMonth).toEqual([])
  })
})

describe('featureUsage', () => {
  it('lists every day of the range with only that day’s events', async () => {
    await seedEvent('2026-12-02', 'screen_view.usage', 'windows', 4)
    await seedEvent(TODAY, 'screen_view.settings', 'windows', 6)

    const response = await featureUsage(env.DB, { from: '2026-12-02', to: TODAY }, TODAY)
    expect(response.days.map(({ day, events }) => [day, events.map(({ name }) => name)])).toEqual([
      ['2026-12-02', ['screen_view.usage']],
      ['2026-12-03', []],
      [TODAY, ['screen_view.settings']],
    ])
  })

  it('publishes the OS split when no family with the event is below k', async () => {
    await seedInstallations('day', TODAY, K, { osFamily: 'windows' })
    await seedInstallations('day', TODAY, K, { osFamily: 'linux' })
    await seedEvent(TODAY, 'screen_view.usage', 'windows', 4)
    await seedEvent(TODAY, 'screen_view.usage', 'linux', 3)

    const response = await featureUsage(env.DB, { from: TODAY, to: TODAY }, TODAY)
    expect(response.days[0]?.events).toEqual([
      {
        name: 'screen_view.usage',
        total: 7,
        byOsFamily: [
          { osFamily: 'linux', total: 3 },
          { osFamily: 'windows', total: 4 },
        ],
      },
    ])
  })

  it('withholds the split when a family has the event but no installation that day', async () => {
    await seedInstallations('day', TODAY, K, { osFamily: 'windows' })
    await seedEvent(TODAY, 'screen_view.usage', 'windows', 4)
    await seedEvent(TODAY, 'screen_view.usage', 'linux', 3)

    const response = await featureUsage(env.DB, { from: TODAY, to: TODAY }, TODAY)
    expect(response.days[0]?.events[0]).toEqual({
      name: 'screen_view.usage',
      total: 7,
      byOsFamily: [],
    })
  })

  it('carries each day’s suspect mark', async () => {
    await markSuspect('day', TODAY, 'spike')
    const response = await featureUsage(env.DB, { from: '2026-12-03', to: TODAY }, TODAY)
    expect(response.days.map(({ suspect }) => suspect)).toEqual([null, 'spike'])
  })
})

describe('stateFlags', () => {
  it('lists each day with a census, with its own suspect mark', async () => {
    await seedCensus('2026-12-03', 'windows', K)
    await seedCensus(TODAY, 'windows', K)
    await markSuspect('day', TODAY, 'spike')

    const response = await stateFlags(env.DB, { from: '2026-12-03', to: TODAY }, TODAY)
    expect(response.days.map(({ day, suspect }) => [day, suspect])).toEqual([
      ['2026-12-03', null],
      [TODAY, 'spike'],
    ])
  })

  it('publishes Daily Active Installations from exactly k', async () => {
    await seedCensus(TODAY, 'linux', K)
    await seedInstallations('day', TODAY, K, { osFamily: 'linux' })

    const response = await stateFlags(env.DB, { from: TODAY, to: TODAY }, TODAY)
    expect(response.days[0]).toMatchObject({
      osFamily: 'linux',
      withheld: false,
      census: K,
      dailyActiveInstallations: K,
      coverage: 1,
      coverageAboveOne: false,
    })
  })

  it('withholds Daily Active Installations below k but still signals coverage above one', async () => {
    await seedCensus(TODAY, 'macos', K)
    await seedInstallations('day', TODAY, K - 1, { osFamily: 'macos' })

    const response = await stateFlags(env.DB, { from: TODAY, to: TODAY }, TODAY)
    expect(response.days[0]).toMatchObject({
      osFamily: 'macos',
      dailyActiveInstallations: null,
      coverage: null,
      coverageAboveOne: true,
    })
  })
})

describe('stateFlags across schema versions', () => {
  const range = { from: TODAY, to: TODAY }
  const REASON = 'provider_not_answered.superio.no_chip'

  async function windowsFlags() {
    const response = await stateFlags(env.DB, range, TODAY)
    const [day] = response.days
    if (day === undefined || day.withheld) throw new Error('expected a published Windows row')
    return day
  }

  it('reads a v1 flag over the summed census and a reason over the schema 2 census only', async () => {
    await seedCensus(TODAY, 'windows', 30, 1)
    await seedCensus(TODAY, 'windows', 40, 2)
    await seedFlagTotal(TODAY, 'provider_available.superio', 'windows', 15, 1)
    await seedFlagTotal(TODAY, 'provider_available.superio', 'windows', 10, 2)
    await seedFlagTotal(TODAY, REASON, 'windows', 20, 2)

    const day = await windowsFlags()
    const rate = (name: string) => day.flags.find((flag) => flag.name === name)

    expect(day.census).toBe(70)
    expect(rate('provider_available.superio')).toMatchObject({
      sinceSchema: 1,
      withheld: false,
      census: 70,
      total: 25,
    })
    expect(rate(REASON)).toMatchObject({
      sinceSchema: 2,
      withheld: false,
      census: 40,
      total: 20,
      rate: 0.5,
    })
  })

  it('withholds a reason as below_k when no schema 2 batch exists, and lists it anyway', async () => {
    await seedCensus(TODAY, 'windows', 30, 1)

    const day = await windowsFlags()

    expect(day.flags.find((flag) => flag.name === REASON)).toEqual({
      name: REASON,
      group: 'provider_not_answered.superio',
      sinceSchema: 2,
      withheld: true,
      reason: 'below_k',
    })
  })

  it('withholds the reason breakdown as derivable while few schema 1 batches remain, and keeps provider_available', async () => {
    await seedCensus(TODAY, 'windows', K / 4, 1)
    await seedCensus(TODAY, 'windows', K + 10, 2)
    await seedFlagTotal(TODAY, REASON, 'windows', 3, 2)
    await seedFlagTotal(TODAY, 'provider_available.superio', 'windows', 3, 2)

    const day = await windowsFlags()

    expect(day.flags.find((flag) => flag.name === REASON)).toMatchObject({
      withheld: true,
      reason: 'derivable',
    })
    expect(day.flags.find((flag) => flag.name === 'provider_available.superio')).toMatchObject({
      withheld: false,
    })
  })

  it('never publishes a per-schema census or total', async () => {
    await seedCensus(TODAY, 'windows', 30, 1)
    await seedCensus(TODAY, 'windows', 40, 2)

    const day = await windowsFlags()

    expect(Object.keys(day).sort()).toEqual([
      'census',
      'coverage',
      'coverageAboveOne',
      'dailyActiveInstallations',
      'day',
      'final',
      'flags',
      'osFamily',
      'suspect',
      'withheld',
    ])
    for (const flag of day.flags) {
      expect(Object.keys(flag)).not.toContain('schemaVersion')
      expect(Object.keys(flag)).not.toContain('bySchema')
    }
  })

  it('publishes no provider rate for an OS family that does not sample the provider', async () => {
    await seedCensus(TODAY, 'macos', 30, 2)

    const response = await stateFlags(env.DB, range, TODAY)
    const [day] = response.days
    if (day === undefined || day.withheld) throw new Error('expected a published row')

    expect(day.flags.some((flag) => flag.group.startsWith('provider_'))).toBe(false)
  })
})

describe('retention', () => {
  it('publishes an unsuppressed cohort with its own and each later month’s suspect mark', async () => {
    await seedInstallations('month', '2026-12', K, { cohortMonth: '2026-12' })
    await seedInstallations('month', '2027-01', 10, { cohortMonth: '2026-12' })
    await markSuspect('month', '2026-12', 'launch burst')
    await markSuspect('month', '2027-01', 'outage')

    const response = await retention(
      env.DB,
      { from: '2026-12', to: '2027-01' },
      '2027-01-10',
      '2026-12',
    )
    expect(response.versionChangeMonths).toEqual(['2026-12'])
    expect(response.cohorts).toEqual([
      {
        cohort: '2026-12',
        suppressed: false,
        size: K,
        launchCohort: true,
        suspect: 'launch burst',
        months: [
          {
            month: '2027-01',
            final: false,
            active: 10,
            retention: 0.5,
            versionChange: false,
            suspect: 'outage',
          },
        ],
      },
    ])
  })
})
