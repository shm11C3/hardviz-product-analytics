// Seeds the local preview that `npm run preview:local` starts, then shows what
// the public endpoints publish for today. Every request goes to the local dev
// server only; nothing leaves the machine.
//
// It posts contract v1 batches for the current UTC day: enough Windows
// installations to pass k, a small macOS group that stays below it, a retry of
// a batch id already sent, and one request for each rejection reason. Each
// request's expected and actual outcome is printed side by side, and the
// script exits 1 on any mismatch.

import { randomBytes, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { unstable_readConfig } from 'wrangler'

const BASE_URL = process.env.SEED_BASE_URL ?? 'http://localhost:8787'
/** Suppression threshold of the public endpoints (src/public/common.ts). */
const K = 20
const WINDOWS_INSTALLATIONS = K + 2
const MACOS_INSTALLATIONS = 3
/** Request body limit (src/contract.ts); the oversized request doubles it. */
const MAX_BODY_BYTES = 8 * 1024
/** The ingest day window (src/contract.ts); the late counter is one day past it. */
const DAY_WINDOW_DAYS = 2

const root = new URL('../', import.meta.url)
const { ratelimits } = unstable_readConfig({
  config: fileURLToPath(new URL('wrangler.jsonc', root)),
})
const rateLimit = ratelimits?.find((binding) => binding.name === 'RATE_LIMITER')?.simple ?? {
  limit: 30,
  period: 60,
}
// Evenly spaced requests stay under the edge limit in every window of its period.
const REQUEST_SPACING_MS = Math.ceil((rateLimit.period * 1000) / rateLimit.limit) + 100

const template = JSON.parse(
  await readFile(new URL('examples/v1/first-batch-of-month.json', root), 'utf8'),
)

const today = new Date().toISOString().slice(0, 10)
const month = today.slice(0, 7)

/** `day` moved by `days` UTC days. */
function addDays(day, days) {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

/** A fresh Installation Token: 32 lowercase hex digits. */
function token() {
  return randomBytes(16).toString('hex')
}

/** A first-of-month Windows batch for today, built from the published example. */
function windowsBatch(index) {
  return {
    ...template,
    batchId: randomUUID(),
    cohortMonth: month,
    installation: { day: today, dayToken: token(), month, monthToken: token() },
    // Vary one exclusive group so the State Flag rates are not all 0 or 1.
    flags: template.flags.map((flag) =>
      flag === 'navigation.grouped' && index % 4 === 0 ? 'navigation.classic' : flag,
    ),
    counters: template.counters.map((counter) => ({ ...counter, day: today })),
  }
}

/** A first-of-month macOS batch for today: no Windows-only flags. */
function macosBatch() {
  return {
    ...windowsBatch(1),
    osFamily: 'macos',
    cpuArch: 'aarch64',
    flags: [
      'feature_on.tray_widget',
      'navigation.grouped',
      'view.performance.compact',
      'hardware.cpu_vendor.apple',
      'hardware.gpu_vendor.apple',
    ],
  }
}

const accepted = { status: 202, reason: 'accepted' }
const invalid = { status: 400, reason: 'invalid' }

/** Every request in order, with the outcome the contract requires. */
function plan() {
  const valid = [
    ...Array.from({ length: WINDOWS_INSTALLATIONS }, (_, index) => ({
      label: `windows installation ${index + 1}`,
      body: JSON.stringify(windowsBatch(index)),
      expected: accepted,
    })),
    ...Array.from({ length: MACOS_INSTALLATIONS }, (_, index) => ({
      label: `macos installation ${index + 1}`,
      body: JSON.stringify(macosBatch()),
      expected: accepted,
    })),
  ]
  const missingGroup = windowsBatch(1)
  missingGroup.flags = missingGroup.flags.filter((flag) => !flag.startsWith('navigation.'))
  const providerOnMacos = macosBatch()
  providerOnMacos.flags = [...providerOnMacos.flags, 'provider_available.pawnio_cpu']
  const lateCounter = windowsBatch(1)
  lateCounter.counters = [
    { day: addDays(today, -(DAY_WINDOW_DAYS + 1)), name: 'screen_view.dashboard', count: 1 },
  ]
  const oversized = { ...windowsBatch(1), padding: 'x'.repeat(MAX_BODY_BYTES * 2) }

  return [
    ...valid,
    // Acknowledged like the first send, but counted as a repeated batch id.
    { label: 'retry of windows installation 1', body: valid[0].body, expected: accepted },
    { label: 'invalid shape', body: JSON.stringify({ schemaVersion: 1 }), expected: invalid },
    {
      label: 'missing exclusive group (navigation)',
      body: JSON.stringify(missingGroup),
      expected: invalid,
    },
    {
      label: 'provider flag on macos',
      body: JSON.stringify(providerOnMacos),
      expected: invalid,
    },
    {
      label: 'counter outside the day window',
      body: JSON.stringify(lateCounter),
      expected: { status: 400, reason: 'outside_day_window' },
    },
    {
      label: 'oversized body',
      body: JSON.stringify(oversized),
      expected: { status: 413, reason: 'too_large' },
    },
    {
      label: 'text/plain body (browser, no preflight)',
      body: valid[0].body,
      contentType: 'text/plain',
      expected: { status: 415, reason: 'unsupported_media_type' },
    },
  ]
}

/** The status and the `status` or `error` field of a response. */
async function outcomeOf(response) {
  const body = await response.json().catch(() => ({}))
  return { status: response.status, reason: body.status ?? body.error ?? '?' }
}

/** The server answered, but not with 2xx. */
class ServerError extends Error {}

/** GETs `path` from the local server as JSON; throws ServerError on a non-2xx status. */
async function getJson(path) {
  const response = await fetch(`${BASE_URL}${path}`)
  if (!response.ok) throw new ServerError(`GET ${path} answered ${response.status}`)
  return await response.json()
}

/** Today's quality counters and Daily Active Installations total. */
async function snapshot() {
  const body = await getJson(`/v1/public/active-installations?period=day&from=${today}&to=${today}`)
  const counters = body.dataQuality.counters.find((entry) => entry.day === today) ?? {}
  return { body, counters, total: body.periods[0]?.total ?? 0 }
}

const QUALITY_FIELDS = [
  'accepted',
  'repeatedBatchId',
  'invalid',
  'outsideDayWindow',
  'tooLarge',
  'rateLimited',
  'unsupportedMediaType',
]

/** `value` as a string padded to `width` columns, for the aligned tables. */
function pad(value, width) {
  return String(value).padEnd(width)
}

/**
 * Checks the server and its go-live month, posts every planned request, and
 * prints the outcomes and public rows. Returns the process exit code.
 */
async function main() {
  let before
  try {
    before = await snapshot()
  } catch (error) {
    if (error instanceof ServerError) {
      console.error(error.message)
      console.error('A 500 here means GO_LIVE_MONTH in .dev.vars is not a YYYY-MM month.')
    } else {
      console.error(`Cannot reach ${BASE_URL}: ${error.message}`)
      console.error('Start the local preview first: npm run preview:local')
    }
    return 1
  }
  if (before.body.launchCohort > month) {
    console.error(
      `GO_LIVE_MONTH is ${before.body.launchCohort}, after the current UTC month ${month}, so every batch would be invalid.`,
    )
    console.error('Copy .dev.vars.example to .dev.vars and restart npm run preview:local.')
    return 1
  }

  const requests = plan()
  console.log(`Posting ${requests.length} requests to ${BASE_URL}/v1/batches for ${today}`)
  console.log(
    `(one every ${REQUEST_SPACING_MS} ms to stay under ${rateLimit.limit} per ${rateLimit.period} s)\n`,
  )
  console.log(`${pad('#', 4)}${pad('request', 40)}${pad('expected', 26)}actual`)

  let mismatches = 0
  let rateLimited = 0
  for (const [index, request] of requests.entries()) {
    if (index > 0) await sleep(REQUEST_SPACING_MS)
    /** Posts this request's body as is. */
    const send = () =>
      fetch(`${BASE_URL}/v1/batches`, {
        method: 'POST',
        headers: { 'Content-Type': request.contentType ?? 'application/json' },
        body: request.body,
      })
    let actual = await outcomeOf(await send())
    if (actual.status === 429) {
      // A run started right after another one; wait out the period once.
      rateLimited++
      console.log(`     rate limited; waiting ${rateLimit.period} s and retrying`)
      await sleep(rateLimit.period * 1000)
      actual = await outcomeOf(await send())
    }
    const { expected } = request
    const ok = actual.status === expected.status && actual.reason === expected.reason
    if (!ok) mismatches++
    console.log(
      `${pad(index + 1, 4)}${pad(request.label, 40)}${pad(`${expected.status} ${expected.reason}`, 26)}${actual.status} ${actual.reason}${ok ? '' : '   <-- MISMATCH'}`,
    )
  }

  const after = await snapshot()
  const expectedDelta = {
    accepted: WINDOWS_INSTALLATIONS + MACOS_INSTALLATIONS,
    repeatedBatchId: 1,
    invalid: 3,
    outsideDayWindow: 1,
    tooLarge: 1,
    rateLimited,
    unsupportedMediaType: 1,
  }

  console.log(`\nQuality counters for ${today} (GET /v1/public/*, dataQuality)`)
  console.log(
    `${pad('counter', 20)}${pad('before', 8)}${pad('after', 8)}${pad('expected +', 12)}actual +`,
  )
  for (const field of QUALITY_FIELDS) {
    const delta = (after.counters[field] ?? 0) - (before.counters[field] ?? 0)
    const ok = delta === expectedDelta[field]
    if (!ok) mismatches++
    console.log(
      `${pad(field, 20)}${pad(before.counters[field] ?? 0, 8)}${pad(after.counters[field] ?? 0, 8)}${pad(expectedDelta[field], 12)}${delta}${ok ? '' : '   <-- MISMATCH'}`,
    )
  }

  const period = after.body.periods[0]
  const totalDelta = after.total - before.total
  const totalOk = totalDelta === expectedDelta.accepted
  if (!totalOk) mismatches++
  console.log(`\nDaily Active Installations for ${today} (GET /v1/public/active-installations)`)
  console.log(
    `total ${period.total} (+${totalDelta}, expected +${expectedDelta.accepted})${totalOk ? '' : '   <-- MISMATCH'}`,
  )
  for (const [dimension, values] of Object.entries(period.breakdowns)) {
    const shown = values.map(({ value, installations }) => `${value} ${installations}`).join(', ')
    console.log(
      `  ${pad(dimension, 14)}${shown || `withheld (a value below k = ${K} would be revealed)`}`,
    )
  }

  const flags = await getJson(`/v1/public/state-flags?from=${today}&to=${today}`)
  console.log(`\nState Flags for ${today} (GET /v1/public/state-flags)`)
  for (const row of flags.days) {
    if (row.withheld) {
      console.log(`  ${pad(row.osFamily, 10)}withheld (census below k = ${K})`)
      continue
    }
    const coverage = row.coverage === null ? 'withheld' : row.coverage.toFixed(2)
    console.log(`  ${pad(row.osFamily, 10)}census ${row.census}, coverage ${coverage}`)
    for (const flag of row.flags.filter((entry) => entry.total > 0)) {
      console.log(`    ${pad(flag.name, 36)}${pad(flag.total, 6)}${flag.rate.toFixed(2)}`)
    }
  }

  console.log(mismatches === 0 ? '\nAll outcomes match.' : `\n${mismatches} mismatch(es).`)
  return mismatches === 0 ? 0 : 1
}

process.exitCode = await main()
