import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import firstBatchOfMonth from '../examples/v1/first-batch-of-month.json'
import flagsAcrossMidnight from '../examples/v1/flags-across-midnight.json'
import heartbeat from '../examples/v1/heartbeat.json'
import macosNoProviderFlags from '../examples/v2/macos-no-provider-flags.json'
import windowsSuperioNotAnswered from '../examples/v2/windows-superio-not-answered.json'
import macosDuckdb from '../examples/v3/macos-duckdb.json'
import windowsSqlite from '../examples/v3/windows-sqlite.json'
import schemaV1 from '../schema/batch.v1.schema.json'
import schemaV2 from '../schema/batch.v2.schema.json'
import schemaV3 from '../schema/batch.v3.schema.json'
import {
  APP_VERSION_PATTERN,
  BATCH_ID_PATTERN,
  CONSENT_VERSION_OF_SCHEMA,
  CPU_ARCHES,
  DAY_PATTERN,
  FLAG_GROUPS,
  flagAllowedOn,
  flagSince,
  MAX_BODY_BYTES,
  MAX_COUNTER_COUNT,
  MAX_COUNTERS,
  MAX_FLAGS,
  MONTH_PATTERN,
  OS_FAMILIES,
  productEventsOf,
  providerOutcomeFlags,
  STATE_FLAGS,
  TOKEN_PATTERN,
} from '../src/contract'
import { validateBatch } from '../src/ingest/validate'
import { postBatch } from './helpers'

const examples = {
  'v1/first-batch-of-month': { body: firstBatchOfMonth, today: '2026-12-04' },
  'v1/heartbeat': { body: heartbeat, today: '2026-12-04' },
  'v1/flags-across-midnight': { body: flagsAcrossMidnight, today: '2026-12-05' },
  'v2/windows-superio-not-answered': { body: windowsSuperioNotAnswered, today: '2026-12-10' },
  'v2/macos-no-provider-flags': { body: macosNoProviderFlags, today: '2026-12-10' },
  'v3/windows-sqlite': { body: windowsSqlite, today: '2026-12-10' },
  'v3/macos-duckdb': { body: macosDuckdb, today: '2026-12-10' },
}

describe('contract examples', () => {
  for (const [name, { body, today }] of Object.entries(examples)) {
    it(`accepts ${name}`, async () => {
      expect(validateBatch(body, today, env.GO_LIVE_MONTH)).toMatchObject({ ok: true })
      expect((await postBatch(body, { today })).status).toBe(202)
    })
  }

  it('fits every example in the body limit', () => {
    for (const { body } of Object.values(examples)) {
      expect(new TextEncoder().encode(JSON.stringify(body)).byteLength).toBeLessThan(MAX_BODY_BYTES)
    }
  })
})

interface OsRule {
  if: { properties: { osFamily: unknown } }
  then: { properties: { flags: { items: { not: { enum: string[] } } } } }
}

interface OutcomeRule {
  if: { properties: { osFamily: unknown } }
  then: {
    properties: {
      flags: { contains: { enum: string[] }; minContains: number; maxContains: number }
    }
  }
}

/** The flags a batch of `version` may carry: those introduced by it or earlier. */
const flagsOf = (version: number) => STATE_FLAGS.filter((flag) => flagSince(flag) <= version)

// The JSON Schemas are published for the client and for readers; the Worker
// validates with src/contract.ts. This keeps their lists and limits equal.
describe.each([
  [1, schemaV1],
  [2, schemaV2],
  [3, schemaV3],
] as const)('published JSON Schema, contract v%i', (version, schema) => {
  const { properties, $defs } = schema
  const counterItems = properties.counters.items

  it('pairs the schema version with its consent version', () => {
    expect(properties.schemaVersion).toEqual({ const: version })
    expect(properties.consentVersion).toEqual({
      const: CONSENT_VERSION_OF_SCHEMA[version],
    })
  })

  it('lists the same enums', () => {
    expect(properties.osFamily.enum).toEqual(OS_FAMILIES)
    expect(properties.cpuArch.enum).toEqual(CPU_ARCHES)
    expect(properties.flags.items.enum).toEqual(flagsOf(version))
    expect(counterItems.properties.name.enum).toEqual(productEventsOf(version))
  })

  it('states the same limits and patterns', () => {
    expect(properties.flags.maxItems).toBe(MAX_FLAGS)
    expect(properties.counters.maxItems).toBe(MAX_COUNTERS)
    expect(counterItems.properties.count).toEqual({
      type: 'integer',
      minimum: 1,
      maximum: MAX_COUNTER_COUNT,
    })
    expect(properties.batchId.pattern).toBe(BATCH_ID_PATTERN)
    expect(properties.appVersion.pattern).toBe(APP_VERSION_PATTERN)
    expect($defs.token.pattern).toBe(TOKEN_PATTERN)
    expect($defs.day.pattern).toBe(DAY_PATTERN)
    expect($defs.month.pattern).toBe(MONTH_PATTERN)
    expect(schema.description).toContain(`${MAX_BODY_BYTES} bytes`)
    expect(schema.description).toContain(`before ${env.GO_LIVE_MONTH}`)
  })

  it('requires exactly one variant of the same exclusive groups', () => {
    const exclusive = Object.values(FLAG_GROUPS)
      .filter((group) => group.kind === 'exclusive' && group.since <= version)
      .map((group) => group.flags)
    expect(properties.flags.allOf.map((rule) => rule.contains.enum)).toEqual(exclusive)
    for (const rule of properties.flags.allOf) {
      expect([rule.minContains, rule.maxContains]).toEqual([1, 1])
    }
  })

  it('restricts the same flags to Windows', () => {
    const [osRule] = schema.allOf as unknown as OsRule[]
    const windowsOnly = flagsOf(version).filter((flag) => !flagAllowedOn(flag, 'macos'))
    expect(osRule?.if.properties.osFamily).toEqual({ not: { const: 'windows' } })
    expect(osRule?.then.properties.flags.items.not.enum).toEqual(windowsOnly)
  })
})

describe('published JSON Schema, provider outcome', () => {
  it.each([
    [2, schemaV2],
    [3, schemaV3],
  ] as const)(
    'requires, on Windows, exactly one outcome flag per provider in v%i, as the Worker does',
    (version, schema) => {
      const [, ...outcomeRules] = schema.allOf as unknown as OutcomeRule[]
      expect(outcomeRules.map((rule) => rule.then.properties.flags.contains.enum)).toEqual(
        providerOutcomeFlags('windows', version),
      )
      for (const rule of outcomeRules) {
        expect(rule.if.properties.osFamily).toEqual({ const: 'windows' })
        expect([
          rule.then.properties.flags.minContains,
          rule.then.properties.flags.maxContains,
        ]).toEqual([1, 1])
      }
    },
  )

  it('leaves schema 1 without an outcome rule, so a Windows set may omit provider_available', () => {
    expect(schemaV1.allOf).toHaveLength(1)
  })
})
