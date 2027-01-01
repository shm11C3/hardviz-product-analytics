/**
 * Contract versions 1 to 3, as published in HardwareVisualizer's
 * `docs/user/product-analytics.md` and `docs/design/product-analytics.md`.
 * Every list here is an allowlist: a value that is not listed is rejected.
 * `schema/batch.v<N>.schema.json` publishes the lists and limits of schema
 * version N, and a test keeps them equal to this file.
 */

/** Every schema version a supported release still sends. */
export const SCHEMA_VERSIONS = [1, 2, 3] as const
export type SchemaVersion = (typeof SCHEMA_VERSIONS)[number]

/**
 * The consent version each schema version pairs with. The two move
 * separately in the design, but only these pairs are published: a batch with
 * any other pair is invalid. Schema 2 pairs with consent 2, which brought the
 * Data Category wording, and schema 3 with consent 3, which added the
 * "Database in use" category.
 */
export const CONSENT_VERSION_OF_SCHEMA = { 1: 1, 2: 2, 3: 3 } as const satisfies Record<
  SchemaVersion,
  number
>
export type ConsentVersion = (typeof CONSENT_VERSION_OF_SCHEMA)[SchemaVersion]

export const OS_FAMILIES = ['windows', 'macos', 'linux'] as const
export type OsFamily = (typeof OS_FAMILIES)[number]

export const CPU_ARCHES = ['x86_64', 'aarch64'] as const
export type CpuArch = (typeof CPU_ARCHES)[number]

export const PRODUCT_EVENTS = [
  'screen_view.dashboard',
  'screen_view.performance',
  'screen_view.system_specifications',
  'screen_view.usage',
  'screen_view.cpu_detail',
  'screen_view.insights',
  'screen_view.settings',
  'capability.hardware_report_exported',
  'capability.tray_widget_opened',
  'capability.external_component_setup_started',
  'capability.insight_opened.hardware',
  'capability.insight_opened.cooling',
  'capability.insight_opened.gpu',
  'capability.insight_opened.process',
  'capability.insight_opened.snapshot',
  'capability.insight_opened.storage',
  'capability.insight_opened.workload',
] as const
export type ProductEvent = (typeof PRODUCT_EVENTS)[number]

/** Product Events added after schema version 1, with the version that added each. */
const PRODUCT_EVENT_SINCE: Partial<Record<ProductEvent, SchemaVersion>> = {
  'capability.insight_opened.workload': 2,
}

/** The Product Events a batch of `schemaVersion` may count: those introduced by it or earlier. */
export function productEventsOf(schemaVersion: SchemaVersion): ProductEvent[] {
  return PRODUCT_EVENTS.filter((name) => (PRODUCT_EVENT_SINCE[name] ?? 1) <= schemaVersion)
}

/**
 * How a group's flags relate inside one complete flag set:
 * - `independent`: any subset may be present;
 * - `exclusive`: exactly one variant is present, from the group's `since` on;
 * - `multiValued`: any subset may be present, one per detected vendor;
 * - `reason`: the not-answered reasons of one provider. Alone, any subset may
 *   be present; the provider outcome rule (see {@link providerOutcomeFlags})
 *   makes exactly one flag of the provider's outcome present, and a rate
 *   breakdown reads the group like an exclusive one.
 */
export type FlagGroupKind = 'independent' | 'exclusive' | 'multiValued' | 'reason'

export interface FlagGroup {
  readonly kind: FlagGroupKind
  readonly flags: readonly string[]
  /** The schema version that introduced the group's flags. */
  readonly since: SchemaVersion
  /** Flags added to the group after `since`, with the version that added each. */
  readonly sinceByFlag?: Readonly<Record<string, SchemaVersion>>
  /** The provider every flag of a `reason` group reports on. */
  readonly provider?: string
  /** The provider each flag reports on, for a group that mixes providers. */
  readonly providerByFlag?: Readonly<Record<string, string>>
  /** OS families on which the group is sampled; every family when absent. */
  readonly osFamilies?: readonly OsFamily[]
}

export const FLAG_GROUPS = {
  feature_on: {
    kind: 'independent',
    since: 1,
    flags: [
      'feature_on.hardware_archive',
      'feature_on.storage_health',
      'feature_on.tray_widget',
      'feature_on.close_to_tray',
      'feature_on.elevated_startup_mode',
      'feature_on.ambient_sensor',
      'feature_on.burn_in_shift',
      'feature_on.background_image',
    ],
  },
  navigation: {
    kind: 'exclusive',
    since: 1,
    flags: ['navigation.grouped', 'navigation.classic'],
  },
  'view.performance': {
    kind: 'exclusive',
    since: 1,
    flags: ['view.performance.panels', 'view.performance.compact', 'view.performance.monitor'],
  },
  'hardware.cpu_vendor': {
    kind: 'exclusive',
    since: 1,
    flags: [
      'hardware.cpu_vendor.intel',
      'hardware.cpu_vendor.amd',
      'hardware.cpu_vendor.apple',
      'hardware.cpu_vendor.other',
    ],
  },
  'hardware.gpu_vendor': {
    kind: 'multiValued',
    since: 1,
    flags: [
      'hardware.gpu_vendor.nvidia',
      'hardware.gpu_vendor.amd',
      'hardware.gpu_vendor.intel',
      'hardware.gpu_vendor.apple',
      'hardware.gpu_vendor.other',
    ],
  },
  provider_available: {
    kind: 'independent',
    since: 1,
    flags: ['provider_available.pawnio_cpu', 'provider_available.superio'],
    providerByFlag: {
      'provider_available.pawnio_cpu': 'pawnio_cpu',
      'provider_available.superio': 'superio',
    },
    osFamilies: ['windows'],
  },
  'provider_not_answered.pawnio_cpu': {
    kind: 'reason',
    since: 2,
    provider: 'pawnio_cpu',
    flags: [
      'provider_not_answered.pawnio_cpu.service_unavailable',
      'provider_not_answered.pawnio_cpu.pawnio_unavailable',
      'provider_not_answered.pawnio_cpu.unsupported_cpu',
      'provider_not_answered.pawnio_cpu.access_failed',
    ],
    osFamilies: ['windows'],
  },
  'provider_not_answered.superio': {
    kind: 'reason',
    since: 2,
    provider: 'superio',
    flags: [
      'provider_not_answered.superio.service_unavailable',
      'provider_not_answered.superio.pawnio_unavailable',
      'provider_not_answered.superio.no_chip',
      'provider_not_answered.superio.unrecognized_nuvoton_lineage',
      'provider_not_answered.superio.unrecognized_ite',
      'provider_not_answered.superio.refused',
      'provider_not_answered.superio.access_failed',
    ],
    osFamilies: ['windows'],
  },
  database: {
    kind: 'exclusive',
    since: 3,
    flags: ['database.sqlite', 'database.duckdb', 'database.unavailable'],
  },
} as const satisfies Record<string, FlagGroup>

export type FlagGroupName = keyof typeof FLAG_GROUPS
export type StateFlag = (typeof FLAG_GROUPS)[FlagGroupName]['flags'][number]

export const STATE_FLAGS: readonly StateFlag[] = Object.values(FLAG_GROUPS).flatMap(
  (group) => group.flags,
)

const GROUPS: readonly FlagGroup[] = Object.values(FLAG_GROUPS)

function groupOf(flag: string): FlagGroup | undefined {
  return GROUPS.find((candidate) => candidate.flags.includes(flag))
}

/** Whether a flag can appear in a batch from `osFamily`. */
export function flagAllowedOn(flag: StateFlag, osFamily: OsFamily): boolean {
  const group = groupOf(flag)
  return group?.osFamilies === undefined || group.osFamilies.includes(osFamily)
}

/** The schema version that introduced `flag`; 1 for a flag outside every group. */
export function flagSince(flag: string): SchemaVersion {
  const group = groupOf(flag)
  return group?.sinceByFlag?.[flag] ?? group?.since ?? 1
}

/** The provider `flag` reports on, or undefined for a flag that reports on none. */
export function providerOf(flag: string): string | undefined {
  const group = groupOf(flag)
  return group?.provider ?? group?.providerByFlag?.[flag]
}

/**
 * For each provider whose outcome a complete flag set from `osFamily` must
 * state under `schemaVersion`, the flags of which exactly one must be present:
 * `provider_available.<p>` and `provider_not_answered.<p>.*`. A provider is
 * required from the schema version that introduced its first reason flag, so
 * a schema 1 set may leave `provider_available` out, as before.
 */
export function providerOutcomeFlags(
  osFamily: OsFamily,
  schemaVersion: SchemaVersion,
): (readonly string[])[] {
  const providers = new Set<string>()
  for (const group of GROUPS) {
    if (group.kind === 'reason' && group.provider !== undefined) providers.add(group.provider)
  }
  const outcomes: (readonly string[])[] = []
  for (const provider of providers) {
    const flags = STATE_FLAGS.filter(
      (flag) => providerOf(flag) === provider && flagAllowedOn(flag, osFamily),
    )
    const reasonSince = Math.min(
      ...flags.filter((flag) => groupOf(flag)?.kind === 'reason').map(flagSince),
    )
    if (flags.length > 0 && schemaVersion >= reasonSince) outcomes.push(flags)
  }
  return outcomes
}

/** A random UUID v4 in lowercase. */
export const BATCH_ID_PATTERN =
  '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
/** A day or month token: the first 32 lowercase hex digits of an HMAC-SHA256. */
export const TOKEN_PATTERN = '^[0-9a-f]{32}$'
/** The release version the app reports: plain MAJOR.MINOR.PATCH, as the project publishes no pre-releases. */
export const APP_VERSION_PATTERN =
  '^(0|[1-9][0-9]{0,3})\\.(0|[1-9][0-9]{0,3})\\.(0|[1-9][0-9]{0,3})$'
/**
 * App versions a release sent in place of its own, mapped to that release.
 * HardwareVisualizer 1.13.0 sent `CARGO_PKG_VERSION`, which its release build
 * leaves at `1.0.0`; 1.13.1 sends the release version. No release before
 * 1.13.0 sends analytics, so every `1.0.0` comes from 1.13.0. Rows stored
 * before this mapping were relabeled by migrations/0003.
 */
export const MISREPORTED_APP_VERSIONS: Readonly<Record<string, string>> = { '1.0.0': '1.13.0' }
/** Shape of a UTC day; the value must also be a real calendar date. */
export const DAY_PATTERN = '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
/** Shape of a UTC month; the month must also be 01 to 12. */
export const MONTH_PATTERN = '^[0-9]{4}-(0[1-9]|1[0-2])$'

/** Request body limit in bytes. */
export const MAX_BODY_BYTES = 8 * 1024
export const MAX_COUNTERS = 64
export const MAX_FLAGS = 64
/** Published per-batch maximum of one counter's `count`. */
export const MAX_COUNTER_COUNT = 10_000
/** A `day` is accepted within this many days of the Worker's UTC date. */
export const DAY_WINDOW_DAYS = 2
/**
 * UTC months in which a new contract version shipped. Installations pause
 * until they renew consent, so those months are labeled in the retention
 * table. Add a month when the release that sends a new version ships:
 * HardwareVisualizer v1.14.0 (2026-12) went from version 1 to version 3.
 */
export const CONTRACT_VERSION_CHANGE_MONTHS: readonly string[] = ['2026-12']
