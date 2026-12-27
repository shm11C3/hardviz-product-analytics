import { env } from 'cloudflare:workers'
import { createApp } from '../src/app'

/** The Worker's clock in tests unless a test sets another one. */
export const TODAY = '2026-12-04'

export const allowAll: RateLimit = { limit: async () => ({ success: true }) }

/** A fresh 32-hex-digit Installation Token. */
export function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export interface PostOptions {
  today?: string
  rateLimiter?: RateLimit
  headers?: Record<string, string>
  /** Worker vars to use instead of the ones wrangler.jsonc declares. */
  vars?: Partial<Pick<CloudflareBindings, 'GO_LIVE_MONTH'>>
}

/** POSTs `body` to /v1/batches on an app whose clock reads noon UTC of `today`. */
export async function postRaw(body: BodyInit, options: PostOptions = {}): Promise<Response> {
  const now = new Date(`${options.today ?? TODAY}T12:00:00Z`)
  const app = createApp({ now: () => now })
  return await app.request(
    '/v1/batches',
    { method: 'POST', body, headers: { 'Content-Type': 'application/json', ...options.headers } },
    { ...env, ...options.vars, RATE_LIMITER: options.rateLimiter ?? allowAll },
  )
}

/** POSTs `batch` as JSON; see {@link postRaw}. */
export function postBatch(batch: unknown, options: PostOptions = {}): Promise<Response> {
  return postRaw(JSON.stringify(batch), options)
}

export interface BatchOverrides {
  [key: string]: unknown
  installation?: Record<string, unknown>
}

/** A valid Windows batch for {@link TODAY} with a fresh id and day token. */
export function batch(overrides: BatchOverrides = {}): Record<string, unknown> {
  const { installation, ...rest } = overrides
  return {
    schemaVersion: 1,
    consentVersion: 1,
    batchId: crypto.randomUUID(),
    appVersion: '1.12.0',
    osFamily: 'windows',
    cpuArch: 'x86_64',
    cohortMonth: '2026-12',
    installation: {
      day: TODAY,
      dayToken: randomToken(),
      month: TODAY.slice(0, 7),
      ...installation,
    },
    ...rest,
  }
}

/** One valid complete flag set: exactly one variant of each exclusive group. */
export const COMPLETE_FLAGS = [
  'navigation.grouped',
  'view.performance.panels',
  'hardware.cpu_vendor.intel',
]

/** The outcome flags a schema 2 Windows set carries: one per provider. */
export const OUTCOME_FLAGS_V2 = [
  'provider_available.pawnio_cpu',
  'provider_not_answered.superio.no_chip',
]

/** A valid schema 2 Windows batch for {@link TODAY}; see {@link batch}. */
export function batchV2(overrides: BatchOverrides = {}): Record<string, unknown> {
  return batch({
    schemaVersion: 2,
    consentVersion: 2,
    flags: [...COMPLETE_FLAGS, ...OUTCOME_FLAGS_V2],
    ...overrides,
  })
}

/** A valid schema 3 Windows batch for {@link TODAY}; see {@link batch}. */
export function batchV3(overrides: BatchOverrides = {}): Record<string, unknown> {
  return batch({
    schemaVersion: 3,
    consentVersion: 3,
    flags: [...COMPLETE_FLAGS, ...OUTCOME_FLAGS_V2, 'database.sqlite'],
    ...overrides,
  })
}

/** Every row a query returns. */
export async function rows<T = Record<string, unknown>>(sql: string, ...params: unknown[]) {
  const { results } = await env.DB.prepare(sql)
    .bind(...params)
    .all<T>()
  return results
}

/** Quality counters for `day`, keyed by counter name. */
export async function quality(day = TODAY): Promise<Record<string, number>> {
  const results = await rows<{ counter: string; value: number }>(
    'SELECT counter, value FROM quality_counters WHERE day = ?',
    day,
  )
  return Object.fromEntries(results.map(({ counter, value }) => [counter, value]))
}
