import {
  APP_VERSION_PATTERN,
  BATCH_ID_PATTERN,
  CONSENT_VERSION,
  CPU_ARCHES,
  type CpuArch,
  DAY_WINDOW_DAYS,
  FLAG_GROUPS,
  type FlagGroup,
  flagAllowedOn,
  MAX_COUNTER_COUNT,
  MAX_COUNTERS,
  MAX_FLAGS,
  OS_FAMILIES,
  type OsFamily,
  PRODUCT_EVENTS,
  type ProductEvent,
  SCHEMA_VERSION,
  SERVICE_GO_LIVE_MONTH,
  STATE_FLAGS,
  type StateFlag,
  TOKEN_PATTERN,
} from '../contract'
import { daysBetween, isUtcDay, isUtcMonth } from '../date'

export interface Counter {
  day: string
  name: ProductEvent
  count: number
}

export interface Batch {
  schemaVersion: typeof SCHEMA_VERSION
  consentVersion: typeof CONSENT_VERSION
  batchId: string
  appVersion: string
  osFamily: OsFamily
  cpuArch: CpuArch
  cohortMonth: string
  installation: {
    day: string
    dayToken: string
    month: string
    monthToken?: string
  }
  flags?: StateFlag[]
  counters?: Counter[]
}

/** Why a parsed body was refused; each is a published quality counter. */
export type Rejection = 'invalid' | 'outside_day_window'

export type ValidationResult = { ok: true; batch: Batch } | { ok: false; reason: Rejection }

const BATCH_ID = new RegExp(BATCH_ID_PATTERN)
const TOKEN = new RegExp(TOKEN_PATTERN)
const APP_VERSION = new RegExp(APP_VERSION_PATTERN)

const TOP_LEVEL_KEYS = {
  required: [
    'schemaVersion',
    'consentVersion',
    'batchId',
    'appVersion',
    'osFamily',
    'cpuArch',
    'cohortMonth',
    'installation',
  ],
  optional: ['flags', 'counters'],
}
const INSTALLATION_KEYS = { required: ['day', 'dayToken', 'month'], optional: ['monthToken'] }
const COUNTER_KEYS = { required: ['day', 'name', 'count'], optional: [] }

class Invalid extends Error {}

function fail(): never {
  throw new Invalid()
}

function check(condition: boolean): asserts condition {
  if (!condition) fail()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The object with exactly the required keys and no key outside `required` and `optional`. */
function exactObject(
  value: unknown,
  keys: { required: string[]; optional: string[] },
): Record<string, unknown> {
  check(isRecord(value))
  for (const key of keys.required) check(Object.hasOwn(value, key))
  for (const key of Object.keys(value)) {
    check(keys.required.includes(key) || keys.optional.includes(key))
  }
  return value
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T {
  check(typeof value === 'string' && (allowed as readonly string[]).includes(value))
  return value as T
}

function matching(value: unknown, pattern: RegExp): string {
  check(typeof value === 'string' && pattern.test(value))
  return value
}

function day(value: unknown): string {
  check(typeof value === 'string' && isUtcDay(value))
  return value
}

function month(value: unknown): string {
  check(typeof value === 'string' && isUtcMonth(value))
  return value
}

function parseInstallation(value: unknown): Batch['installation'] {
  const raw = exactObject(value, INSTALLATION_KEYS)
  const installation: Batch['installation'] = {
    day: day(raw.day),
    dayToken: matching(raw.dayToken, TOKEN),
    month: month(raw.month),
  }
  // The client derives the day and the month from one clock reading.
  check(installation.month === installation.day.slice(0, 7))
  if (Object.hasOwn(raw, 'monthToken')) {
    installation.monthToken = matching(raw.monthToken, TOKEN)
  }
  return installation
}

function parseFlags(value: unknown, osFamily: OsFamily): StateFlag[] {
  check(Array.isArray(value) && value.length >= 1 && value.length <= MAX_FLAGS)
  const flags = value.map((flag) => oneOf(flag, STATE_FLAGS))
  check(new Set(flags).size === flags.length)
  check(flags.every((flag) => flagAllowedOn(flag, osFamily)))
  // A complete set carries exactly one variant of each exclusive group.
  for (const group of Object.values(FLAG_GROUPS) as FlagGroup[]) {
    if (group.kind !== 'exclusive') continue
    check(flags.filter((flag) => group.flags.includes(flag)).length === 1)
  }
  return flags
}

function parseCounters(value: unknown): Counter[] {
  check(Array.isArray(value) && value.length <= MAX_COUNTERS)
  const counters = value.map((item): Counter => {
    const raw = exactObject(item, COUNTER_KEYS)
    const count = raw.count
    check(
      Number.isInteger(count) && (count as number) >= 1 && (count as number) <= MAX_COUNTER_COUNT,
    )
    return { day: day(raw.day), name: oneOf(raw.name, PRODUCT_EVENTS), count: count as number }
  })
  // The client keys counters by (day, name); a repeat would bypass the count maximum.
  const keys = new Set(counters.map((counter) => `${counter.day} ${counter.name}`))
  check(keys.size === counters.length)
  return counters
}

function parseBatch(value: unknown): Batch {
  const raw = exactObject(value, TOP_LEVEL_KEYS)
  check(raw.schemaVersion === SCHEMA_VERSION)
  check(raw.consentVersion === CONSENT_VERSION)
  const osFamily = oneOf(raw.osFamily, OS_FAMILIES)
  const batch: Batch = {
    schemaVersion: SCHEMA_VERSION,
    consentVersion: CONSENT_VERSION,
    batchId: matching(raw.batchId, BATCH_ID),
    appVersion: matching(raw.appVersion, APP_VERSION),
    osFamily,
    cpuArch: oneOf(raw.cpuArch, CPU_ARCHES),
    cohortMonth: month(raw.cohortMonth),
    installation: parseInstallation(raw.installation),
  }
  // YYYY-MM strings compare in calendar order.
  check(batch.cohortMonth >= SERVICE_GO_LIVE_MONTH)
  check(batch.cohortMonth <= batch.installation.month)
  if (Object.hasOwn(raw, 'flags')) batch.flags = parseFlags(raw.flags, osFamily)
  if (Object.hasOwn(raw, 'counters')) batch.counters = parseCounters(raw.counters)
  return batch
}

function withinDayWindow(day: string, today: string): boolean {
  return Math.abs(daysBetween(today, day)) <= DAY_WINDOW_DAYS
}

/**
 * Validates a parsed request body against contract v1. Shape errors are
 * `invalid`; a well-formed batch whose `installation.day` or counter `day` is
 * more than {@link DAY_WINDOW_DAYS} from `today` is `outside_day_window`.
 */
export function validateBatch(value: unknown, today: string): ValidationResult {
  let batch: Batch
  try {
    batch = parseBatch(value)
  } catch (error) {
    if (error instanceof Invalid) return { ok: false, reason: 'invalid' }
    throw error
  }

  const days = [batch.installation.day, ...(batch.counters ?? []).map((counter) => counter.day)]
  if (!days.every((candidate) => withinDayWindow(candidate, today))) {
    return { ok: false, reason: 'outside_day_window' }
  }
  return { ok: true, batch }
}
