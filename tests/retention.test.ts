import { createExecutionContext, createScheduledController } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import worker from '../src/index'
import { applyRetention } from '../src/retention'
import { batch, COMPLETE_FLAGS, postBatch, randomToken, rows } from './helpers'

function insertToken(periodKind: 'day' | 'month', period: string) {
  return env.DB.prepare(
    'INSERT INTO installation_tokens (period_kind, period, token) VALUES (?, ?, ?)',
  )
    .bind(periodKind, period, randomToken())
    .run()
}

function insertBatchId(receivedDay: string) {
  return env.DB.prepare('INSERT INTO batch_ids (batch_id, received_day) VALUES (?, ?)')
    .bind(crypto.randomUUID(), receivedDay)
    .run()
}

async function tokenPeriods(periodKind: 'day' | 'month'): Promise<string[]> {
  const results = await rows<{ period: string }>(
    'SELECT period FROM installation_tokens WHERE period_kind = ? ORDER BY period',
    periodKind,
  )
  return results.map(({ period }) => period)
}

describe('retention', () => {
  it('deletes day-token rows three days after their day', async () => {
    for (const day of ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']) {
      await insertToken('day', day)
    }

    await applyRetention(env.DB, '2026-12-05')
    expect(await tokenPeriods('day')).toEqual(['2026-12-03', '2026-12-04'])

    await applyRetention(env.DB, '2026-12-06')
    expect(await tokenPeriods('day')).toEqual(['2026-12-04'])
  })

  it('deletes month-token rows three days after their month ends', async () => {
    await insertToken('month', '2026-12')
    await insertToken('month', '2027-01')

    // 2026-12 ends on the 31st; its tokens go on 2027-01-03.
    await applyRetention(env.DB, '2027-01-02')
    expect(await tokenPeriods('month')).toEqual(['2026-12', '2027-01'])

    await applyRetention(env.DB, '2027-01-03')
    expect(await tokenPeriods('month')).toEqual(['2027-01'])

    // February's length decides the date: 2027-02 ends on the 28th.
    await insertToken('month', '2027-02')
    await applyRetention(env.DB, '2027-03-02')
    expect(await tokenPeriods('month')).toContain('2027-02')
    await applyRetention(env.DB, '2027-03-03')
    expect(await tokenPeriods('month')).not.toContain('2027-02')
  })

  it('keeps batch ids for 7 days after they arrived', async () => {
    await insertBatchId('2026-12-01')
    await insertBatchId('2026-12-02')

    await applyRetention(env.DB, '2026-12-08')
    expect(await rows('SELECT received_day FROM batch_ids')).toEqual([
      { received_day: '2026-12-02' },
    ])
  })

  it('keeps every aggregate table', async () => {
    await postBatch(
      batch({
        installation: { monthToken: randomToken() },
        flags: COMPLETE_FLAGS,
        counters: [{ day: '2026-12-04', name: 'screen_view.usage', count: 1 }],
      }),
    )
    const tables = [
      'active_installations',
      'flag_census',
      'flag_totals',
      'event_counters',
      'quality_counters',
    ]
    const before = await Promise.all(tables.map((table) => rows(`SELECT * FROM ${table}`)))

    await applyRetention(env.DB, '2027-06-01')

    expect(await rows('SELECT * FROM installation_tokens')).toEqual([])
    expect(await rows('SELECT * FROM batch_ids')).toEqual([])
    expect(await Promise.all(tables.map((table) => rows(`SELECT * FROM ${table}`)))).toEqual(before)
  })

  // Counts are final once tokens are gone: the day window already refuses
  // every batch that could add to them.
  it('never re-counts a day whose tokens were deleted', async () => {
    const dayToken = randomToken()
    const body = { installation: { day: '2026-12-04', dayToken } }
    expect((await postBatch(batch(body), { today: '2026-12-06' })).status).toBe(202)

    await applyRetention(env.DB, '2026-12-07')
    expect(await tokenPeriods('day')).toEqual([])

    const late = await postBatch(batch(body), { today: '2026-12-07' })
    expect(late.status).toBe(400)
    expect(
      await rows("SELECT installations FROM active_installations WHERE period_kind = 'day'"),
    ).toEqual([{ installations: 1 }])
  })

  it('runs from the Cron Trigger with the scheduled UTC date', async () => {
    await insertToken('day', '2026-12-01')
    await insertToken('day', '2026-12-02')

    // 23:59 UTC on 12-04 is still 12-04: only 12-01 has expired.
    const controller = createScheduledController({
      scheduledTime: new Date('2026-12-04T23:59:00Z'),
      cron: '15 0 * * *',
    })
    await worker.scheduled(controller, env, createExecutionContext())

    expect(await tokenPeriods('day')).toEqual(['2026-12-02'])
  })
})
