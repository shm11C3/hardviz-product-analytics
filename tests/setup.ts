import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeEach } from 'vitest'

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)

const TABLES = [
  'active_installations',
  'batch_ids',
  'event_counters',
  'flag_census',
  'flag_totals',
  'installation_tokens',
  'quality_counters',
  'suspect_periods',
]

// Every test starts from empty tables.
beforeEach(async () => {
  await env.DB.batch(TABLES.map((table) => env.DB.prepare(`DELETE FROM ${table}`)))
})
