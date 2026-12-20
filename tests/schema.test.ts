import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

interface ColumnRow {
  table_name: string
  column_name: string
}

/**
 * The column names of every application table, in declaration order, keyed by
 * table name. SQLite, Cloudflare (`_cf_*`), and migration bookkeeping tables
 * are left out, so the result is exactly what the migrations created.
 */
async function columnsByTable(): Promise<Record<string, string[]>> {
  const { results } = await env.DB.prepare(
    `SELECT m.name AS table_name, c.name AS column_name
     FROM sqlite_master m, pragma_table_info(m.name) c
     WHERE m.type = 'table'
       AND m.name NOT LIKE 'sqlite_%'
       AND m.name NOT LIKE '_cf_%'
       AND m.name <> 'd1_migrations'
     ORDER BY m.name, c.cid`,
  ).all<ColumnRow>()

  const tables: Record<string, string[]> = {}
  for (const row of results) {
    tables[row.table_name] ??= []
    tables[row.table_name]?.push(row.column_name)
  }
  return tables
}

function insertToken(periodKind: string, period: string, token: string) {
  return env.DB.prepare(
    'INSERT INTO installation_tokens (period_kind, period, token) VALUES (?, ?, ?)',
  )
    .bind(periodKind, period, token)
    .run()
}

const TOKEN = 'a'.repeat(32)

describe('D1 schema', () => {
  // The pin is the review point for every stored value: a new table or column
  // fails here until the test, and the README's storage table, are updated.
  it('stores exactly the contract tables and columns', async () => {
    expect(await columnsByTable()).toEqual({
      active_installations: [
        'period_kind',
        'period',
        'cohort_month',
        'os_family',
        'cpu_arch',
        'app_version',
        'installations',
      ],
      batch_ids: ['batch_id', 'received_day'],
      event_counters: ['day', 'name', 'os_family', 'total'],
      flag_census: ['day', 'os_family', 'schema_version', 'batches'],
      flag_totals: ['day', 'name', 'os_family', 'schema_version', 'total'],
      installation_tokens: ['period_kind', 'period', 'token'],
      quality_counters: ['day', 'counter', 'value'],
      suspect_periods: ['period_kind', 'period', 'reason', 'marked_on'],
    })
  })

  it('keeps tokens apart from every dimension, flag, and batch id', async () => {
    const tables = await columnsByTable()
    const withToken = Object.entries(tables).filter(([, columns]) => columns.includes('token'))

    expect(withToken).toEqual([['installation_tokens', ['period_kind', 'period', 'token']]])
  })

  it('has no per-installation flag row', async () => {
    const tables = await columnsByTable()
    const flagTables = ['flag_totals', 'flag_census']

    for (const table of flagTables) {
      expect(tables[table]).not.toContain('token')
      expect(tables[table]).not.toContain('batch_id')
      expect(tables[table]).not.toContain('cohort_month')
      expect(tables[table]).not.toContain('app_version')
    }
    // The schema version is the only added key: a version is a count's own
    // dimension, not something that ties one installation's flags together.
    expect(tables.flag_totals).toContain('schema_version')
    expect(tables.flag_census).toContain('schema_version')
    // A flag total is one name per row, so no row can hold two flags.
    expect(tables.flag_totals?.filter((column) => column === 'name')).toHaveLength(1)
  })

  it('stores no request metadata', async () => {
    const columns = Object.values(await columnsByTable()).flat()
    const metadata = /ip|addr|agent|header|body|country|asn|referer|host/i

    expect(columns.filter((column) => metadata.test(column))).toEqual([])
  })

  it('keeps one token row per period kind, period, and token', async () => {
    await insertToken('day', '2026-12-04', TOKEN)

    await expect(insertToken('day', '2026-12-04', TOKEN)).rejects.toThrow(/UNIQUE/)

    // The same token value in another period or period kind is another row.
    await insertToken('day', '2026-12-05', TOKEN)
    await insertToken('month', '2026-12', TOKEN)

    const { results } = await env.DB.prepare(
      'SELECT period_kind, period FROM installation_tokens WHERE token = ? ORDER BY 1, 2',
    )
      .bind(TOKEN)
      .all()
    expect(results).toEqual([
      { period_kind: 'day', period: '2026-12-04' },
      { period_kind: 'day', period: '2026-12-05' },
      { period_kind: 'month', period: '2026-12' },
    ])
  })

  it('rejects dimensions outside the contract enums', async () => {
    const insert = (osFamily: string, cpuArch: string) =>
      env.DB.prepare(
        `INSERT INTO active_installations
           (period_kind, period, cohort_month, os_family, cpu_arch, app_version, installations)
         VALUES ('day', '2026-12-04', '2026-12', ?, ?, '1.12.0', 1)`,
      )
        .bind(osFamily, cpuArch)
        .run()

    await expect(insert('freebsd', 'x86_64')).rejects.toThrow(/CHECK/)
    await expect(insert('windows', 'riscv64')).rejects.toThrow(/CHECK/)
    await expect(insert('windows', 'x86_64')).resolves.toBeDefined()
  })

  it('rejects quality counters outside the published reasons', async () => {
    await expect(
      env.DB.prepare(
        "INSERT INTO quality_counters (day, counter, value) VALUES ('2026-12-04', 'other', 1)",
      ).run(),
    ).rejects.toThrow(/CHECK/)
  })
})
