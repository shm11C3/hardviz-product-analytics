/**
 * Contract v1, as published in HardwareVisualizer's
 * `docs/user/product-analytics.md` and `docs/design/product-analytics.md`.
 * Every list here is an allowlist: a value that is not listed is rejected.
 * `schema/batch.v1.schema.json` publishes the same lists and limits, and a
 * test keeps the two equal.
 */

export const SCHEMA_VERSION = 1
export const CONSENT_VERSION = 1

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
] as const
export type ProductEvent = (typeof PRODUCT_EVENTS)[number]

/**
 * How a group's flags relate inside one complete flag set:
 * - `independent`: any subset may be present;
 * - `exclusive`: exactly one variant is present;
 * - `multiValued`: any subset may be present, one per detected vendor.
 */
export type FlagGroupKind = 'independent' | 'exclusive' | 'multiValued'

export interface FlagGroup {
  readonly kind: FlagGroupKind
  readonly flags: readonly string[]
  /** OS families on which the group is sampled; every family when absent. */
  readonly osFamilies?: readonly OsFamily[]
}

export const FLAG_GROUPS = {
  feature_on: {
    kind: 'independent',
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
    flags: ['navigation.grouped', 'navigation.classic'],
  },
  'view.performance': {
    kind: 'exclusive',
    flags: ['view.performance.panels', 'view.performance.compact', 'view.performance.monitor'],
  },
  'hardware.cpu_vendor': {
    kind: 'exclusive',
    flags: [
      'hardware.cpu_vendor.intel',
      'hardware.cpu_vendor.amd',
      'hardware.cpu_vendor.apple',
      'hardware.cpu_vendor.other',
    ],
  },
  'hardware.gpu_vendor': {
    kind: 'multiValued',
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
    flags: ['provider_available.pawnio_cpu', 'provider_available.superio'],
    osFamilies: ['windows'],
  },
} as const satisfies Record<string, FlagGroup>

export type FlagGroupName = keyof typeof FLAG_GROUPS
export type StateFlag = (typeof FLAG_GROUPS)[FlagGroupName]['flags'][number]

export const STATE_FLAGS: readonly StateFlag[] = Object.values(FLAG_GROUPS).flatMap(
  (group) => group.flags,
)

/** Whether a flag can appear in a batch from `osFamily`. */
export function flagAllowedOn(flag: StateFlag, osFamily: OsFamily): boolean {
  const group = Object.values(FLAG_GROUPS).find((candidate) =>
    (candidate.flags as readonly string[]).includes(flag),
  ) as FlagGroup | undefined
  return group?.osFamilies === undefined || group.osFamilies.includes(osFamily)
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
 * table. Contract v1 is the only version so far.
 */
export const CONTRACT_VERSION_CHANGE_MONTHS: readonly string[] = []
