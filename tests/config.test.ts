import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/app'
import { ConfigError, goLiveMonth } from '../src/config'
import { batch, postBatch, quality, rows, TODAY } from './helpers'

const MALFORMED = ['', '2026-1', '2026-13', '2026-12-01', '*', ' 2026-12']

/** GETs a public endpoint with `GO_LIVE_MONTH` set to `value`. */
async function getWith(path: string, value: string) {
  const now = new Date(`${TODAY}T12:00:00Z`)
  const app = createApp({ now: () => now })
  return await app.request(`/v1/public${path}`, {}, { ...env, GO_LIVE_MONTH: value })
}

/** A batch from the month before the production go-live. */
function earlyBatch() {
  return batch({ cohortMonth: '2026-11', installation: { day: '2026-11-20', month: '2026-11' } })
}

describe('GO_LIVE_MONTH', () => {
  it('is 2026-12 in wrangler.jsonc, the value production reads', () => {
    expect(env.GO_LIVE_MONTH).toBe('2026-12')
    expect(goLiveMonth(env)).toBe('2026-12')
  })

  it('refuses a value that is not a UTC month', () => {
    for (const value of MALFORMED) {
      expect(() => goLiveMonth({ GO_LIVE_MONTH: value })).toThrow(ConfigError)
    }
    expect(() => goLiveMonth({} as CloudflareBindings)).toThrow(ConfigError)
  })

  it('bounds cohortMonth at ingest by the configured month', async () => {
    const today = '2026-11-20'
    expect((await postBatch(earlyBatch(), { today })).status).toBe(400)
    const response = await postBatch(earlyBatch(), { today, vars: { GO_LIVE_MONTH: '2026-11' } })
    expect(response.status).toBe(202)
  })

  it('fails ingest closed on a malformed value, storing and counting nothing', async () => {
    for (const value of MALFORMED) {
      const response = await postBatch(batch(), { vars: { GO_LIVE_MONTH: value } })
      expect(response.status).toBe(500)
      expect(await response.json()).toEqual({ error: 'internal_error' })
    }
    expect(await rows('SELECT * FROM installation_tokens')).toEqual([])
    expect(await quality()).toEqual({})
  })

  it('labels the configured month as the launch cohort on the public endpoints', async () => {
    for (const path of ['/active-installations', '/retention']) {
      const response = await getWith(path, '2026-10')
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ launchCohort: '2026-10' })
    }
  })

  it('fails the endpoints that report it closed on a malformed value', async () => {
    for (const path of ['/active-installations', '/retention']) {
      const response = await getWith(path, '2026-13')
      expect(response.status).toBe(500)
      expect(response.headers.get('Cache-Control')).toBe('no-store')
    }
  })
})
