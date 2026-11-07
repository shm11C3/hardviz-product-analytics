import { isUtcMonth } from './date'

/** A Worker var is missing or malformed; the request fails instead of guessing. */
export class ConfigError extends Error {}

/**
 * The UTC month the service goes live, from the `GO_LIVE_MONTH` var. A
 * `cohortMonth` before it cannot come from a real grant, because no release
 * sends analytics earlier, and the public endpoints label it the launch cohort.
 *
 * The production value is declared in `wrangler.jsonc`, so changing it takes a
 * reviewed commit. Local development may override it in `.dev.vars`. A value
 * that is not a `YYYY-MM` month throws, so ingest and the endpoints that
 * report it answer 500 rather than accept every cohort.
 */
export function goLiveMonth(env: Pick<CloudflareBindings, 'GO_LIVE_MONTH'>): string {
  const value: unknown = env.GO_LIVE_MONTH
  if (typeof value !== 'string' || !isUtcMonth(value)) {
    throw new ConfigError('GO_LIVE_MONTH is not a UTC month (YYYY-MM)')
  }
  return value
}
