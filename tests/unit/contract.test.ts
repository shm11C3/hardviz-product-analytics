import { describe, expect, it } from 'vitest'
import {
  APP_VERSION_PATTERN,
  BATCH_ID_PATTERN,
  DAY_PATTERN,
  FLAG_GROUPS,
  flagAllowedOn,
  MONTH_PATTERN,
  OS_FAMILIES,
  STATE_FLAGS,
  type StateFlag,
  TOKEN_PATTERN,
} from '../../src/contract'

describe('STATE_FLAGS', () => {
  it('lists every flag of every group once, in group order', () => {
    expect(STATE_FLAGS).toEqual(Object.values(FLAG_GROUPS).flatMap((group) => group.flags))
    expect(new Set(STATE_FLAGS).size).toBe(STATE_FLAGS.length)
    expect(STATE_FLAGS[0]).toBe('feature_on.hardware_archive')
    expect(STATE_FLAGS.at(-1)).toBe('provider_available.superio')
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
    for (const flag of FLAG_GROUPS.provider_available.flags) {
      expect(flagAllowedOn(flag, 'windows')).toBe(true)
      expect(flagAllowedOn(flag, 'macos')).toBe(false)
      expect(flagAllowedOn(flag, 'linux')).toBe(false)
    }
  })

  it('treats a flag outside every group as unrestricted', () => {
    expect(flagAllowedOn('unknown.flag' as StateFlag, 'linux')).toBe(true)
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
