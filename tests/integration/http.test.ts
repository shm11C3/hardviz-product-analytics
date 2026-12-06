import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app'
import { MAX_BODY_BYTES } from '../../src/contract'
import { allowAll, batch, postBatch, postRaw, quality, TODAY } from '../helpers'

const NOW = new Date(`${TODAY}T12:00:00Z`)

/** Sends `init` to `path` on an app whose clock reads noon UTC of TODAY. */
function request(path: string, init: RequestInit = {}, bindings: Partial<CloudflareBindings> = {}) {
  return createApp({ now: () => NOW }).request(path, init, {
    ...env,
    RATE_LIMITER: allowAll,
    ...bindings,
  })
}

/** `json` padded with trailing spaces to exactly `bytes` bytes. */
function padTo(json: string, bytes: number): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(json)
  const padded = new Uint8Array(bytes).fill(0x20)
  padded.set(encoded)
  return padded
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('app', () => {
  it('answers an unknown path with an uncacheable JSON 404', async () => {
    const response = await request('/v2/unknown')
    expect(response.status).toBe(404)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(await response.json()).toEqual({ error: 'not_found' })
  })

  it('logs only the message of an unhandled error', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const response = await postBatch(batch(), {
      headers: { 'CF-Connecting-IP': '203.0.113.7' },
      vars: { GO_LIVE_MONTH: 'soon' },
    })

    expect(response.status).toBe(500)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(await response.json()).toEqual({ error: 'internal_error' })
    expect(log).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({ message: 'GO_LIVE_MONTH is not a UTC month (YYYY-MM)' }),
    )
  })
})

describe('POST /v1/batches transport', () => {
  it('marks every handled response uncacheable', async () => {
    const deny: RateLimit = { limit: async () => ({ success: false }) }
    const responses = [
      await postBatch(batch()),
      await postBatch({}),
      await postRaw('{}', { headers: { 'Content-Type': 'text/plain' } }),
      await postRaw(new Uint8Array(MAX_BODY_BYTES + 1)),
      await postBatch(batch(), { rateLimiter: deny }),
    ]
    expect(responses.map(({ status }) => status)).toEqual([202, 400, 415, 413, 429])
    for (const response of responses) {
      expect(response.headers.get('Cache-Control')).toBe('no-store')
    }
  })

  it('answers 415 to a body sent with no Content-Type header at all', async () => {
    const body = new TextEncoder().encode(JSON.stringify(batch()))
    const response = await request('/v1/batches', { method: 'POST', body })
    expect(response.status).toBe(415)
    expect(await response.json()).toEqual({ error: 'unsupported_media_type' })
  })

  it('reads the media type before its parameters, ignoring surrounding space', async () => {
    const response = await postBatch(batch(), {
      headers: { 'Content-Type': 'application/json ; charset=utf-8' },
    })
    expect(response.status).toBe(202)
  })

  it('answers a request without a body as an invalid batch', async () => {
    const response = await request('/v1/batches', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'invalid' })
  })

  it('accepts a body of exactly 8 KiB and refuses one byte more', async () => {
    const json = JSON.stringify(batch())
    expect((await postRaw(padTo(json, MAX_BODY_BYTES))).status).toBe(202)
    expect((await postRaw(padTo(JSON.stringify(batch()), MAX_BODY_BYTES + 1))).status).toBe(413)
    expect(await quality()).toEqual({ accepted: 1, too_large: 1 })
  })

  it('trusts a declared Content-Length over 8 KiB without reading the body', async () => {
    // A short, valid body: only the declared length can refuse it.
    const bytes = new TextEncoder().encode(JSON.stringify(batch()))
    const stream = () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes)
          controller.close()
        },
      })
    const over = await postRaw(stream(), {
      headers: { 'Content-Length': String(MAX_BODY_BYTES + 1) },
    })
    expect(over.status).toBe(413)
    const atLimit = await postRaw(stream(), {
      headers: { 'Content-Length': String(MAX_BODY_BYTES) },
    })
    expect(atLimit.status).toBe(202)
  })

  it('keys the rate limit by the connecting address, or a shared key without one', async () => {
    const keys: string[] = []
    const limiter: RateLimit = {
      limit: async ({ key }) => {
        keys.push(key)
        return { success: true }
      },
    }
    await postBatch(batch(), { rateLimiter: limiter, headers: { 'CF-Connecting-IP': '192.0.2.1' } })
    await postBatch(batch(), { rateLimiter: limiter })
    expect(keys).toEqual(['192.0.2.1', 'unknown'])
  })
})

describe('GET /v1/public', () => {
  it('answers an invalid query uncacheably, readable from any origin', async () => {
    const response = await request('/v1/public/feature-usage?from=2026-12-05&to=2026-12-04')
    expect(response.status).toBe(400)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(await response.json()).toEqual({ error: 'invalid_query' })
  })

  it('names each metric on its endpoint', async () => {
    const metrics: Record<string, string> = {
      '/active-installations': 'Daily Active Installations',
      '/active-installations?period=month': 'Monthly Active Installations',
      '/retention': 'Consent Cohort Retention',
      '/feature-usage': 'Product Event totals',
      '/state-flags': 'State Flag rates',
    }
    for (const [path, metric] of Object.entries(metrics)) {
      const response = await request(`/v1/public${path}`)
      expect(response.status, path).toBe(200)
      expect(await response.json(), path).toMatchObject({ metric })
    }
  })
})
