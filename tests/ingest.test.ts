import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import {
  batch,
  batchV2,
  COMPLETE_FLAGS,
  postBatch,
  quality,
  randomToken,
  rows,
  TODAY,
} from './helpers'

/** Posts `body` on `today` and asserts it was accepted. */
async function accept(body: unknown, today = TODAY) {
  const response = await postBatch(body, { today })
  expect(response.status).toBe(202)
}

/** Stored Active Installation rows of one period. */
async function activeInstallations(periodKind: 'day' | 'month', period: string) {
  return rows<{
    cohort_month: string
    os_family: string
    app_version: string
    installations: number
  }>(
    `SELECT cohort_month, os_family, app_version, installations FROM active_installations
     WHERE period_kind = ? AND period = ? ORDER BY 1, 2, 3`,
    periodKind,
    period,
  )
}

/** Every text value stored in any table, to prove what was and was not kept. */
async function storedText(): Promise<Record<string, string[]>> {
  const tables = await rows<{ name: string }>(
    `SELECT name FROM sqlite_master WHERE type = 'table'
       AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations'`,
  )
  const text: Record<string, string[]> = {}
  for (const { name } of tables) {
    const { results } = await env.DB.prepare(`SELECT * FROM ${name}`).all()
    text[name] = results.flatMap((row) =>
      Object.values(row).filter((value): value is string => typeof value === 'string'),
    )
  }
  return text
}

describe('POST /v1/batches ingest', () => {
  it('counts a day token once however many batches carry it', async () => {
    const dayToken = randomToken()
    await accept(batch({ installation: { dayToken } }))
    await accept(batch({ installation: { dayToken }, appVersion: '1.13.0' }))
    await accept(batch({ installation: { dayToken }, osFamily: 'linux' }))

    // Dimensions are those of the first accepted batch of the period.
    expect(await activeInstallations('day', TODAY)).toEqual([
      { cohort_month: '2026-12', os_family: 'windows', app_version: '1.12.0', installations: 1 },
    ])
    expect(await rows('SELECT period_kind, period FROM installation_tokens')).toEqual([
      { period_kind: 'day', period: TODAY },
    ])
  })

  it('stores app version 1.0.0 as 1.13.0, the release that sent it', async () => {
    await accept(batch({ appVersion: '1.0.0' }))

    expect(await activeInstallations('day', TODAY)).toEqual([
      { cohort_month: '2026-12', os_family: 'windows', app_version: '1.13.0', installations: 1 },
    ])
  })

  it('counts a month token only in the batch that carries it', async () => {
    const monthToken = randomToken()
    await accept(batch())
    expect(await activeInstallations('month', '2026-12')).toEqual([])

    await accept(batch({ installation: { monthToken } }))
    await accept(batch({ installation: { monthToken } }))
    expect(await activeInstallations('month', '2026-12')).toEqual([
      { cohort_month: '2026-12', os_family: 'windows', app_version: '1.12.0', installations: 1 },
    ])
  })

  it('acknowledges a repeated batch id without counting it again', async () => {
    const body = batch({
      installation: { monthToken: randomToken() },
      flags: COMPLETE_FLAGS,
      counters: [{ day: TODAY, name: 'screen_view.usage', count: 4 }],
    })
    await accept(body)
    const afterFirst = await storedText()
    const totalsAfterFirst = await rows('SELECT * FROM event_counters')

    // A retry is byte-identical, but a repeated id must not count even if not.
    await accept(body)
    await accept({
      ...body,
      installation: { ...(body.installation as object), dayToken: randomToken() },
    })

    // Only the quality counters change, by the repeated ids.
    const { quality_counters: _before, ...metricsBefore } = afterFirst
    const { quality_counters: _after, ...metricsAfter } = await storedText()
    expect(metricsAfter).toEqual(metricsBefore)
    expect(await rows('SELECT * FROM event_counters')).toEqual(totalsAfterFirst)
    expect(await rows('SELECT batches FROM flag_census')).toEqual([{ batches: 1 }])
    expect(await quality()).toEqual({ accepted: 1, repeated_batch_id: 2 })
  })

  it('adds a flags field to the census once for its day and OS family', async () => {
    await accept(batch({ flags: COMPLETE_FLAGS }))
    await accept(batch({ flags: [...COMPLETE_FLAGS, 'feature_on.tray_widget'] }))
    await accept(batch({ osFamily: 'linux', flags: COMPLETE_FLAGS }))
    await accept(batch())
    await accept(batch({ osFamily: 'linux' }))

    expect(
      await rows('SELECT day, os_family, schema_version, batches FROM flag_census ORDER BY 2'),
    ).toEqual([
      { day: TODAY, os_family: 'linux', schema_version: 1, batches: 1 },
      { day: TODAY, os_family: 'windows', schema_version: 1, batches: 2 },
    ])
  })

  it('stores the batch schema version on the census and the flag totals', async () => {
    await accept(batch({ flags: COMPLETE_FLAGS }))
    await accept(batchV2())

    expect(await rows('SELECT schema_version, batches FROM flag_census ORDER BY 1')).toEqual([
      { schema_version: 1, batches: 1 },
      { schema_version: 2, batches: 1 },
    ])
    expect(
      await rows(
        "SELECT name, schema_version, total FROM flag_totals WHERE name LIKE 'provider%' ORDER BY 1",
      ),
    ).toEqual([
      { name: 'provider_available.pawnio_cpu', schema_version: 2, total: 1 },
      { name: 'provider_not_answered.superio.no_chip', schema_version: 2, total: 1 },
    ])
  })

  it('lands flags on installation.day even when the batch arrives later', async () => {
    await accept(
      batch({ installation: { day: '2026-12-03' }, flags: COMPLETE_FLAGS }),
      '2026-12-05',
    )

    expect(await rows('SELECT DISTINCT day FROM flag_totals')).toEqual([{ day: '2026-12-03' }])
    expect(await rows('SELECT day FROM flag_census')).toEqual([{ day: '2026-12-03' }])
    expect(await quality('2026-12-05')).toEqual({ accepted: 1 })
  })

  // Design verification row "Flags never combined".
  it('leaves only per-flag totals after ingesting a flag set', async () => {
    const flags = [
      'feature_on.hardware_archive',
      'feature_on.tray_widget',
      'navigation.classic',
      'view.performance.compact',
      'hardware.cpu_vendor.amd',
      'hardware.gpu_vendor.amd',
      'hardware.gpu_vendor.nvidia',
      'provider_available.pawnio_cpu',
    ]
    await accept(batch({ installation: { monthToken: randomToken() }, flags }))

    const totals = await rows<{ name: string; total: number }>(
      'SELECT name, total FROM flag_totals ORDER BY name',
    )
    expect(totals).toEqual(flags.toSorted().map((name) => ({ name, total: 1 })))

    // No other table holds a flag name, and no stored value holds two.
    const text = await storedText()
    for (const [table, values] of Object.entries(text)) {
      const withFlag = values.filter((value) => flags.some((flag) => value.includes(flag)))
      if (table === 'flag_totals') {
        expect(withFlag.every((value) => flags.includes(value))).toBe(true)
      } else {
        expect(withFlag).toEqual([])
      }
    }
  })

  it('adds counters per day, name, and OS family across batches', async () => {
    await accept(
      batch({
        counters: [
          { day: '2026-12-03', name: 'screen_view.usage', count: 2 },
          { day: TODAY, name: 'screen_view.usage', count: 5 },
        ],
      }),
    )
    await accept(batch({ counters: [{ day: TODAY, name: 'screen_view.usage', count: 1 }] }))
    await accept(
      batch({ osFamily: 'macos', counters: [{ day: TODAY, name: 'screen_view.usage', count: 7 }] }),
    )

    expect(await rows('SELECT day, os_family, total FROM event_counters ORDER BY 1, 2')).toEqual([
      { day: '2026-12-03', os_family: 'windows', total: 2 },
      { day: TODAY, os_family: 'macos', total: 7 },
      { day: TODAY, os_family: 'windows', total: 6 },
    ])
  })

  // Design verification row "Metric definitions": breakdowns sum to the total.
  it('keeps every per-dimension breakdown summing to the period total', async () => {
    const variants = [
      { osFamily: 'windows', cpuArch: 'x86_64', appVersion: '1.12.0' },
      { osFamily: 'windows', cpuArch: 'aarch64', appVersion: '1.12.0' },
      { osFamily: 'macos', cpuArch: 'aarch64', appVersion: '1.13.0' },
      { osFamily: 'linux', cpuArch: 'x86_64', appVersion: '1.13.0' },
    ]
    const tokens = Array.from({ length: 10 }, randomToken)
    for (const [index, dayToken] of tokens.entries()) {
      const dimensions = variants[index % variants.length]
      // Each installation sends two batches; the second one's dimensions differ.
      await accept(batch({ ...dimensions, installation: { dayToken } }))
      await accept(batch({ installation: { dayToken }, appVersion: '9.9.9' }))
    }

    const [total] = await rows<{ total: number }>(
      `SELECT SUM(installations) AS total FROM active_installations
       WHERE period_kind = 'day' AND period = ?`,
      TODAY,
    )
    expect(total?.total).toBe(tokens.length)
    for (const dimension of ['os_family', 'cpu_arch', 'app_version', 'cohort_month']) {
      const breakdown = await rows<{ installations: number }>(
        `SELECT SUM(installations) AS installations FROM active_installations
         WHERE period_kind = 'day' AND period = ? GROUP BY ${dimension}`,
        TODAY,
      )
      expect(breakdown.reduce((sum, row) => sum + row.installations, 0)).toBe(tokens.length)
    }
    expect(await rows("SELECT * FROM active_installations WHERE app_version = '9.9.9'")).toEqual([])
  })

  it('records the batch id with its day of receipt and nothing else', async () => {
    const body = batch()
    await accept(body, '2026-12-05')
    expect(await rows('SELECT * FROM batch_ids')).toEqual([
      { batch_id: body.batchId, received_day: '2026-12-05' },
    ])
  })
})
