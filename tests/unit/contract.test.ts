import { describe, expect, it } from 'vitest'
import {
  APP_VERSION_PATTERN,
  BATCH_ID_PATTERN,
  CONSENT_VERSION_OF_SCHEMA,
  DAY_PATTERN,
  FLAG_GROUPS,
  flagAllowedOn,
  flagSince,
  MONTH_PATTERN,
  OS_FAMILIES,
  PRODUCT_EVENTS,
  productEventsOf,
  providerOf,
  providerOutcomeFlags,
  SCHEMA_VERSIONS,
  STATE_FLAGS,
  type StateFlag,
  TOKEN_PATTERN,
} from '../../src/contract'

describe('STATE_FLAGS', () => {
  it('lists every flag of every group once, in group order', () => {
    expect(STATE_FLAGS).toEqual(Object.values(FLAG_GROUPS).flatMap((group) => group.flags))
    expect(new Set(STATE_FLAGS).size).toBe(STATE_FLAGS.length)
    expect(STATE_FLAGS[0]).toBe('feature_on.hardware_archive')
    expect(STATE_FLAGS.at(-1)).toBe('database.unavailable')
  })
})

describe('flagAllowedOn', () => {
  it('allows a group without an OS restriction on every OS family', () => {
    for (const osFamily of OS_FAMILIES) {
      expect(flagAllowedOn('navigation.grouped', osFamily)).toBe(true)
      expect(flagAllowedOn('hardware.gpu_vendor.apple', osFamily)).toBe(true)
    }
  })

  it('allows a restricted group only on its OS families', () => {
    const providerFlags = [
      ...FLAG_GROUPS.provider_available.flags,
      ...FLAG_GROUPS['provider_not_answered.pawnio_cpu'].flags,
      ...FLAG_GROUPS['provider_not_answered.superio'].flags,
    ]
    for (const flag of providerFlags) {
      expect(flagAllowedOn(flag, 'windows')).toBe(true)
      expect(flagAllowedOn(flag, 'macos')).toBe(false)
      expect(flagAllowedOn(flag, 'linux')).toBe(false)
    }
  })

  it('treats a flag outside every group as unrestricted', () => {
    expect(flagAllowedOn('unknown.flag' as StateFlag, 'linux')).toBe(true)
  })
})

describe('published versions', () => {
  it('pairs each schema version with exactly one consent version', () => {
    expect(SCHEMA_VERSIONS).toEqual([1, 2, 3])
    expect(CONSENT_VERSION_OF_SCHEMA).toEqual({ 1: 1, 2: 2, 3: 3 })
  })
})

describe('flagSince', () => {
  it('gives provider_not_answered flags 2, database flags 3, and every other flag 1', () => {
    for (const flag of STATE_FLAGS) {
      const since = flag.startsWith('provider_not_answered.')
        ? 2
        : flag.startsWith('database.')
          ? 3
          : 1
      expect(flagSince(flag)).toBe(since)
    }
  })
})

describe('productEventsOf', () => {
  it('gives schema 2 and later every event and schema 1 all but the Workload Periods tab', () => {
    expect(productEventsOf(2)).toEqual(PRODUCT_EVENTS)
    expect(productEventsOf(3)).toEqual(PRODUCT_EVENTS)
    expect(productEventsOf(1)).toEqual(
      PRODUCT_EVENTS.filter((name) => name !== 'capability.insight_opened.workload'),
    )
  })
})

describe('providerOf', () => {
  it('names the provider of an availability flag and of a reason flag alike', () => {
    expect(providerOf('provider_available.pawnio_cpu')).toBe('pawnio_cpu')
    expect(providerOf('provider_not_answered.pawnio_cpu.unsupported_cpu')).toBe('pawnio_cpu')
    expect(providerOf('provider_available.superio')).toBe('superio')
    expect(providerOf('provider_not_answered.superio.no_chip')).toBe('superio')
  })

  it('names no provider for a flag that reports on none', () => {
    expect(providerOf('navigation.grouped')).toBeUndefined()
  })
})

describe('providerOutcomeFlags', () => {
  it('requires one outcome per provider on Windows from schema 2, pairing available with reasons', () => {
    const [cpu, superio] = providerOutcomeFlags('windows', 2)
    expect(cpu).toEqual([
      'provider_available.pawnio_cpu',
      ...FLAG_GROUPS['provider_not_answered.pawnio_cpu'].flags,
    ])
    expect(superio).toEqual([
      'provider_available.superio',
      ...FLAG_GROUPS['provider_not_answered.superio'].flags,
    ])
    expect(providerOutcomeFlags('windows', 2)).toHaveLength(2)
  })

  it('requires no outcome in schema 1, which may leave provider_available out', () => {
    expect(providerOutcomeFlags('windows', 1)).toEqual([])
  })

  it('requires no outcome where the providers are not sampled', () => {
    expect(providerOutcomeFlags('macos', 2)).toEqual([])
    expect(providerOutcomeFlags('linux', 2)).toEqual([])
  })
})

describe('published patterns', () => {
  const matches = (pattern: string, value: string) => new RegExp(pattern).test(value)

  it('accepts only lowercase UUID v4 batch ids', () => {
    expect(matches(BATCH_ID_PATTERN, '0b7c8a52-3f1e-4c2d-9a8b-1234567890ab')).toBe(true)
    expect(matches(BATCH_ID_PATTERN, '0B7C8A52-3F1E-4C2D-9A8B-1234567890AB')).toBe(false)
    // Version 1, and a variant outside 8, 9, a, b.
    expect(matches(BATCH_ID_PATTERN, '0b7c8a52-3f1e-1c2d-9a8b-1234567890ab')).toBe(false)
    expect(matches(BATCH_ID_PATTERN, '0b7c8a52-3f1e-4c2d-7a8b-1234567890ab')).toBe(false)
    expect(matches(BATCH_ID_PATTERN, ' 0b7c8a52-3f1e-4c2d-9a8b-1234567890ab')).toBe(false)
    expect(matches(BATCH_ID_PATTERN, '0b7c8a52-3f1e-4c2d-9a8b-1234567890abc')).toBe(false)
  })

  it('accepts only 32 lowercase hex digits as a token', () => {
    expect(matches(TOKEN_PATTERN, '0123456789abcdef0123456789abcdef')).toBe(true)
    expect(matches(TOKEN_PATTERN, '0123456789abcdef0123456789abcde')).toBe(false)
    expect(matches(TOKEN_PATTERN, '0123456789abcdef0123456789abcdef0')).toBe(false)
    expect(matches(TOKEN_PATTERN, '0123456789ABCDEF0123456789ABCDEF')).toBe(false)
    expect(matches(TOKEN_PATTERN, '0123456789abcdef0123456789abcdeg')).toBe(false)
  })

  it('accepts plain MAJOR.MINOR.PATCH versions without leading zeros', () => {
    for (const version of ['0.0.0', '1.12.0', '9999.9999.9999', '10.0.1']) {
      expect(matches(APP_VERSION_PATTERN, version)).toBe(true)
    }
    for (const version of [
      '01.0.0',
      '1.02.0',
      '1.0.00',
      '10000.0.0',
      '1.0',
      '1.0.0-rc.1',
      'v1.0.0',
    ]) {
      expect(matches(APP_VERSION_PATTERN, version)).toBe(false)
    }
  })

  it('shapes days and months', () => {
    expect(matches(DAY_PATTERN, '2026-12-04')).toBe(true)
    expect(matches(DAY_PATTERN, '2026-12-4')).toBe(false)
    expect(matches(MONTH_PATTERN, '2026-01')).toBe(true)
    expect(matches(MONTH_PATTERN, '2026-12')).toBe(true)
    expect(matches(MONTH_PATTERN, '2026-00')).toBe(false)
    expect(matches(MONTH_PATTERN, '2026-13')).toBe(false)
  })
})
