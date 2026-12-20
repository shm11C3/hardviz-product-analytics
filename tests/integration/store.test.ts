import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { incrementQuality, ingestBatch } from '../../src/ingest/store'
import type { Batch } from '../../src/ingest/validate'
import { applyRetention } from '../../src/retention'
import { quality, randomToken, rows, TODAY } from '../helpers'

/** A validated batch, as validateBatch returns it, for TODAY. */
function validBatch(overrides: Partial<Batch> = {}): Batch {
  return {
    schemaVersion: 1,
    consentVersion: 1,
    batchId: crypto.randomUUID(),
    appVersion: '1.12.0',
    osFamily: 'windows',
    cpuArch: 'x86_64',
    cohortMonth: '2026-12',
    installation: { day: TODAY, dayToken: randomToken(), month: '2026-12' },
    ...overrides,
  }
}

describe('incrementQuality', () => {
  it('adds one per call to its own day and counter', async () => {
    await incrementQuality(env.DB, TODAY, 'invalid')
    await incrementQuality(env.DB, TODAY, 'invalid')
    await incrementQuality(env.DB, TODAY, 'too_large')
    await incrementQuality(env.DB, '2026-12-05', 'invalid')

    expect(await quality()).toEqual({ invalid: 2, too_large: 1 })
    expect(await quality('2026-12-05')).toEqual({ invalid: 1 })
  })
})

describe('ingestBatch', () => {
  it('reports a new batch as accepted and a repeated id as repeated', async () => {
    const batch = validBatch()
    expect(await ingestBatch(env.DB, batch, TODAY)).toBe('accepted')
    expect(await ingestBatch(env.DB, batch, TODAY)).toBe('repeated')
    expect(await ingestBatch(env.DB, batch, '2026-12-05')).toBe('repeated')

    expect(await quality()).toEqual({ accepted: 1, repeated_batch_id: 1 })
    expect(await quality('2026-12-05')).toEqual({ repeated_batch_id: 1 })
  })

  it('stores the day token, and the month token only when present', async () => {
    const dayToken = randomToken()
    const monthToken = randomToken()
    await ingestBatch(
      env.DB,
      validBatch({ installation: { day: TODAY, dayToken, month: '2026-12' } }),
      TODAY,
    )
    expect(
      await rows('SELECT period_kind, period, token FROM installation_tokens ORDER BY period_kind'),
    ).toEqual([{ period_kind: 'day', period: TODAY, token: dayToken }])

    await ingestBatch(
      env.DB,
      validBatch({ installation: { day: TODAY, dayToken, month: '2026-12', monthToken } }),
      TODAY,
    )
    expect(
      await rows('SELECT period_kind, period, token FROM installation_tokens ORDER BY period_kind'),
    ).toEqual([
      { period_kind: 'day', period: TODAY, token: dayToken },
      { period_kind: 'month', period: '2026-12', token: monthToken },
    ])
  })

  it('counts each period with the dimensions of its first accepted batch', async () => {
    const dayToken = randomToken()
    const installation = { day: TODAY, dayToken, month: '2026-12' }
    await ingestBatch(env.DB, validBatch({ installation, appVersion: '1.12.0' }), TODAY)
    await ingestBatch(env.DB, validBatch({ installation, appVersion: '1.13.0' }), TODAY)

    expect(await rows('SELECT * FROM active_installations')).toEqual([
      {
        period_kind: 'day',
        period: TODAY,
        cohort_month: '2026-12',
        os_family: 'windows',
        cpu_arch: 'x86_64',
        app_version: '1.12.0',
        installations: 1,
      },
    ])
  })

  it('keeps installations apart by every dimension', async () => {
    await ingestBatch(env.DB, validBatch(), TODAY)
    await ingestBatch(env.DB, validBatch({ osFamily: 'linux' }), TODAY)
    await ingestBatch(env.DB, validBatch({ cpuArch: 'aarch64' }), TODAY)
    await ingestBatch(env.DB, validBatch({ appVersion: '2.0.0' }), TODAY)
    await ingestBatch(env.DB, validBatch(), TODAY)

    expect(
      await rows(
        `SELECT os_family, cpu_arch, app_version, installations FROM active_installations
         ORDER BY os_family, cpu_arch, app_version`,
      ),
    ).toEqual([
      { os_family: 'linux', cpu_arch: 'x86_64', app_version: '1.12.0', installations: 1 },
      { os_family: 'windows', cpu_arch: 'aarch64', app_version: '1.12.0', installations: 1 },
      { os_family: 'windows', cpu_arch: 'x86_64', app_version: '1.12.0', installations: 2 },
      { os_family: 'windows', cpu_arch: 'x86_64', app_version: '2.0.0', installations: 1 },
    ])
  })

  it('writes no census or flag row for a batch without flags', async () => {
    await ingestBatch(env.DB, validBatch(), TODAY)
    expect(await rows('SELECT * FROM flag_census')).toEqual([])
    expect(await rows('SELECT * FROM flag_totals')).toEqual([])
  })

  it('adds each flag to its own total and the census once per batch', async () => {
    const flags: Batch['flags'] = ['navigation.grouped', 'view.performance.panels']
    await ingestBatch(env.DB, validBatch({ flags }), TODAY)
    await ingestBatch(env.DB, validBatch({ flags: ['navigation.grouped'] }), TODAY)

    expect(await rows('SELECT * FROM flag_census')).toEqual([
      { day: TODAY, os_family: 'windows', schema_version: 1, batches: 2 },
    ])
    expect(await rows('SELECT name, total FROM flag_totals ORDER BY name')).toEqual([
      { name: 'navigation.grouped', total: 2 },
      { name: 'view.performance.panels', total: 1 },
    ])
  })

  it('keeps schema 1 and schema 2 batches of one day and OS family in separate rows', async () => {
    const flags: Batch['flags'] = ['navigation.grouped', 'provider_available.superio']
    await ingestBatch(env.DB, validBatch({ flags }), TODAY)
    await ingestBatch(env.DB, validBatch({ flags }), TODAY)
    await ingestBatch(env.DB, validBatch({ schemaVersion: 2, consentVersion: 2, flags }), TODAY)

    expect(await rows('SELECT schema_version, batches FROM flag_census ORDER BY 1')).toEqual([
      { schema_version: 1, batches: 2 },
      { schema_version: 2, batches: 1 },
    ])
    expect(
      await rows(
        'SELECT name, schema_version, total FROM flag_totals ORDER BY name, schema_version',
      ),
    ).toEqual([
      { name: 'navigation.grouped', schema_version: 1, total: 2 },
      { name: 'navigation.grouped', schema_version: 2, total: 1 },
      { name: 'provider_available.superio', schema_version: 1, total: 2 },
      { name: 'provider_available.superio', schema_version: 2, total: 1 },
    ])
  })

  it('writes no event row for an empty counter list', async () => {
    await ingestBatch(env.DB, validBatch({ counters: [] }), TODAY)
    expect(await rows('SELECT * FROM event_counters')).toEqual([])
    expect(await quality()).toEqual({ accepted: 1 })
  })

  it('sums counter counts per day, name, and OS family', async () => {
    const today = { day: TODAY, name: 'screen_view.dashboard', count: 3 } as const
    const counters: Batch['counters'] = [
      today,
      { day: '2026-12-03', name: 'screen_view.dashboard', count: 2 },
    ]
    await ingestBatch(env.DB, validBatch({ counters }), TODAY)
    await ingestBatch(env.DB, validBatch({ counters: [today] }), TODAY)
    await ingestBatch(env.DB, validBatch({ osFamily: 'macos', counters: [today] }), TODAY)

    expect(
      await rows('SELECT day, name, os_family, total FROM event_counters ORDER BY day, os_family'),
    ).toEqual([
      { day: '2026-12-03', name: 'screen_view.dashboard', os_family: 'windows', total: 2 },
      { day: TODAY, name: 'screen_view.dashboard', os_family: 'macos', total: 3 },
      { day: TODAY, name: 'screen_view.dashboard', os_family: 'windows', total: 6 },
    ])
  })

  it('records the batch id with the day it arrived', async () => {
    const batch = validBatch()
    await ingestBatch(env.DB, batch, '2026-12-05')
    expect(await rows('SELECT * FROM batch_ids')).toEqual([
      { batch_id: batch.batchId, received_day: '2026-12-05' },
    ])
  })
})

describe('applyRetention', () => {
  it('reports how many rows of each kind it deleted', async () => {
    const insert = (kind: string, period: string) =>
      env.DB.prepare(
        'INSERT INTO installation_tokens (period_kind, period, token) VALUES (?, ?, ?)',
      )
        .bind(kind, period, randomToken())
        .run()
    await insert('day', '2026-12-01')
    await insert('day', '2026-12-01')
    await insert('day', '2026-12-02')
    await insert('month', '2026-11')
    await insert('month', '2026-12')
    for (const day of ['2026-11-27', '2026-11-27', '2026-11-27', '2026-11-28']) {
      await env.DB.prepare('INSERT INTO batch_ids (batch_id, received_day) VALUES (?, ?)')
        .bind(crypto.randomUUID(), day)
        .run()
    }

    expect(await applyRetention(env.DB, TODAY)).toEqual({
      dayTokens: 2,
      monthTokens: 1,
      batchIds: 3,
    })
    expect(await applyRetention(env.DB, TODAY)).toEqual({
      dayTokens: 0,
      monthTokens: 0,
      batchIds: 0,
    })
  })
})
