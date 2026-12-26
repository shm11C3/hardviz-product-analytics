import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { rows } from '../helpers'

/** Runs one migration's statements again, on whatever the tables hold now. */
async function rerun(name: string): Promise<void> {
  const migration = env.TEST_MIGRATIONS.find((candidate) => candidate.name === name)
  if (migration === undefined) throw new Error(`no migration named ${name}`)
  await env.DB.batch(migration.queries.map((query) => env.DB.prepare(query)))
}

async function insertInstallations(
  periodKind: string,
  period: string,
  osFamily: string,
  appVersion: string,
  installations: number,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO active_installations
       (period_kind, period, cohort_month, os_family, cpu_arch, app_version, installations)
     VALUES (?, ?, '2026-12', ?, 'x86_64', ?, ?)`,
  )
    .bind(periodKind, period, osFamily, appVersion, installations)
    .run()
}

async function insertMarks(marks: [string, string, string][]): Promise<void> {
  await env.DB.batch(
    marks.map(([periodKind, period, reason]) =>
      env.DB.prepare(
        `INSERT INTO suspect_periods (period_kind, period, reason, marked_on)
         VALUES (?, ?, ?, '2026-12-06')`,
      ).bind(periodKind, period, reason),
    ),
  )
}

const installationRows = () =>
  rows(
    `SELECT period_kind, period, os_family, app_version, installations
     FROM active_installations ORDER BY period_kind, period, os_family, app_version`,
  )

/** The reason recorded in production for the 2026-12 mark, word for word. */
const VERSION_LABEL_REASON =
  'app_version is 1.0.0 for every release: the client sends CARGO_PKG_VERSION, which the release build does not update. Version breakdowns are wrong; totals, OS, architecture, and cohort are unaffected.'

describe('0003_relabel_app_version_1_0_0', () => {
  const MIGRATION = '0003_relabel_app_version_1_0_0.sql'

  it('relabels 1.0.0 as 1.13.0, adding to an existing 1.13.0 row', async () => {
    await insertInstallations('day', '2026-12-06', 'windows', '1.0.0', 8)
    await insertInstallations('day', '2026-12-07', 'windows', '1.0.0', 12)
    await insertInstallations('day', '2026-12-07', 'windows', '1.13.0', 2)
    await insertInstallations('day', '2026-12-07', 'linux', '1.13.1', 5)
    await insertInstallations('month', '2026-12', 'windows', '1.0.0', 15)

    await rerun(MIGRATION)

    expect(await installationRows()).toEqual([
      {
        period_kind: 'day',
        period: '2026-12-06',
        os_family: 'windows',
        app_version: '1.13.0',
        installations: 8,
      },
      {
        period_kind: 'day',
        period: '2026-12-07',
        os_family: 'linux',
        app_version: '1.13.1',
        installations: 5,
      },
      {
        period_kind: 'day',
        period: '2026-12-07',
        os_family: 'windows',
        app_version: '1.13.0',
        installations: 14,
      },
      {
        period_kind: 'month',
        period: '2026-12',
        os_family: 'windows',
        app_version: '1.13.0',
        installations: 15,
      },
    ])
  })

  it('changes nothing when run again', async () => {
    await insertInstallations('day', '2026-12-06', 'windows', '1.0.0', 8)
    await rerun(MIGRATION)
    const once = await installationRows()

    await rerun(MIGRATION)

    expect(await installationRows()).toEqual(once)
  })

  it('removes the 2026-12 suspect mark for the version label and keeps other marks', async () => {
    await insertMarks([
      ['month', '2026-12', VERSION_LABEL_REASON],
      ['day', '2026-12-10', 'Spike in one app version'],
    ])

    await rerun(MIGRATION)

    expect(await rows('SELECT period_kind, period FROM suspect_periods')).toEqual([
      { period_kind: 'day', period: '2026-12-10' },
    ])
  })

  it('keeps a 2026-12 mark recorded for another reason, even one naming the label', async () => {
    for (const reason of [
      'Spike in one OS family',
      'app_version is 1.0.0; also an unexplained OS spike',
      `${VERSION_LABEL_REASON} Also a spike in one OS family.`,
    ]) {
      await env.DB.prepare('DELETE FROM suspect_periods').run()
      await insertMarks([['month', '2026-12', reason]])

      await rerun(MIGRATION)

      expect(await rows('SELECT reason FROM suspect_periods')).toEqual([{ reason }])
    }
  })
})

describe('0004_flags_by_schema_version', () => {
  const MIGRATION = '0004_flags_by_schema_version.sql'

  /**
   * Puts flag_census and flag_totals back in their 0001 shape, from 0001's own
   * statements, with the rows a deployed database holds before 0004 runs.
   */
  async function restorePre0004Tables(): Promise<void> {
    const initial = env.TEST_MIGRATIONS.find((m) => m.name === '0001_initial.sql')
    const create = (table: string) =>
      initial?.queries.find((query) => query.includes(`CREATE TABLE ${table} `))
    const statements = ['flag_census', 'flag_totals'].map((table) => create(table))
    if (statements.some((statement) => statement === undefined)) {
      throw new Error('0001_initial.sql no longer creates the flag tables')
    }
    await env.DB.batch([
      env.DB.prepare('DROP TABLE flag_census'),
      env.DB.prepare('DROP TABLE flag_totals'),
      ...statements.map((statement) => env.DB.prepare(statement as string)),
      env.DB.prepare("INSERT INTO flag_census VALUES ('2026-12-06', 'windows', 30)"),
      env.DB.prepare("INSERT INTO flag_census VALUES ('2026-12-06', 'linux', 4)"),
      env.DB.prepare(
        "INSERT INTO flag_totals VALUES ('2026-12-06', 'navigation.grouped', 'windows', 21)",
      ),
      env.DB.prepare(
        "INSERT INTO flag_totals VALUES ('2026-12-06', 'navigation.classic', 'windows', 9)",
      ),
    ])
  }

  it('keeps every census and flag total row, as schema 1', async () => {
    await restorePre0004Tables()

    await rerun(MIGRATION)

    expect(await rows('SELECT * FROM flag_census ORDER BY os_family')).toEqual([
      { day: '2026-12-06', os_family: 'linux', schema_version: 1, batches: 4 },
      { day: '2026-12-06', os_family: 'windows', schema_version: 1, batches: 30 },
    ])
    expect(await rows('SELECT * FROM flag_totals ORDER BY name')).toEqual([
      {
        day: '2026-12-06',
        name: 'navigation.classic',
        os_family: 'windows',
        schema_version: 1,
        total: 9,
      },
      {
        day: '2026-12-06',
        name: 'navigation.grouped',
        os_family: 'windows',
        schema_version: 1,
        total: 21,
      },
    ])
  })

  it('lets one day, flag, and OS family hold a row per schema version, and no schema version below 1', async () => {
    await env.DB.prepare("INSERT INTO flag_census VALUES ('2026-12-06', 'windows', 1, 30)").run()
    await env.DB.prepare("INSERT INTO flag_census VALUES ('2026-12-06', 'windows', 2, 5)").run()
    await expect(
      env.DB.prepare("INSERT INTO flag_census VALUES ('2026-12-06', 'windows', 2, 1)").run(),
    ).rejects.toThrow(/UNIQUE/)
    await expect(
      env.DB.prepare("INSERT INTO flag_census VALUES ('2026-12-06', 'windows', 0, 1)").run(),
    ).rejects.toThrow(/CHECK/)
    await expect(
      env.DB.prepare(
        "INSERT INTO flag_totals VALUES ('2026-12-06', 'navigation.grouped', 'macos', 0, 1)",
      ).run(),
    ).rejects.toThrow(/CHECK/)
  })
})
