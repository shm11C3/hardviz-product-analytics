import {
  APP_VERSION_PATTERN,
  BATCH_ID_PATTERN,
  CONSENT_VERSION_OF_SCHEMA,
  type ConsentVersion,
  CPU_ARCHES,
  type CpuArch,
  DAY_WINDOW_DAYS,
  FLAG_GROUPS,
  type FlagGroup,
  flagAllowedOn,
  flagSince,
  MAX_COUNTER_COUNT,
  MAX_COUNTERS,
  MAX_FLAGS,
  MISREPORTED_APP_VERSIONS,
  OS_FAMILIES,
  type OsFamily,
  type ProductEvent,
  productEventsOf,
  providerOutcomeFlags,
  SCHEMA_VERSIONS,
  type SchemaVersion,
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
  schemaVersion: SchemaVersion
  consentVersion: ConsentVersion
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

/** Aborts parsing; validateBatch reports it as `invalid`. */
function fail(): never {
  throw new Invalid()
}

/** Aborts parsing unless `condition` holds. */
function check(condition: boolean): asserts condition {
  if (!condition) fail()
}

/** Whether `value` is a plain JSON object (not null, not an array). */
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

/** `value` when it is one of `allowed`; aborts otherwise. */
function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T {
  check(typeof value === 'string' && (allowed as readonly string[]).includes(value))
  return value as T
}

/** `value` when it is a string matching `pattern`; aborts otherwise. */
function matching(value: unknown, pattern: RegExp): string {
  check(typeof value === 'string' && pattern.test(value))
  return value
}

/** A valid app version, with a misreported one replaced by the release that sent it. */
function appVersion(value: unknown): string {
  const version = matching(value, APP_VERSION)
  return Object.hasOwn(MISREPORTED_APP_VERSIONS, version)
    ? (MISREPORTED_APP_VERSIONS[version] as string)
    : version
}

/** `value` when it is a real UTC calendar date `YYYY-MM-DD`; aborts otherwise. */
function day(value: unknown): string {
  check(typeof value === 'string' && isUtcDay(value))
  return value
}

/** `value` when it is a UTC month `YYYY-MM`; aborts otherwise. */
function month(value: unknown): string {
  check(typeof value === 'string' && isUtcMonth(value))
  return value
}

/** The `installation` object, with its month matching its day. */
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

/**
 * A complete flag set: known, unique, introduced by `schemaVersion` or
 * earlier, allowed on `osFamily`, holding exactly one variant of each
 * exclusive group and, where the schema version requires it, exactly one
 * outcome flag per provider.
 */
function parseFlags(value: unknown, osFamily: OsFamily, schemaVersion: SchemaVersion): StateFlag[] {
  check(Array.isArray(value) && value.length >= 1 && value.length <= MAX_FLAGS)
  const flags = value.map((flag) => oneOf(flag, STATE_FLAGS))
  check(new Set(flags).size === flags.length)
  check(flags.every((flag) => flagAllowedOn(flag, osFamily)))
  // A batch cannot carry a flag its own schema version has not introduced.
  check(flags.every((flag) => flagSince(flag) <= schemaVersion))
  // A complete set carries exactly one variant of each exclusive group its version has.
  for (const group of Object.values(FLAG_GROUPS) as FlagGroup[]) {
    if (group.kind !== 'exclusive' || group.since > schemaVersion) continue
    check(flags.filter((flag) => group.flags.includes(flag)).length === 1)
  }
  // And exactly one outcome per provider, from the schema that names reasons.
  for (const outcome of providerOutcomeFlags(osFamily, schemaVersion)) {
    check(flags.filter((flag) => outcome.includes(flag)).length === 1)
  }
  return flags
}

/**
 * Counters within the published limits, each `(day, name)` at most once and
 * each name introduced by `schemaVersion` or earlier.
 */
function parseCounters(value: unknown, schemaVersion: SchemaVersion): Counter[] {
  check(Array.isArray(value) && value.length <= MAX_COUNTERS)
  const allowed = productEventsOf(schemaVersion)
  const counters = value.map((item): Counter => {
    const raw = exactObject(item, COUNTER_KEYS)
    const count = raw.count
    check(
      Number.isInteger(count) && (count as number) >= 1 && (count as number) <= MAX_COUNTER_COUNT,
    )
    return { day: day(raw.day), name: oneOf(raw.name, allowed), count: count as number }
  })
  // The client keys counters by (day, name); a repeat would bypass the count maximum.
  const keys = new Set(counters.map((counter) => `${counter.day} ${counter.name}`))
  check(keys.size === counters.length)
  return counters
}

/** The whole batch, strictly shaped, with `cohortMonth` between `goLiveMonth` and `installation.month`. */
function parseBatch(value: unknown, goLiveMonth: string): Batch {
  const raw = exactObject(value, TOP_LEVEL_KEYS)
  const schemaVersion = SCHEMA_VERSIONS.find((version) => version === raw.schemaVersion)
  check(schemaVersion !== undefined)
  // Only the published schema and consent pairs are valid.
  check(raw.consentVersion === CONSENT_VERSION_OF_SCHEMA[schemaVersion])
  const osFamily = oneOf(raw.osFamily, OS_FAMILIES)
  const batch: Batch = {
    schemaVersion,
    consentVersion: CONSENT_VERSION_OF_SCHEMA[schemaVersion],
    batchId: matching(raw.batchId, BATCH_ID),
    appVersion: appVersion(raw.appVersion),
    osFamily,
    cpuArch: oneOf(raw.cpuArch, CPU_ARCHES),
    cohortMonth: month(raw.cohortMonth),
    installation: parseInstallation(raw.installation),
  }
  // YYYY-MM strings compare in calendar order.
  check(batch.cohortMonth >= goLiveMonth)
  check(batch.cohortMonth <= batch.installation.month)
  if (Object.hasOwn(raw, 'flags')) batch.flags = parseFlags(raw.flags, osFamily, schemaVersion)
  if (Object.hasOwn(raw, 'counters')) batch.counters = parseCounters(raw.counters, schemaVersion)
  return batch
}

/** Whether `day` is at most DAY_WINDOW_DAYS from the Worker's `today`. */
function withinDayWindow(day: string, today: string): boolean {
  return Math.abs(daysBetween(today, day)) <= DAY_WINDOW_DAYS
}

/**
 * Validates a parsed request body against the contract version it names. Shape errors are
 * `invalid`; a well-formed batch whose `installation.day` or counter `day` is
 * more than {@link DAY_WINDOW_DAYS} from `today` is `outside_day_window`.
 * A `cohortMonth` before `goLiveMonth` (see src/config.ts) is `invalid`.
 */
export function validateBatch(
  value: unknown,
  today: string,
  goLiveMonth: string,
): ValidationResult {
  let batch: Batch
  try {
    batch = parseBatch(value, goLiveMonth)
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
