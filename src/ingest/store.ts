import type { Batch } from './validate'

export type QualityCounter =
  | 'accepted'
  | 'repeated_batch_id'
  | 'invalid'
  | 'too_large'
  | 'rate_limited'
  | 'outside_day_window'
  | 'unsupported_media_type'

const INCREMENT_QUALITY = `
  INSERT INTO quality_counters (day, counter, value) VALUES (?1, ?2, 1)
  ON CONFLICT (day, counter) DO UPDATE SET value = value + 1`

/** Adds one to a quality counter for the UTC day of receipt. */
export async function incrementQuality(
  db: D1Database,
  day: string,
  counter: QualityCounter,
): Promise<void> {
  await db.prepare(INCREMENT_QUALITY).bind(day, counter).run()
}

// Every statement below runs in one D1 batch, which is one transaction. Each
// one is guarded on the batch id not being stored yet, and the batch id is
// inserted last, so all guards see the same answer: a new batch is counted in
// full and a repeated one is counted nowhere except `repeated_batch_id`.
const NEW_BATCH = '(NOT EXISTS (SELECT 1 FROM batch_ids WHERE batch_id = ?1))'

const COUNT_QUALITY = `
  INSERT INTO quality_counters (day, counter, value)
  SELECT ?2, ?3, 1 WHERE ${NEW_BATCH} = ?4
  ON CONFLICT (day, counter) DO UPDATE SET value = value + 1`

// The Active Installation row is incremented only when the period's token is
// not stored yet, before the token is inserted, so the dimensions are those of
// the first accepted batch in the period.
const COUNT_INSTALLATION = `
  INSERT INTO active_installations
    (period_kind, period, cohort_month, os_family, cpu_arch, app_version, installations)
  SELECT ?2, ?3, ?5, ?6, ?7, ?8, 1
  WHERE ${NEW_BATCH}
    AND NOT EXISTS (
      SELECT 1 FROM installation_tokens WHERE period_kind = ?2 AND period = ?3 AND token = ?4
    )
  ON CONFLICT (period_kind, period, cohort_month, os_family, cpu_arch, app_version)
  DO UPDATE SET installations = installations + 1`

const STORE_TOKEN = `
  INSERT INTO installation_tokens (period_kind, period, token)
  SELECT ?2, ?3, ?4 WHERE ${NEW_BATCH}
  ON CONFLICT (period_kind, period, token) DO NOTHING`

const COUNT_CENSUS = `
  INSERT INTO flag_census (day, os_family, schema_version, batches)
  SELECT ?2, ?3, ?4, 1 WHERE ${NEW_BATCH}
  ON CONFLICT (day, os_family, schema_version) DO UPDATE SET batches = batches + 1`

// Each flag is added to its own total, per schema version; the set is never
// stored together.
const ADD_FLAGS = `
  INSERT INTO flag_totals (day, name, os_family, schema_version, total)
  SELECT ?2, flag.value, ?3, ?5, 1 FROM json_each(?4) AS flag WHERE ${NEW_BATCH}
  ON CONFLICT (day, name, os_family, schema_version) DO UPDATE SET total = total + 1`

const ADD_COUNTERS = `
  INSERT INTO event_counters (day, name, os_family, total)
  SELECT
    json_extract(counter.value, '$.day'),
    json_extract(counter.value, '$.name'),
    ?2,
    json_extract(counter.value, '$.count')
  FROM json_each(?3) AS counter WHERE ${NEW_BATCH}
  ON CONFLICT (day, name, os_family) DO UPDATE SET total = total + excluded.total`

const STORE_BATCH_ID = `
  INSERT INTO batch_ids (batch_id, received_day) VALUES (?1, ?2)
  ON CONFLICT (batch_id) DO NOTHING`

export type IngestOutcome = 'accepted' | 'repeated'

/**
 * Stores a validated batch received on UTC day `today`. A batch id seen in the
 * last 7 days is acknowledged as `repeated` and changes nothing but the
 * `repeated_batch_id` counter.
 */
export async function ingestBatch(
  db: D1Database,
  batch: Batch,
  today: string,
): Promise<IngestOutcome> {
  const { batchId, installation, osFamily } = batch
  const dimensions = [batch.cohortMonth, osFamily, batch.cpuArch, batch.appVersion]
  const statements: D1PreparedStatement[] = [
    // `NEW_BATCH = 0` is true for a repeated id, `= 1` for a new one.
    db.prepare(COUNT_QUALITY).bind(batchId, today, 'repeated_batch_id', 0),
    db.prepare(COUNT_QUALITY).bind(batchId, today, 'accepted', 1),
  ]

  const tokens: [string, string, string][] = [['day', installation.day, installation.dayToken]]
  if (installation.monthToken !== undefined) {
    tokens.push(['month', installation.month, installation.monthToken])
  }
  for (const [periodKind, period, token] of tokens) {
    statements.push(
      db.prepare(COUNT_INSTALLATION).bind(batchId, periodKind, period, token, ...dimensions),
      db.prepare(STORE_TOKEN).bind(batchId, periodKind, period, token),
    )
  }

  if (batch.flags !== undefined) {
    statements.push(
      db.prepare(COUNT_CENSUS).bind(batchId, installation.day, osFamily, batch.schemaVersion),
      db
        .prepare(ADD_FLAGS)
        .bind(
          batchId,
          installation.day,
          osFamily,
          JSON.stringify(batch.flags),
          batch.schemaVersion,
        ),
    )
  }
  if (batch.counters !== undefined && batch.counters.length > 0) {
    statements.push(
      db.prepare(ADD_COUNTERS).bind(batchId, osFamily, JSON.stringify(batch.counters)),
    )
  }

  statements.push(db.prepare(STORE_BATCH_ID).bind(batchId, today))

  const results = await db.batch(statements)
  const stored = results.at(-1)?.meta.changes ?? 0
  return stored === 1 ? 'accepted' : 'repeated'
}
