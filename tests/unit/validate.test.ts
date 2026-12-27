import { describe, expect, it } from 'vitest'
import { MAX_COUNTER_COUNT, productEventsOf } from '../../src/contract'
import { addDays } from '../../src/date'
import { validateBatch } from '../../src/ingest/validate'

const TODAY = '2026-12-04'
const GO_LIVE = '2026-12'
const DAY_TOKEN = '0123456789abcdef0123456789abcdef'
const MONTH_TOKEN = 'fedcba9876543210fedcba9876543210'
const FLAGS = ['navigation.grouped', 'view.performance.panels', 'hardware.cpu_vendor.intel']
const V2_FLAGS = [
  ...FLAGS,
  'provider_available.pawnio_cpu',
  'provider_not_answered.superio.no_chip',
]

type Json = Record<string, unknown>

/** A valid heartbeat for TODAY, with `overrides` merged in (and into `installation`). */
function valid(overrides: Json = {}): Json {
  const { installation, ...rest } = overrides
  return {
    schemaVersion: 1,
    consentVersion: 1,
    batchId: '0b7c8a52-3f1e-4c2d-9a8b-1234567890ab',
    appVersion: '1.12.0',
    osFamily: 'windows',
    cpuArch: 'x86_64',
    cohortMonth: GO_LIVE,
    installation: { day: TODAY, dayToken: DAY_TOKEN, month: '2026-12', ...(installation as Json) },
    ...rest,
  }
}

/** `value` with `key` removed. */
function without(value: Json, key: string): Json {
  const { [key]: _, ...rest } = value
  return rest
}

function counter(overrides: Json = {}): Json {
  return { day: TODAY, name: 'screen_view.dashboard', count: 1, ...overrides }
}

const validate = (value: unknown, today = TODAY, goLive = GO_LIVE) =>
  validateBatch(value, today, goLive)

const INVALID = { ok: false, reason: 'invalid' }
const OUTSIDE = { ok: false, reason: 'outside_day_window' }

describe('validateBatch', () => {
  it('returns the batch it accepted, field by field', () => {
    expect(validate(valid())).toEqual({
      ok: true,
      batch: {
        schemaVersion: 1,
        consentVersion: 1,
        batchId: '0b7c8a52-3f1e-4c2d-9a8b-1234567890ab',
        appVersion: '1.12.0',
        osFamily: 'windows',
        cpuArch: 'x86_64',
        cohortMonth: '2026-12',
        installation: { day: TODAY, dayToken: DAY_TOKEN, month: '2026-12' },
      },
    })
  })

  it('omits the optional fields the body leaves out', () => {
    const result = validate(valid())
    if (!result.ok) throw new Error('expected a valid batch')
    expect(Object.keys(result.batch)).not.toContain('flags')
    expect(Object.keys(result.batch)).not.toContain('counters')
    expect(Object.keys(result.batch.installation)).not.toContain('monthToken')
  })

  it('stores 1.0.0, which HardwareVisualizer 1.13.0 sent, as 1.13.0', () => {
    expect(validate(valid({ appVersion: '1.0.0' }))).toMatchObject({
      ok: true,
      batch: { appVersion: '1.13.0' },
    })
    for (const version of ['1.13.0', '1.13.1', '0.0.0', '1.0.1']) {
      expect(validate(valid({ appVersion: version }))).toMatchObject({
        ok: true,
        batch: { appVersion: version },
      })
    }
  })

  it('keeps the month token, flags, and counters it accepted', () => {
    const counters = [counter(), counter({ name: 'screen_view.usage', count: 3 })]
    const result = validate(
      valid({ installation: { monthToken: MONTH_TOKEN }, flags: FLAGS, counters }),
    )
    expect(result).toMatchObject({
      ok: true,
      batch: { installation: { monthToken: MONTH_TOKEN }, flags: FLAGS, counters },
    })
  })

  describe('shape', () => {
    it.each([
      ['null', null],
      ['an array', [valid()]],
      ['a string', 'batch'],
      ['a number', 1],
      ['undefined (a body that is not JSON)', undefined],
    ])('refuses %s', (_, value) => {
      expect(validate(value)).toEqual(INVALID)
    })

    it.each([
      'schemaVersion',
      'consentVersion',
      'batchId',
      'appVersion',
      'osFamily',
      'cpuArch',
      'cohortMonth',
      'installation',
    ])('refuses a batch missing %s', (key) => {
      expect(validate(without(valid(), key))).toEqual(INVALID)
    })

    it.each(['day', 'dayToken', 'month'])('refuses an installation missing %s', (key) => {
      const body = valid()
      body.installation = without(body.installation as Json, key)
      expect(validate(body)).toEqual(INVALID)
    })

    it.each(['day', 'name', 'count'])('refuses a counter missing %s', (key) => {
      expect(validate(valid({ counters: [without(counter(), key)] }))).toEqual(INVALID)
    })

    it('refuses an unknown key at every level', () => {
      expect(validate(valid({ extra: 1 }))).toEqual(INVALID)
      expect(validate(valid({ installation: { extra: 1 } }))).toEqual(INVALID)
      expect(validate(valid({ counters: [counter({ extra: 1 })] }))).toEqual(INVALID)
    })

    it('refuses a required key that is inherited rather than own', () => {
      const body = Object.create({ cohortMonth: GO_LIVE }) as Json
      Object.assign(body, without(valid(), 'cohortMonth'))
      expect(validate(body)).toEqual(INVALID)
    })

    it('refuses an installation or counter that is not an object', () => {
      expect(validate({ ...valid(), installation: null })).toEqual(INVALID)
      expect(validate({ ...valid(), installation: 'x' })).toEqual(INVALID)
      expect(validate({ ...valid(), installation: [TODAY, DAY_TOKEN, '2026-12'] })).toEqual(INVALID)
      expect(validate(valid({ counters: [null] }))).toEqual(INVALID)
      expect(validate(valid({ counters: [[TODAY, 'screen_view.dashboard', 1]] }))).toEqual(INVALID)
    })

    it('rethrows an error that is not a validation failure', () => {
      const body = valid()
      Object.defineProperty(body, 'schemaVersion', {
        enumerable: true,
        get() {
          throw new TypeError('getter failed')
        },
      })
      expect(() => validate(body)).toThrow('getter failed')
    })
  })

  describe('versions and enums', () => {
    it('accepts only the published schema and consent pairs, as numbers', () => {
      expect(validate(valid()).ok).toBe(true)
      expect(validate(valid({ schemaVersion: 2, consentVersion: 2, flags: V2_FLAGS })).ok).toBe(
        true,
      )
      for (const value of [0, 3, '1', true, null]) {
        expect(validate(valid({ schemaVersion: value }))).toEqual(INVALID)
        expect(validate(valid({ consentVersion: value }))).toEqual(INVALID)
      }
    })

    it('refuses a schema version paired with the other version’s consent version', () => {
      expect(validate(valid({ schemaVersion: 1, consentVersion: 2 }))).toEqual(INVALID)
      expect(validate(valid({ schemaVersion: 2, consentVersion: 1 }))).toEqual(INVALID)
    })

    it('accepts every listed OS family and CPU architecture', () => {
      expect(validate(valid({ osFamily: 'macos', cpuArch: 'aarch64' })).ok).toBe(true)
      expect(validate(valid({ osFamily: 'linux' })).ok).toBe(true)
    })

    it('refuses values outside the lists, and non-strings', () => {
      for (const value of ['Windows', 'freebsd', '', 1, null]) {
        expect(validate(valid({ osFamily: value }))).toEqual(INVALID)
      }
      for (const value of ['x86', 'arm64', '', 64]) {
        expect(validate(valid({ cpuArch: value }))).toEqual(INVALID)
      }
    })

    it('refuses a batch id or app version that is not a matching string', () => {
      for (const value of ['not-a-uuid', 123, null, '0B7C8A52-3F1E-4C2D-9A8B-1234567890AB']) {
        expect(validate(valid({ batchId: value }))).toEqual(INVALID)
      }
      for (const value of ['1.12', '1.12.0-beta', 1.12, null]) {
        expect(validate(valid({ appVersion: value }))).toEqual(INVALID)
      }
    })

    // A pattern test or a string comparison would coerce ['x'] to 'x'.
    it('refuses a one-element array holding an otherwise valid value', () => {
      const wrap = (body: Json, key: string) => ({ ...body, [key]: [body[key]] })
      for (const key of ['batchId', 'appVersion', 'cohortMonth', 'osFamily', 'cpuArch']) {
        expect(validate(wrap(valid(), key)), key).toEqual(INVALID)
      }
      const installation = { ...(valid().installation as Json), monthToken: MONTH_TOKEN }
      for (const key of ['day', 'dayToken', 'month', 'monthToken']) {
        expect(validate({ ...valid(), installation: wrap(installation, key) }), key).toEqual(
          INVALID,
        )
      }
      for (const key of ['day', 'name', 'count']) {
        expect(validate(valid({ counters: [wrap(counter(), key)] })), key).toEqual(INVALID)
      }
    })
  })

  describe('installation', () => {
    it('refuses a day that is not a calendar date', () => {
      for (const day of ['2026-02-30', '2026-12-4', 20261204, null]) {
        expect(validate(valid({ installation: { day } }))).toEqual(INVALID)
      }
    })

    it('refuses a month that is malformed or not the month of its day', () => {
      for (const month of ['2026-13', '2026-11', '2027-12', 202612]) {
        expect(validate(valid({ installation: { month } }))).toEqual(INVALID)
      }
    })

    it('refuses malformed tokens', () => {
      for (const token of ['', DAY_TOKEN.toUpperCase(), `${DAY_TOKEN}0`, 1]) {
        expect(validate(valid({ installation: { dayToken: token } }))).toEqual(INVALID)
        expect(validate(valid({ installation: { monthToken: token } }))).toEqual(INVALID)
      }
    })

    it('accepts a month boundary when day and month agree', () => {
      const body = valid({ installation: { day: '2026-12-01', month: '2026-12' } })
      expect(validate(body, '2026-12-02').ok).toBe(true)
    })
  })

  describe('cohortMonth', () => {
    it('accepts the go-live month up to installation.month', () => {
      const body = valid({
        cohortMonth: '2026-11',
        installation: { day: '2027-01-03', month: '2027-01' },
      })
      expect(validate(body, '2027-01-03', '2026-11').ok).toBe(true)
      expect(validate({ ...body, cohortMonth: '2027-01' }, '2027-01-03', '2026-11').ok).toBe(true)
    })

    it('refuses a cohort before go-live or after installation.month', () => {
      expect(validate(valid({ cohortMonth: '2026-11' }))).toEqual(INVALID)
      expect(validate(valid({ cohortMonth: '2027-01' }))).toEqual(INVALID)
      expect(validate(valid({ cohortMonth: '2026-13' }), TODAY, '2026-01')).toEqual(INVALID)
    })

    it('refuses a malformed cohort that sorts between go-live and installation.month', () => {
      for (const cohortMonth of ['2026-11x', '2026-1', '2026-06-01']) {
        expect(validate(valid({ cohortMonth }), TODAY, '2026-01')).toEqual(INVALID)
      }
    })
  })

  describe('flags', () => {
    it('refuses a value that is not a non-empty array', () => {
      for (const flags of [[], 'navigation.grouped', null, {}]) {
        expect(validate(valid({ flags }))).toEqual(INVALID)
      }
    })

    it('refuses an unknown, non-string, or repeated flag', () => {
      expect(validate(valid({ flags: [...FLAGS, 'feature_on.unknown'] }))).toEqual(INVALID)
      expect(validate(valid({ flags: [...FLAGS, 1] }))).toEqual(INVALID)
      expect(
        validate(valid({ flags: [...FLAGS, 'feature_on.tray_widget', 'feature_on.tray_widget'] })),
      ).toEqual(INVALID)
    })

    it('refuses more than 64 entries', () => {
      const flags = [...FLAGS, ...Array.from({ length: 62 }, () => 'feature_on.tray_widget')]
      expect(flags).toHaveLength(65)
      expect(validate(valid({ flags }))).toEqual(INVALID)
    })

    it('requires exactly one variant of each exclusive group', () => {
      const [navigation, performance, cpu] = FLAGS as [string, string, string]
      expect(validate(valid({ flags: [performance, cpu] }))).toEqual(INVALID)
      expect(validate(valid({ flags: [navigation, cpu] }))).toEqual(INVALID)
      expect(validate(valid({ flags: [navigation, performance] }))).toEqual(INVALID)
      expect(validate(valid({ flags: [...FLAGS, 'navigation.classic'] }))).toEqual(INVALID)
      expect(validate(valid({ flags: [...FLAGS, 'hardware.cpu_vendor.amd'] }))).toEqual(INVALID)
    })

    it('accepts any subset of independent and multi-valued groups', () => {
      const flags = [
        ...FLAGS,
        'feature_on.tray_widget',
        'feature_on.close_to_tray',
        'hardware.gpu_vendor.nvidia',
        'hardware.gpu_vendor.intel',
      ]
      expect(validate(valid({ flags }))).toMatchObject({ ok: true, batch: { flags } })
    })

    it('accepts Windows-only flags from Windows alone', () => {
      const flags = [...FLAGS, 'provider_available.pawnio_cpu']
      expect(validate(valid({ flags })).ok).toBe(true)
      expect(validate(valid({ osFamily: 'linux', flags }))).toEqual(INVALID)
    })

    it('refuses a flag that a later schema version introduced in a schema 1 batch', () => {
      const flags = [...FLAGS, 'provider_not_answered.superio.no_chip']
      expect(validate(valid({ flags }))).toEqual(INVALID)
      expect(validate(valid({ schemaVersion: 2, consentVersion: 2, flags: V2_FLAGS })).ok).toBe(
        true,
      )
    })

    it('requires exactly one database flag from schema 3 and refuses it before', () => {
      const v3 = (flags: string[], version = 3) =>
        validate(valid({ schemaVersion: version, consentVersion: version, flags }))
      for (const flag of ['database.sqlite', 'database.duckdb', 'database.unavailable']) {
        expect(v3([...V2_FLAGS, flag]).ok).toBe(true)
        expect(v3([...V2_FLAGS, flag], 2)).toEqual(INVALID)
      }
      expect(v3(V2_FLAGS)).toEqual(INVALID)
      expect(v3([...V2_FLAGS, 'database.sqlite', 'database.duckdb'])).toEqual(INVALID)
    })

    describe('provider outcome, schema 2', () => {
      const v2 = (flags: string[], osFamily = 'windows') =>
        validate(valid({ schemaVersion: 2, consentVersion: 2, osFamily, flags }))
      const CPU_ANSWERED = 'provider_available.pawnio_cpu'
      const SUPERIO_ANSWERED = 'provider_available.superio'
      const CPU_REASON = 'provider_not_answered.pawnio_cpu.unsupported_cpu'
      const SUPERIO_REASON = 'provider_not_answered.superio.refused'

      it('accepts exactly one outcome per provider, answered or not', () => {
        for (const outcomes of [
          [CPU_ANSWERED, SUPERIO_ANSWERED],
          [CPU_REASON, SUPERIO_REASON],
          [CPU_ANSWERED, SUPERIO_REASON],
          [CPU_REASON, SUPERIO_ANSWERED],
        ]) {
          expect(v2([...FLAGS, ...outcomes]).ok).toBe(true)
        }
      })

      it('refuses a Windows set with no outcome for a provider', () => {
        expect(v2(FLAGS)).toEqual(INVALID)
        expect(v2([...FLAGS, CPU_ANSWERED])).toEqual(INVALID)
        expect(v2([...FLAGS, SUPERIO_REASON])).toEqual(INVALID)
      })

      it('refuses a Windows set with two outcomes for a provider', () => {
        const base = [...FLAGS, SUPERIO_ANSWERED]
        expect(v2([...base, CPU_ANSWERED, CPU_REASON])).toEqual(INVALID)
        expect(v2([...base, CPU_REASON, 'provider_not_answered.pawnio_cpu.access_failed'])).toEqual(
          INVALID,
        )
        expect(v2([...FLAGS, CPU_ANSWERED, SUPERIO_ANSWERED, SUPERIO_REASON])).toEqual(INVALID)
      })

      it('refuses provider_not_answered flags outside Windows and requires none there', () => {
        expect(v2([...FLAGS], 'macos').ok).toBe(true)
        expect(v2([...FLAGS], 'linux').ok).toBe(true)
        expect(v2([...FLAGS, SUPERIO_REASON], 'macos')).toEqual(INVALID)
        expect(v2([...FLAGS, CPU_ANSWERED], 'linux')).toEqual(INVALID)
      })

      it('leaves a schema 2 batch without flags valid', () => {
        expect(validate(valid({ schemaVersion: 2, consentVersion: 2 })).ok).toBe(true)
      })
    })
  })

  describe('counters', () => {
    it('accepts an empty list', () => {
      expect(validate(valid({ counters: [] }))).toMatchObject({ ok: true, batch: { counters: [] } })
    })

    it('refuses a value that is not an array', () => {
      for (const counters of [counter(), 'x', null]) {
        expect(validate(valid({ counters }))).toEqual(INVALID)
      }
    })

    it('accepts 64 counters and refuses 65', () => {
      const all = [-2, -1, 0, 1, 2].flatMap((offset) =>
        productEventsOf(1).map((name) => counter({ day: addDays(TODAY, offset), name })),
      )
      expect(validate(valid({ counters: all.slice(0, 64) })).ok).toBe(true)
      expect(validate(valid({ counters: all.slice(0, 65) }))).toEqual(INVALID)
    })

    it('accepts counts from 1 to the published maximum, integers only', () => {
      for (const count of [1, 2, MAX_COUNTER_COUNT]) {
        expect(validate(valid({ counters: [counter({ count })] })).ok).toBe(true)
      }
      for (const count of [0, -1, MAX_COUNTER_COUNT + 1, 1.5, '1', null, Number.NaN]) {
        expect(validate(valid({ counters: [counter({ count })] }))).toEqual(INVALID)
      }
    })

    it('refuses an unknown event or a malformed day', () => {
      expect(validate(valid({ counters: [counter({ name: 'screen_view.unknown' })] }))).toEqual(
        INVALID,
      )
      expect(validate(valid({ counters: [counter({ day: '2026-12-32' })] }))).toEqual(INVALID)
    })

    it('accepts the Workload Periods tab event in schema 2 and refuses it in schema 1', () => {
      const counters = [counter({ name: 'capability.insight_opened.workload' })]
      expect(validate(valid({ counters }))).toEqual(INVALID)
      expect(validate(valid({ schemaVersion: 2, consentVersion: 2, counters }))).toMatchObject({
        ok: true,
        batch: { counters },
      })
    })

    it('refuses a (day, name) pair twice but not a pair that differs in either', () => {
      expect(validate(valid({ counters: [counter(), counter({ count: 2 })] }))).toEqual(INVALID)
      const otherDay = counter({ day: '2026-12-03' })
      const otherName = counter({ name: 'screen_view.usage' })
      expect(validate(valid({ counters: [counter(), otherDay, otherName] })).ok).toBe(true)
    })
  })

  describe('day window', () => {
    it('accepts installation days up to two days either side of today', () => {
      for (const offset of [-2, -1, 0, 1, 2]) {
        const day = addDays(TODAY, offset)
        const body = valid({ installation: { day, month: day.slice(0, 7) } })
        expect(validate(body).ok).toBe(true)
      }
    })

    it('reports an installation day three days away as outside the window', () => {
      for (const offset of [-3, 3]) {
        const day = addDays(TODAY, offset)
        expect(validate(valid({ installation: { day, month: day.slice(0, 7) } }))).toEqual(OUTSIDE)
      }
    })

    it('reports any counter day outside the window', () => {
      for (const day of ['2026-12-01', '2026-12-07']) {
        const counters = [counter(), counter({ day })]
        expect(validate(valid({ counters }))).toEqual(OUTSIDE)
      }
      const edges = [counter({ day: '2026-12-02' }), counter({ day: '2026-12-06' })]
      expect(validate(valid({ counters: edges })).ok).toBe(true)
    })

    it('reports a shape error before the day window', () => {
      const body = valid({ installation: { day: '2026-11-01', month: '2026-11' }, extra: 1 })
      expect(validate(body, TODAY, '2026-01')).toEqual(INVALID)
    })
  })
})
