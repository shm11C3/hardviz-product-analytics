import { addDays } from './date'

/** Days after a token's period ends before its row is deleted. */
export const TOKEN_RETENTION_DAYS = 3
/** Days a batch id is kept after the UTC day it arrived. */
export const BATCH_ID_RETENTION_DAYS = 7

export interface RetentionResult {
  dayTokens: number
  monthTokens: number
  batchIds: number
}

// A day token is deleted on day + 3. The ingest window accepts a day only
// until day + 2, so after deletion nothing can count that day again and its
// Active Installation counts are final.
const DELETE_DAY_TOKENS = `
  DELETE FROM installation_tokens WHERE period_kind = 'day' AND period <= ?1`

// A month token is deleted 3 days after the month's last day, which is the
// first of the next month + 2 days. The month's last day leaves the ingest
// window on the same date.
const DELETE_MONTH_TOKENS = `
  DELETE FROM installation_tokens
  WHERE period_kind = 'month' AND date(period || '-01', '+1 month', '+2 days') <= ?1`

const DELETE_BATCH_IDS = 'DELETE FROM batch_ids WHERE received_day <= ?1'

/**
 * Deletes the token rows and batch ids whose retention ended by UTC day
 * `today`. Aggregate tables carry no token and are kept.
 */
export async function applyRetention(db: D1Database, today: string): Promise<RetentionResult> {
  const [dayTokens, monthTokens, batchIds] = await db.batch([
    db.prepare(DELETE_DAY_TOKENS).bind(addDays(today, -TOKEN_RETENTION_DAYS)),
    db.prepare(DELETE_MONTH_TOKENS).bind(today),
    db.prepare(DELETE_BATCH_IDS).bind(addDays(today, -BATCH_ID_RETENTION_DAYS)),
  ])
  return {
    dayTokens: dayTokens?.meta.changes ?? 0,
    monthTokens: monthTokens?.meta.changes ?? 0,
    batchIds: batchIds?.meta.changes ?? 0,
  }
}
