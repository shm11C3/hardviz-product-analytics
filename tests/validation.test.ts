import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/app'
import { MAX_BODY_BYTES, MAX_COUNTER_COUNT, productEventsOf } from '../src/contract'
import {
  allowAll,
  batch,
  batchV2,
  COMPLETE_FLAGS,
  postBatch,
  postRaw,
  quality,
  randomToken,
  rows,
  TODAY,
} from './helpers'

/** Asserts a 400 with `reason` for `body` received on `today`. */
async function expectRejected(body: unknown, reason = 'invalid', today = TODAY) {
  const response = await postBatch(body, { today })
  expect(response.status).toBe(400)
  expect(await response.json()).toEqual({ error: reason })
}

/** Asserts a 202 for `body` received on `today`. */
async function expectAccepted(body: unknown, today = TODAY) {
  const response = await postBatch(body, { today })
  expect(response.status).toBe(202)
  expect(await response.json()).toEqual({ status: 'accepted' })
}

/** One Product Event counter. */
function counter(name: string, count: number, day = TODAY) {
  return { day, name, count }
}

describe('POST /v1/batches validation', () => {
  it('accepts a minimal heartbeat with no counters and no flags', async () => {
    await expectAccepted(batch())
    await expectAccepted(batch({ counters: [] }))
  })

  it('rejects unknown fields at every level', async () => {
    await expectRejected(batch({ locale: 'ja-JP' }))
    await expectRejected(batch({ installation: { hostname: 'desk' } }))
    await expectRejected(batch({ counters: [{ ...counter('screen_view.usage', 1), at: '12:00' }] }))
  })

  it('rejects a batch missing a required field', async () => {
    for (const field of ['schemaVersion', 'batchId', 'appVersion', 'cohortMonth', 'installation']) {
      const body = batch()
      delete body[field]
      await expectRejected(body)
    }
    await expectRejected(batch({ installation: { dayToken: undefined } }))
  })

  it('rejects values outside the published v1 lists', async () => {
    await expectRejected(batch({ schemaVersion: 2 }))
    await expectRejected(batch({ consentVersion: 2 }))
    await expectRejected(batch({ osFamily: 'freebsd' }))
    await expectRejected(batch({ cpuArch: 'riscv64' }))
    await expectRejected(batch({ appVersion: '1.12.0-beta.1' }))
    await expectRejected(batch({ batchId: crypto.randomUUID().toUpperCase() }))
    await expectRejected(batch({ installation: { dayToken: randomToken().toUpperCase() } }))
    await expectRejected(batch({ counters: [counter('screen_view.terminal', 1)] }))
    await expectRejected(batch({ flags: [...COMPLETE_FLAGS, 'feature_on.dark_mode'] }))
  })

  it('rejects a body that is not a JSON object', async () => {
    for (const body of ['{', '[]', 'null', '"batch"']) {
      const response = await postRaw(body)
      expect(response.status).toBe(400)
    }
  })

  // A browser posts these media types cross-origin without a preflight, so
  // accepting them would let any web page make its visitors post batches.
  it('answers 415 to a body not declared as application/json', async () => {
    const body = JSON.stringify(batch())
    for (const contentType of [
      'text/plain',
      'text/plain;charset=UTF-8',
      'application/x-www-form-urlencoded',
      'multipart/form-data; boundary=x',
      'application/jsonx',
    ]) {
      const response = await postRaw(body, { headers: { 'Content-Type': contentType } })
      expect(response.status, contentType).toBe(415)
      expect(await response.json()).toEqual({ error: 'unsupported_media_type' })
    }
    const now = new Date(`${TODAY}T12:00:00Z`)
    const missing = await createApp({ now: () => now }).request(
      '/v1/batches',
      { method: 'POST', body },
      { ...env, RATE_LIMITER: allowAll },
    )
    expect(missing.status).toBe(415)

    expect(await quality()).toEqual({ unsupported_media_type: 6 })
    expect(await rows('SELECT * FROM batch_ids')).toEqual([])
  })

  it('accepts application/json with parameters and in any case', async () => {
    for (const contentType of ['application/json; charset=utf-8', 'Application/JSON']) {
      const response = await postBatch(batch(), { headers: { 'Content-Type': contentType } })
      expect(response.status, contentType).toBe(202)
    }
  })

  it('answers 413 to a body over 8 KiB, declared or streamed', async () => {
    const padded = JSON.stringify({ ...batch(), padding: 'x'.repeat(MAX_BODY_BYTES) })
    const declared = await postRaw(padded)
    expect(declared.status).toBe(413)

    const bytes = new TextEncoder().encode(padded)
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let offset = 0; offset < bytes.length; offset += 1024) {
          controller.enqueue(bytes.slice(offset, offset + 1024))
        }
        controller.close()
      },
    })
    const streamed = await postRaw(stream)
    expect(streamed.status).toBe(413)
    expect(await streamed.json()).toEqual({ error: 'too_large' })
  })

  it('accepts every Product Event published for the schema version', async () => {
    expect(productEventsOf(1)).toContain('capability.insight_opened.storage')
    await expectAccepted(batch({ counters: productEventsOf(1).map((name) => counter(name, 1)) }))
    await expectAccepted(batchV2({ counters: productEventsOf(2).map((name) => counter(name, 1)) }))
  })

  it('accepts and stores capability.insight_opened.workload from schema 2 only', async () => {
    const counters = [counter('capability.insight_opened.workload', 2)]
    await expectRejected(batch({ counters }))
    expect(await rows('SELECT * FROM event_counters')).toEqual([])

    await expectAccepted(batchV2({ counters }))
    expect(await rows('SELECT name, os_family, total FROM event_counters')).toEqual([
      { name: 'capability.insight_opened.workload', os_family: 'windows', total: 2 },
    ])
  })

  it('caps counters and flags at 64 entries', async () => {
    const days = ['2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']
    const names = [
      'screen_view.dashboard',
      'screen_view.performance',
      'screen_view.system_specifications',
      'screen_view.usage',
      'screen_view.cpu_detail',
      'screen_view.insights',
      'screen_view.settings',
      'capability.hardware_report_exported',
      'capability.tray_widget_opened',
      'capability.external_component_setup_started',
      'capability.insight_opened.hardware',
      'capability.insight_opened.cooling',
      'capability.insight_opened.gpu',
    ]
    const counters = days.flatMap((day) => names.map((name) => counter(name, 1, day)))
    expect(counters).toHaveLength(65)

    await expectRejected(batch({ counters }))
    await expectAccepted(batch({ counters: counters.slice(0, 64) }))
    await expectRejected(batch({ flags: Array(65).fill('feature_on.tray_widget') }))
  })

  it('accepts counts from 1 to the published maximum only', async () => {
    await expectAccepted(batch({ counters: [counter('screen_view.usage', 1)] }))
    await expectAccepted(batch({ counters: [counter('screen_view.usage', MAX_COUNTER_COUNT)] }))
    for (const count of [0, -1, 1.5, MAX_COUNTER_COUNT + 1, '3']) {
      await expectRejected(batch({ counters: [counter('screen_view.usage', count as number)] }))
    }
  })

  it('rejects a counter repeated for one day and name', async () => {
    await expectRejected(
      batch({ counters: [counter('screen_view.usage', 1), counter('screen_view.usage', 2)] }),
    )
  })

  it('accepts a day within two days of the UTC date and refuses one further out', async () => {
    for (const day of ['2026-12-02', '2026-12-06']) {
      await expectAccepted(batch({ cohortMonth: '2026-12', installation: { day } }))
    }
    for (const day of ['2026-12-01', '2026-12-07']) {
      await expectRejected(batch({ installation: { day } }), 'outside_day_window')
    }
    await expectRejected(
      batch({ counters: [counter('screen_view.usage', 1, '2026-12-01')] }),
      'outside_day_window',
    )
  })

  it('rejects a day that is not a calendar date or a month that is not its day', async () => {
    await expectRejected(batch({ installation: { day: '2026-12-32' } }))
    await expectRejected(batch({ installation: { month: '2027-01' } }))
  })

  it('bounds cohortMonth by go-live and installation.month', async () => {
    await expectRejected(batch({ cohortMonth: '2026-11' }))
    await expectRejected(
      batch({ cohortMonth: '2027-01', installation: { day: '2026-12-31', month: '2026-12' } }),
      'invalid',
      '2026-12-31',
    )
    await expectAccepted(
      batch({ cohortMonth: '2026-12', installation: { day: '2027-01-01', month: '2027-01' } }),
      '2027-01-01',
    )
  })

  it('requires exactly one variant of each exclusive flag group', async () => {
    await expectAccepted(batch({ flags: COMPLETE_FLAGS }))
    await expectRejected(batch({ flags: [] }))
    for (const missing of COMPLETE_FLAGS) {
      await expectRejected(batch({ flags: COMPLETE_FLAGS.filter((flag) => flag !== missing) }))
    }
    await expectRejected(batch({ flags: [...COMPLETE_FLAGS, 'navigation.classic'] }))
    await expectRejected(batch({ flags: [...COMPLETE_FLAGS, 'hardware.cpu_vendor.amd'] }))
    await expectRejected(batch({ flags: [...COMPLETE_FLAGS, 'navigation.grouped'] }))
  })

  it('accepts several GPU vendors and none at all', async () => {
    await expectAccepted(
      batch({
        flags: [...COMPLETE_FLAGS, 'hardware.gpu_vendor.intel', 'hardware.gpu_vendor.nvidia'],
      }),
    )
    await expectAccepted(batch({ flags: COMPLETE_FLAGS }))
  })

  it('accepts provider_available flags only from Windows', async () => {
    const flags = [...COMPLETE_FLAGS, 'provider_available.superio']
    await expectAccepted(batch({ osFamily: 'windows', flags }))
    await expectRejected(batch({ osFamily: 'linux', flags }))
    await expectRejected(batch({ osFamily: 'macos', flags }))
  })

  it('accepts a schema 1 batch unchanged and a schema 2 batch with its own consent version', async () => {
    await expectAccepted(batch({ flags: COMPLETE_FLAGS }))
    await expectAccepted(batchV2())
  })

  it('rejects a schema version paired with another version’s consent version', async () => {
    await expectRejected(batch({ schemaVersion: 1, consentVersion: 2 }))
    await expectRejected(batchV2({ consentVersion: 1 }))
    await expectRejected(batch({ schemaVersion: 3, consentVersion: 3 }))
  })

  it('rejects a schema 1 batch that carries a provider_not_answered flag', async () => {
    await expectRejected(
      batch({ flags: [...COMPLETE_FLAGS, 'provider_not_answered.superio.no_chip'] }),
    )
  })

  it('rejects a schema 2 Windows set with zero or two outcomes for a provider', async () => {
    const cpu = 'provider_available.pawnio_cpu'
    const superio = 'provider_not_answered.superio.no_chip'
    await expectAccepted(batchV2({ flags: [...COMPLETE_FLAGS, cpu, superio] }))
    await expectRejected(batchV2({ flags: [...COMPLETE_FLAGS, cpu] }))
    await expectRejected(batchV2({ flags: [...COMPLETE_FLAGS, superio] }))
    await expectRejected(
      batchV2({
        flags: [...COMPLETE_FLAGS, cpu, 'provider_not_answered.pawnio_cpu.access_failed', superio],
      }),
    )
    await expectRejected(
      batchV2({ flags: [...COMPLETE_FLAGS, cpu, superio, 'provider_available.superio'] }),
    )
  })

  it('rejects provider_not_answered flags from macOS and Linux', async () => {
    const flags = [...COMPLETE_FLAGS, 'provider_not_answered.superio.no_chip']
    await expectRejected(batchV2({ osFamily: 'macos', flags }))
    await expectRejected(batchV2({ osFamily: 'linux', flags }))
    await expectAccepted(batchV2({ osFamily: 'macos', flags: COMPLETE_FLAGS }))
  })

  it('answers 429 without reading the body when the edge limit is reached', async () => {
    const keys: string[] = []
    const limiter: RateLimit = {
      limit: async ({ key }) => {
        keys.push(key)
        return { success: false }
      },
    }
    const response = await postRaw('not even json', {
      rateLimiter: limiter,
      headers: { 'CF-Connecting-IP': '203.0.113.7' },
    })

    expect(response.status).toBe(429)
    expect(await response.json()).toEqual({ error: 'rate_limited' })
    expect(keys).toEqual(['203.0.113.7'])
    expect(await quality()).toEqual({ rate_limited: 1 })
  })

  it('counts every response by reason, per UTC day of receipt', async () => {
    const accepted = batch()
    await postBatch(accepted)
    await postBatch(accepted)
    await postBatch(batch({ osFamily: 'freebsd' }))
    await postBatch(batch({ installation: { day: '2026-12-08' } }))
    await postRaw('x'.repeat(MAX_BODY_BYTES + 1))
    await postBatch(batch(), { rateLimiter: { limit: async () => ({ success: false }) } })
    await postBatch(batch(), { headers: { 'Content-Type': 'text/plain' } })

    expect(await quality()).toEqual({
      accepted: 1,
      repeated_batch_id: 1,
      invalid: 1,
      outside_day_window: 1,
      too_large: 1,
      rate_limited: 1,
      unsupported_media_type: 1,
    })
  })

  it('stores nothing from a rejected batch', async () => {
    await postBatch(batch({ flags: COMPLETE_FLAGS, osFamily: 'freebsd' }))
    await postBatch(batch({ flags: ['navigation.grouped'] }))

    for (const table of [
      'active_installations',
      'installation_tokens',
      'flag_census',
      'flag_totals',
      'event_counters',
      'batch_ids',
    ]) {
      expect(await rows(`SELECT * FROM ${table}`)).toEqual([])
    }
  })
})
