import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import firstBatchOfMonth from '../examples/v1/first-batch-of-month.json'
import flagsAcrossMidnight from '../examples/v1/flags-across-midnight.json'
import heartbeat from '../examples/v1/heartbeat.json'
import schema from '../schema/batch.v1.schema.json'
import {
  APP_VERSION_PATTERN,
  BATCH_ID_PATTERN,
  CPU_ARCHES,
  DAY_PATTERN,
  FLAG_GROUPS,
  MAX_BODY_BYTES,
  MAX_COUNTER_COUNT,
  MAX_COUNTERS,
  MAX_FLAGS,
  MONTH_PATTERN,
  OS_FAMILIES,
  PRODUCT_EVENTS,
  STATE_FLAGS,
  TOKEN_PATTERN,
} from '../src/contract'
import { validateBatch } from '../src/ingest/validate'
import { postBatch } from './helpers'

const examples = {
  'first-batch-of-month': { body: firstBatchOfMonth, today: '2026-12-04' },
  heartbeat: { body: heartbeat, today: '2026-12-04' },
  'flags-across-midnight': { body: flagsAcrossMidnight, today: '2026-12-05' },
}

describe('contract v1 examples', () => {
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

// The JSON Schema is published for the client and for readers; the Worker
// validates with src/contract.ts. This keeps their lists and limits equal.
describe('published JSON Schema', () => {
  const { properties, $defs } = schema
  const counterItems = properties.counters.items

  it('lists the same enums', () => {
    expect(properties.osFamily.enum).toEqual(OS_FAMILIES)
    expect(properties.cpuArch.enum).toEqual(CPU_ARCHES)
    expect(properties.flags.items.enum).toEqual(STATE_FLAGS)
    expect(counterItems.properties.name.enum).toEqual(PRODUCT_EVENTS)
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
      .filter((group) => group.kind === 'exclusive')
      .map((group) => group.flags)
    expect(properties.flags.allOf.map((rule) => rule.contains.enum)).toEqual(exclusive)
    for (const rule of properties.flags.allOf) {
      expect([rule.minContains, rule.maxContains]).toEqual([1, 1])
    }
  })

  it('restricts the same flags to Windows', () => {
    const [osRule] = schema.allOf
    expect(osRule?.if.properties.osFamily).toEqual({ not: { const: 'windows' } })
    expect(osRule?.then.properties.flags.items.not.enum).toEqual(
      FLAG_GROUPS.provider_available.flags,
    )
  })
})
