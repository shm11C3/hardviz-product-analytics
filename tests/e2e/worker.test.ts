import { createExecutionContext } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import entry from '../../src/index'
import { batch, COMPLETE_FLAGS, randomToken, rows, TODAY } from '../helpers'

// End to end through the deployed entry point: the Worker's own fetch and
// scheduled handlers, the bindings from wrangler.jsonc (including the edge
// rate limiter), and the Worker's own clock, set here to noon UTC of TODAY.
const ORIGIN = 'https://analytics.hardviz.com'

/** The entry point's handlers; the pool's types declare only `fetch`. */
const worker = exports.default as typeof exports.default & {
  scheduled(options: { scheduledTime: Date; cron: string }): Promise<unknown>
}

function post(body: unknown, headers: Record<string, string> = {}) {
  return worker.fetch(`${ORIGIN}/v1/batches`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

async function get<T>(path: string): Promise<T> {
  const response = await worker.fetch(`${ORIGIN}/v1/public${path}`)
  expect(response.status, path).toBe(200)
  return (await response.json()) as T
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(`${TODAY}T12:00:00Z`))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('worker end to end', () => {
  it('ingests batches and publishes them on every public endpoint', async () => {
    const counters = [{ day: TODAY, name: 'screen_view.dashboard', count: 2 }]
    for (let index = 0; index < 20; index++) {
      const body = batch({
        installation: { monthToken: randomToken() },
        flags: COMPLETE_FLAGS,
        counters,
      })
      const response = await post(body, { 'CF-Connecting-IP': `198.51.100.${index}` })
      expect(response.status).toBe(202)
      expect(await response.json()).toEqual({ status: 'accepted' })
    }

    const range = `from=${TODAY}&to=${TODAY}`
    const daily = await get<{ periods: { period: string; total: number; final: boolean }[] }>(
      `/active-installations?${range}`,
    )
    expect(daily.periods).toEqual([
      expect.objectContaining({ period: TODAY, total: 20, final: false }),
    ])

    const monthly = await get<{ periods: { period: string; total: number }[] }>(
      '/active-installations?period=month&from=2026-12&to=2026-12',
    )
    expect(monthly.periods).toEqual([expect.objectContaining({ period: '2026-12', total: 20 })])

    const usage = await get<{ days: { events: unknown[] }[] }>(`/feature-usage?${range}`)
    expect(usage.days[0]?.events).toEqual([
      {
        name: 'screen_view.dashboard',
        total: 40,
        byOsFamily: [{ osFamily: 'windows', total: 40 }],
      },
    ])

    const flags = await get<{
      days: { census: number; flags: { name: string; rate: number }[] }[]
    }>(`/state-flags?${range}`)
    expect(flags.days[0]?.census).toBe(20)
    expect(flags.days[0]?.flags).toContainEqual(
      expect.objectContaining({ name: 'navigation.grouped', rate: 1 }),
    )

    const retention = await get<{ cohorts: unknown[] }>('/retention?from=2026-12&to=2026-12')
    expect(retention.cohorts).toEqual([
      expect.objectContaining({ cohort: '2026-12', size: 20, launchCohort: true }),
    ])
  })

  it('judges the day window by the Worker’s own UTC clock', async () => {
    const day = '2026-12-01'
    const early = batch({ installation: { day, month: '2026-12' } })
    const response = await post(early)
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'outside_day_window' })

    vi.setSystemTime(new Date('2026-12-03T00:00:00Z'))
    expect((await post(batch({ installation: { day, month: '2026-12' } }))).status).toBe(202)
  })

  it('acknowledges a retried batch once and counts it once', async () => {
    const body = batch()
    expect((await post(body)).status).toBe(202)
    expect((await post(body)).status).toBe(202)
    expect(
      await rows(
        'SELECT counter, value FROM quality_counters WHERE day = ? ORDER BY counter',
        TODAY,
      ),
    ).toEqual([
      { counter: 'accepted', value: 1 },
      { counter: 'repeated_batch_id', value: 1 },
    ])
  })

  it('applies retention from the scheduled handler', async () => {
    const dayToken = randomToken()
    expect((await post(batch({ installation: { dayToken } }))).status).toBe(202)
    expect(await rows('SELECT token FROM installation_tokens')).toEqual([{ token: dayToken }])

    // Day + 2 keeps the token; day + 3 deletes it.
    await worker.scheduled({
      scheduledTime: new Date('2026-12-06T23:59:00Z'),
      cron: '15 0 * * *',
    })
    expect(await rows('SELECT token FROM installation_tokens')).toEqual([{ token: dayToken }])
    await worker.scheduled({
      scheduledTime: new Date('2026-12-07T00:15:00Z'),
      cron: '15 0 * * *',
    })
    expect(await rows('SELECT token FROM installation_tokens')).toEqual([])
  })

  // The pool serves `exports.default` from its own copy of the entry module;
  // calling the imported one exercises the same handler in this isolate.
  it('stamps receipts with the entry module’s own clock', async () => {
    const request = new Request(`${ORIGIN}/v1/batches`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(batch()),
    })
    const response = await entry.fetch(request, env, createExecutionContext())
    expect(response.status).toBe(202)
    expect(await rows('SELECT received_day FROM batch_ids')).toEqual([{ received_day: TODAY }])
  })
})
