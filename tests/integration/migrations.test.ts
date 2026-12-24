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
