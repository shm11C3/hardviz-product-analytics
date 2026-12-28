import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/app'
import {
  batch,
  batchV2,
  batchV3,
  COMPLETE_FLAGS,
  postBatch,
  randomToken,
  rows,
  TODAY,
} from './helpers'

/** GETs a public endpoint on an app whose clock reads noon UTC of `today`. */
async function get<T = Record<string, unknown>>(path: string, today = TODAY) {
  const now = new Date(`${today}T12:00:00Z`)
  const response = await createApp({ now: () => now }).request(`/v1/public${path}`, {}, env)
  return { response, body: (await response.json()) as T }
}

/** Posts `count` installations, each with its own tokens, for `day`. */
async function installations(
  count: number,
  overrides: Record<string, unknown> = {},
  day = TODAY,
  withMonthToken = true,
) {
  for (let index = 0; index < count; index++) {
    const response = await postBatch(
      batch({
        ...overrides,
        installation: {
          day,
          month: day.slice(0, 7),
          ...(withMonthToken ? { monthToken: randomToken() } : {}),
        },
      }),
      { today: day },
    )
    expect(response.status).toBe(202)
  }
}

interface Period {
  period: string
  final: boolean
  total: number
  breakdowns: Record<string, { value: string; installations: number }[]>
  suspect: string | null
}

describe('GET /v1/public/active-installations', () => {
  it('publishes period totals at any size and breakdowns only from k', async () => {
    await installations(20, { osFamily: 'windows' })
    await installations(10, { osFamily: 'linux', appVersion: '1.13.0' })
    await installations(10, { osFamily: 'macos', cpuArch: 'aarch64', appVersion: '1.13.0' })

    const { response, body } = await get<{ periods: Period[]; metric: string; isNot: string }>(
      `/active-installations?from=${TODAY}&to=${TODAY}`,
    )
    expect(response.status).toBe(200)
    expect(body.metric).toBe('Daily Active Installations')
    expect(body.isNot).toContain('Daily active users')

    const [day] = body.periods
    expect(day?.total).toBe(40)
    // Linux and macOS are withheld; together they cover k installations.
    expect(day?.breakdowns.osFamily).toEqual([{ value: 'windows', installations: 20 }])
    expect(day?.breakdowns.appVersion).toEqual([
      { value: '1.12.0', installations: 20 },
      { value: '1.13.0', installations: 20 },
    ])
    // aarch64 alone (10) would be total minus x86_64, so the dimension is withheld.
    expect(day?.breakdowns.cpuArch).toEqual([])
    expect(day?.breakdowns.cohortMonth).toEqual([{ value: '2026-12', installations: 40 }])
  })

  // total minus the published values must not reveal a group below k.
  it('withholds a whole dimension whose withheld values cover 1 to k - 1', async () => {
    await installations(20, { osFamily: 'windows' })
    await installations(3, { osFamily: 'linux', appVersion: '1.13.0' })

    const { body } = await get<{ periods: Period[] }>(
      `/active-installations?from=${TODAY}&to=${TODAY}`,
    )
    const [day] = body.periods
    expect(day?.total).toBe(23)
    expect(day?.breakdowns.osFamily).toEqual([])
    expect(day?.breakdowns.appVersion).toEqual([])
    expect(day?.breakdowns.cpuArch).toEqual([{ value: 'x86_64', installations: 23 }])
  })

  it('publishes a small total with every breakdown withheld', async () => {
    await installations(3)
    const { body } = await get<{ periods: Period[] }>(
      `/active-installations?from=${TODAY}&to=${TODAY}`,
    )
    expect(body.periods[0]?.total).toBe(3)
    expect(Object.values(body.periods[0]?.breakdowns ?? {}).flat()).toEqual([])
  })

  it('counts monthly installations from month tokens and marks open periods', async () => {
    await installations(2)
    await installations(4, {}, '2026-12-05', false)

    const month = await get<{ periods: Period[] }>(
      '/active-installations?period=month&from=2026-12&to=2026-12',
      '2026-12-05',
    )
    expect(month.body.periods).toMatchObject([{ period: '2026-12', total: 2, final: false }])

    const days = await get<{ periods: Period[] }>(
      '/active-installations?from=2026-12-01&to=2026-12-05',
      '2026-12-05',
    )
    expect(days.body.periods.map(({ period, total, final }) => [period, total, final])).toEqual([
      ['2026-12-01', 0, true],
      ['2026-12-02', 0, true],
      ['2026-12-03', 0, false],
      ['2026-12-04', 2, false],
      ['2026-12-05', 4, false],
    ])
  })

  it('rejects an unknown period kind or an oversized range', async () => {
    for (const query of [
      'period=week',
      'from=2026-12-05&to=2026-12-04',
      'from=2025-01-01&to=2026-12-04',
      'from=2026-13',
    ]) {
      const { response, body } = await get(`/active-installations?${query}`)
      expect(response.status).toBe(400)
      expect(body).toEqual({ error: 'invalid_query' })
    }
  })
})

interface Cohort {
  cohort: string
  suppressed: boolean
  size?: number
  launchCohort?: boolean
  months?: { month: string; active: number; retention: number }[]
}

describe('GET /v1/public/retention', () => {
  // Design verification row "Retention derived without linking": each
  // installation sends a fresh month token every month, as the client does.
  it('derives the cohort matrix from tokens that differ every month', async () => {
    const months = [
      { day: '2026-12-10', cohorts: { '2026-12': 30 } },
      { day: '2027-01-10', cohorts: { '2026-12': 24, '2027-01': 25 } },
      { day: '2027-02-10', cohorts: { '2026-12': 21, '2027-01': 20 } },
    ]
    for (const { day, cohorts } of months) {
      for (const [cohortMonth, count] of Object.entries(cohorts)) {
        await installations(count, { cohortMonth }, day)
      }
    }

    const tokens = await rows<{ token: string }>(
      "SELECT token FROM installation_tokens WHERE period_kind = 'month'",
    )
    expect(new Set(tokens.map(({ token }) => token)).size).toBe(30 + 24 + 25 + 21 + 20)

    const { body } = await get<{ cohorts: Cohort[]; launchCohort: string }>(
      '/retention?from=2026-12&to=2027-02',
      '2027-02-10',
    )
    expect(body.launchCohort).toBe('2026-12')
    expect(body.cohorts).toEqual([
      expect.objectContaining({
        cohort: '2026-12',
        size: 30,
        launchCohort: true,
        months: [
          expect.objectContaining({ month: '2027-01', active: 24, retention: 0.8 }),
          expect.objectContaining({ month: '2027-02', active: 21, retention: 0.7 }),
        ],
      }),
      expect.objectContaining({
        cohort: '2027-01',
        size: 25,
        launchCohort: false,
        months: [expect.objectContaining({ month: '2027-02', active: 20, retention: 0.8 })],
      }),
    ])
  })

  it('publishes no retention row for a cohort below k', async () => {
    await installations(19, { cohortMonth: '2026-12' }, '2026-12-10')
    await installations(19, { cohortMonth: '2026-12' }, '2027-01-10')

    const { body } = await get<{ cohorts: Cohort[] }>(
      '/retention?from=2026-12&to=2027-01',
      '2027-01-10',
    )
    expect(body.cohorts).toEqual([{ cohort: '2026-12', suppressed: true }])
  })

  it('publishes a retention value above 1 unclamped', async () => {
    await installations(20, { cohortMonth: '2026-12' }, '2026-12-10')
    await installations(25, { cohortMonth: '2026-12' }, '2027-01-10')

    const { body } = await get<{ cohorts: Cohort[] }>(
      '/retention?from=2026-12&to=2027-01',
      '2027-01-10',
    )
    expect(body.cohorts[0]?.months).toEqual([
      expect.objectContaining({ month: '2027-01', active: 25, retention: 1.25 }),
    ])
  })
})

interface FlagDay {
  day: string
  osFamily: string
  withheld: boolean
  census?: number
  dailyActiveInstallations?: number | null
  coverage?: number | null
  coverageAboveOne?: boolean
  flags?: {
    name: string
    group: string
    sinceSchema: number
    withheld: boolean
    reason?: string
    census?: number
    total?: number
    rate?: number
  }[]
}

describe('GET /v1/public/state-flags', () => {
  it('computes each rate over the Flag Census, not Active Installations', async () => {
    // 25 Windows installations are active; 20 of them sent a flag set.
    await installations(5, { osFamily: 'windows' })
    for (let index = 0; index < 20; index++) {
      const flags = [
        index < 15 ? 'navigation.grouped' : 'navigation.classic',
        'view.performance.panels',
        'hardware.cpu_vendor.amd',
        ...(index < 5 ? ['feature_on.tray_widget', 'provider_available.superio'] : []),
        ...(index < 2 ? ['hardware.gpu_vendor.amd', 'hardware.gpu_vendor.nvidia'] : []),
      ]
      expect((await postBatch(batch({ flags }))).status).toBe(202)
    }

    const { body } = await get<{ days: FlagDay[]; metric: string }>(
      `/state-flags?from=${TODAY}&to=${TODAY}`,
    )
    expect(body.metric).toBe('State Flag rates')
    const [windows] = body.days
    expect(windows).toMatchObject({
      osFamily: 'windows',
      withheld: false,
      census: 20,
      dailyActiveInstallations: 25,
      coverage: 0.8,
      coverageAboveOne: false,
    })
    const rate = (name: string) => windows?.flags?.find((flag) => flag.name === name)?.rate
    expect(rate('feature_on.tray_widget')).toBe(0.25)
    expect(rate('feature_on.hardware_archive')).toBe(0)
    expect(rate('provider_available.superio')).toBe(0.25)
    expect(rate('hardware.gpu_vendor.nvidia')).toBe(0.1)

    // Exclusive groups share the census; their rates sum to 1.
    for (const group of ['navigation', 'view.performance', 'hardware.cpu_vendor']) {
      const shares = windows?.flags?.filter((flag) => flag.group === group) ?? []
      expect(shares.reduce((sum, flag) => sum + (flag.rate ?? 0), 0)).toBeCloseTo(1)
    }
  })

  it('reads a schema 2 reason over the schema 2 census, beside a v1 flag over the summed census', async () => {
    // 20 schema 1 Windows batches and 20 schema 2 ones, 5 of which did not answer.
    for (let index = 0; index < 20; index++) {
      expect((await postBatch(batch({ flags: COMPLETE_FLAGS }))).status).toBe(202)
      const outcome =
        index < 5 ? 'provider_not_answered.superio.no_chip' : 'provider_available.superio'
      expect(
        (
          await postBatch(
            batchV2({ flags: [...COMPLETE_FLAGS, 'provider_available.pawnio_cpu', outcome] }),
          )
        ).status,
      ).toBe(202)
    }

    const { body } = await get<{ days: FlagDay[] }>(`/state-flags?from=${TODAY}&to=${TODAY}`)
    const [windows] = body.days
    const flag = (name: string) => windows?.flags?.find((candidate) => candidate.name === name)

    expect(windows?.census).toBe(40)
    expect(flag('navigation.grouped')).toMatchObject({ census: 40, total: 40, rate: 1 })
    expect(flag('provider_not_answered.superio.no_chip')).toMatchObject({
      sinceSchema: 2,
      withheld: false,
      census: 20,
      total: 5,
      rate: 0.25,
    })
    // Schema 1 batches carry no provider_available flag; the rate stays over the summed census.
    expect(flag('provider_available.superio')).toMatchObject({ census: 40, total: 15, rate: 0.375 })
  })

  it('reads the database breakdown over schema 3 batches only', async () => {
    for (let index = 0; index < 20; index++) {
      await postBatch(batchV2())
      const database = index < 15 ? 'database.sqlite' : 'database.duckdb'
      const { flags } = batchV2() as { flags: string[] }
      expect((await postBatch(batchV3({ flags: [...flags, database] }))).status).toBe(202)
    }

    const { body } = await get<{ days: FlagDay[] }>(`/state-flags?from=${TODAY}&to=${TODAY}`)
    const flag = (name: string) => body.days[0]?.flags?.find((candidate) => candidate.name === name)
    expect(body.days[0]?.census).toBe(40)
    expect(flag('database.sqlite')).toMatchObject({ sinceSchema: 3, census: 20, rate: 0.75 })
    expect(flag('database.duckdb')).toMatchObject({ sinceSchema: 3, census: 20, rate: 0.25 })
    expect(flag('database.unavailable')).toMatchObject({ census: 20, total: 0, rate: 0 })
  })

  it('withholds a day and OS family whose census is below k', async () => {
    for (let index = 0; index < 19; index++) {
      await postBatch(batch({ osFamily: 'linux', flags: COMPLETE_FLAGS }))
    }
    const { body } = await get<{ days: FlagDay[] }>(`/state-flags?from=${TODAY}&to=${TODAY}`)
    expect(body.days).toEqual([{ day: TODAY, osFamily: 'linux', withheld: true, suspect: null }])
  })

  it('has no provider rate outside Windows and signals coverage above 1', async () => {
    // 20 flag sets from macOS, but only 2 distinct day tokens: coverage > 1.
    const dayTokens = [randomToken(), randomToken()]
    for (let index = 0; index < 20; index++) {
      await postBatch(
        batch({
          osFamily: 'macos',
          installation: { dayToken: dayTokens[index % 2] },
          flags: COMPLETE_FLAGS,
        }),
      )
    }
    const { body } = await get<{ days: FlagDay[] }>(`/state-flags?from=${TODAY}&to=${TODAY}`)
    const [macos] = body.days
    expect(macos).toMatchObject({
      census: 20,
      dailyActiveInstallations: null,
      coverage: null,
      coverageAboveOne: true,
    })
    expect(macos?.flags?.some((flag) => flag.group === 'provider_available')).toBe(false)
  })
})

describe('GET /v1/public/feature-usage', () => {
  it('publishes daily event totals and OS breakdowns only from k installations', async () => {
    const counters = [{ day: TODAY, name: 'screen_view.performance', count: 2 }]
    await installations(20, { osFamily: 'windows', counters })
    await installations(10, { osFamily: 'linux', counters })
    await installations(10, { osFamily: 'macos', counters })

    const { body } = await get<{
      metric: string
      days: { day: string; events: unknown[] }[]
    }>(`/feature-usage?from=${TODAY}&to=${TODAY}`)
    expect(body.metric).toBe('Product Event totals')
    expect(body.days[0]?.events).toEqual([
      {
        name: 'screen_view.performance',
        total: 80,
        byOsFamily: [{ osFamily: 'windows', total: 40 }],
      },
    ])
  })

  // total minus the published split must not reveal a group below k.
  it('withholds the OS split when the withheld OS families cover 1 to k - 1', async () => {
    const counters = [{ day: TODAY, name: 'screen_view.performance', count: 2 }]
    await installations(20, { osFamily: 'windows', counters })
    await installations(1, { osFamily: 'linux', counters })

    const { body } = await get<{ days: { events: unknown[] }[] }>(
      `/feature-usage?from=${TODAY}&to=${TODAY}`,
    )
    expect(body.days[0]?.events).toEqual([
      { name: 'screen_view.performance', total: 42, byOsFamily: [] },
    ])
  })

  // The check is per event: Linux and macOS together reach k, but each event
  // is withheld for only one of them.
  it('checks the withheld OS families of each event on its own', async () => {
    const event = (name: string) => [{ day: TODAY, name, count: 3 }]
    await installations(20, {
      osFamily: 'windows',
      counters: [...event('screen_view.usage'), ...event('screen_view.settings')],
    })
    await installations(10, { osFamily: 'linux', counters: event('screen_view.usage') })
    await installations(10, { osFamily: 'macos', counters: event('screen_view.settings') })

    const { body } = await get<{ days: { events: { name: string; byOsFamily: unknown[] }[] }[] }>(
      `/feature-usage?from=${TODAY}&to=${TODAY}`,
    )
    expect(body.days[0]?.events.map(({ name, byOsFamily }) => [name, byOsFamily])).toEqual([
      ['screen_view.settings', []],
      ['screen_view.usage', []],
    ])
  })

  it('withholds the OS split when a family has events but no installations that day', async () => {
    await installations(20, { osFamily: 'windows' })
    // A batch for today carrying yesterday's counter: no Linux installation yesterday.
    await installations(20, {
      osFamily: 'windows',
      counters: [{ day: '2026-12-03', name: 'screen_view.usage', count: 1 }],
    })
    await installations(1, {
      osFamily: 'linux',
      counters: [{ day: '2026-12-03', name: 'screen_view.usage', count: 5 }],
    })

    const { body } = await get<{ days: { events: { byOsFamily: unknown[] }[] }[] }>(
      '/feature-usage?from=2026-12-03&to=2026-12-03',
    )
    expect(body.days[0]?.events[0]?.byOsFamily).toEqual([])
  })
})

describe('data quality beside every metric', () => {
  it('publishes quality counters and suspect marks with the rows they qualify', async () => {
    await installations(1)
    await postBatch(batch({ osFamily: 'freebsd' }))
    await env.DB.prepare(
      `INSERT INTO suspect_periods (period_kind, period, reason, marked_on)
       VALUES ('month', '2026-12', 'Burst of one app version', '2026-12-06')`,
    ).run()

    const range = `from=${TODAY}&to=${TODAY}`
    for (const path of [
      `/active-installations?${range}`,
      `/feature-usage?${range}`,
      `/state-flags?${range}`,
      '/retention?from=2026-12&to=2026-12',
    ]) {
      const { body } = await get<{ dataQuality: Record<string, unknown[]> }>(path)
      expect(body.dataQuality.counters).toContainEqual({
        day: TODAY,
        accepted: 1,
        repeatedBatchId: 0,
        invalid: 1,
        tooLarge: 0,
        rateLimited: 0,
        outsideDayWindow: 0,
        unsupportedMediaType: 0,
      })
      expect(body.dataQuality.suspectPeriods).toEqual([
        {
          periodKind: 'month',
          period: '2026-12',
          reason: 'Burst of one app version',
          markedOn: '2026-12-06',
        },
      ])
    }

    const { body } = await get<{ periods: Period[] }>(`/active-installations?${range}`)
    expect(body.periods[0]?.suspect).toBe('Burst of one app version')
  })

  it('exposes no token or batch id', async () => {
    const body = batch({ installation: { monthToken: randomToken() }, flags: COMPLETE_FLAGS })
    await postBatch(body)
    const secrets = [
      body.batchId as string,
      ...Object.values(body.installation as Record<string, string>).filter(
        (value) => value.length === 32,
      ),
    ]

    const range = `from=${TODAY}&to=${TODAY}`
    for (const path of [
      `/active-installations?${range}`,
      '/active-installations?period=month&from=2026-12&to=2026-12',
      '/retention?from=2026-12&to=2026-12',
      `/feature-usage?${range}`,
      `/state-flags?${range}`,
    ]) {
      const { response, body } = await get(path)
      expect(response.status).toBe(200)
      const text = JSON.stringify(body)
      expect(response.headers.get('Cache-Control')).toBe('public, max-age=300')
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*')
      for (const secret of secrets) expect(text).not.toContain(secret)
    }
  })
})
