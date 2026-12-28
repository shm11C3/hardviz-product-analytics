# HardwareVisualizer Product Analytics

The public service that receives opt-in Product Analytics from
[HardwareVisualizer](https://github.com/shm11C3/HardwareVisualizer) and publishes
aggregate results. It runs on Cloudflare Workers with a D1 database at
`https://analytics.hardviz.com`.

Nothing reaches this service unless a user explicitly turns Product Analytics on
in the app. What the app may send, and why, is the public contract:

- Data contract and privacy notice:
  [`docs/user/product-analytics.md`](https://github.com/shm11C3/HardwareVisualizer/blob/develop/docs/user/product-analytics.md)
- Decision record:
  [ADR 0028](https://github.com/shm11C3/HardwareVisualizer/blob/develop/docs/adr/0028-opt-in-product-analytics.md)
- Design:
  [`docs/design/product-analytics.md`](https://github.com/shm11C3/HardwareVisualizer/blob/develop/docs/design/product-analytics.md)

This repository implements the service side of contract versions 1 to 3 and
owns the service details the design leaves to it. If this README and the contract
disagree, the contract wins and this README is the bug.

## Status

Deployed from `main` to `analytics.hardviz.com` (see [Deployment](#deployment)).
HardwareVisualizer 1.13.0, released on 2026-12-06, is the first version that
sends analytics. It sends nothing unless the user turns Product Analytics on.
It reports `appVersion` as `1.0.0` whatever its real version; 1.13.1, released
on 2026-12-07, sends the real version. The service stores `1.0.0` as `1.13.0`,
and the counts stored as `1.0.0` before that were relabeled; see
[Corrections](#corrections).

## What the service stores

Every stored value is either a short-lived Installation Token row or an
aggregate count with no token in it.

| Data                       | Grain                                                                              | Kept                                                                                      |
| -------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Installation Tokens        | One row per `(period_kind, period, token)`, nothing else                           | Day tokens until 3 days after their day; month tokens until 3 days after their month ends |
| Batch ids                  | One random UUID per accepted batch, with the UTC day it arrived                    | 7 days, to drop retried duplicates                                                        |
| Active Installation counts | Per `(period, cohort_month, os_family, cpu_arch, app_version)`                     | As an aggregate time series                                                               |
| State Flag totals          | Per `(day, name, os_family, schema_version)`                                       | As an aggregate time series                                                               |
| Flag Census                | Per `(day, os_family, schema_version)`                                             | As an aggregate time series                                                               |
| Product Event counters     | Per `(day, name, os_family)`                                                       | As an aggregate time series                                                               |
| Quality counters           | Per UTC day: accepted batches, repeated batch ids, and rejected requests by reason | As an aggregate time series                                                               |
| Suspect-period marks       | A period and the maintainer's reason                                               | As long as the period's rows                                                              |

## What the service never stores

- IP addresses, User-Agent strings, other request headers, or request bodies.
  None of them is logged either, and the Worker's request logging is off.
- Any row that holds one installation's State Flags together. Flags are added
  to their own per-flag daily total at ingest, so "installations with the
  archive off and the tray widget on" cannot be answered. The schema version
  is one more key of that total: it says which contract version the batch
  used, not which installation sent it, and no rate is published per version.
- Any row that pairs a day token with a month token, or a token with an app
  version, OS, architecture, or Consent Cohort.
- A persistent installation, device, or user identifier. Tokens rotate every
  UTC day and month and are deleted a few days after their period.
- Individual events or timestamps. Product Events arrive and are stored as
  counts per UTC day.

Rate limiting happens per connection at the edge and keeps nothing in D1.

## Processing location

The production D1 database runs in Cloudflare's Asia-Pacific region (`apac`).
No D1 jurisdiction is set, so this is where the database runs and stores its
data, not a data-locality guarantee. Read replication is disabled, so the
database has no read replicas in other regions.

This is the location of stored data. Cloudflare's network receives each request
before the Worker writes to D1; the privacy notice describes what Cloudflare
processes in doing so.

## Ingest: `POST /v1/batches`

The body is one batch of contract v1, v2, or v3. The JSON Schemas are
[`schema/batch.v1.schema.json`](schema/batch.v1.schema.json),
[`schema/batch.v2.schema.json`](schema/batch.v2.schema.json), and
[`schema/batch.v3.schema.json`](schema/batch.v3.schema.json), and
[`examples/v1/`](examples/v1), [`examples/v2/`](examples/v2), and
[`examples/v3/`](examples/v3) hold example payloads that HardwareVisualizer's
client tests serialize too. Keeping the schemas, the examples, and the client in
step is a manual review step on both sides; see the pull request checklist.

| Status | Body                                 | When                                                                                    |
| ------ | ------------------------------------ | --------------------------------------------------------------------------------------- |
| `202`  | `{"status":"accepted"}`              | Stored, or a batch id already seen in the last 7 days (acknowledged, not counted again) |
| `400`  | `{"error":"invalid"}`                | Not a strict contract v1, v2, or v3 batch                                               |
| `400`  | `{"error":"outside_day_window"}`     | `installation.day` or a counter `day` is more than 2 days from the Worker's UTC date    |
| `413`  | `{"error":"too_large"}`              | Body over 8 KiB                                                                         |
| `415`  | `{"error":"unsupported_media_type"}` | `Content-Type` is not `application/json`                                                |
| `429`  | `{"error":"rate_limited"}`           | Edge rate limit reached for the connection                                              |

Validation follows the design's service contract: unknown fields are rejected
at every level; every enum is checked against the published lists of the
batch's own schema version; at most 64 counters and 64 flags; each `count` is an integer from 1 to
10000; `cohortMonth` is neither after `installation.month` nor before the
go-live month, 2026-12 (the `GO_LIVE_MONTH` var in
[`wrangler.jsonc`](wrangler.jsonc)); a `flags` array holds exactly one variant
of each exclusive group; and `provider_available.*` and
`provider_not_answered.*` are accepted only with `osFamily` `windows`.
Each response is added to that day's quality counters by outcome.

Three schema versions are published, and each pairs with one consent version:
schema 1 with consent 1, schema 2 with consent 2, schema 3 with consent 3. Any
other pair is `invalid`.
A batch is validated against its own version. Schema 1 batches are accepted
exactly as before, and a schema 1 batch that carries a flag or a Product Event
introduced by schema 2 (`provider_not_answered.*`,
`capability.insight_opened.workload`) is `invalid`. From schema 2, a Windows `flags` array holds, for each
provider (`pawnio_cpu`, `superio`), exactly one flag among
`provider_available.<provider>` and `provider_not_answered.<provider>.*`: none
or two is `invalid`. A schema 1 Windows set may still leave `provider_available`
out. From schema 3, a `flags` array on every OS family holds exactly one of
`database.sqlite`, `database.duckdb`, and `database.unavailable`: the database
the app keeps its history in, or neither when it could not open one. An older
batch that carries one is `invalid`.

The `application/json` requirement is what keeps web pages out. A browser sends
`text/plain`, form, and multipart bodies to another origin without a CORS
preflight, and this route answers no preflight, so any page could otherwise make
its visitors' browsers post batches from their own addresses, past the
per-connection rate limit. It does not stop a client outside a browser, which
can send any header; the endpoint stays unauthenticated by design.

## Retention job

A Cron Trigger runs `src/retention.ts` daily at 00:15 UTC. Using the scheduled
UTC date, it deletes:

- day-token rows on the third day after their day;
- month-token rows on the third day after their month's last day;
- batch ids on the seventh day after the day they arrived.

Active Installation counts are incremented at ingest, when a period's token is
first seen. The job's deletions therefore change no count. A count is final once
its period's tokens are gone, because the 2-day ingest window already rejects
every batch that could add to it. Aggregate tables are never deleted by the
job.

## Publication

The public read endpoints return aggregate rows only. Any dimension breakdown
below `k = 20` installations is suppressed, period totals are published at any
size, and quality counters and suspect marks are published beside the metrics.

| Endpoint                              | Query                                              | Returns                                                                                                                                                                            |
| ------------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/public/active-installations` | `period=day\|month`, `from`, `to` (days or months) | Per period: the total, always published, plus one-dimension breakdowns by OS family, architecture, app version, and Consent Cohort. A breakdown value below k is omitted.          |
| `GET /v1/public/retention`            | `from`, `to` (months)                              | Consent Cohort Retention for each cohort in the range at every later month up to `to`. A cohort whose own-month size is below k is listed as `suppressed`. Ratios are not clamped. |
| `GET /v1/public/feature-usage`        | `from`, `to` (days)                                | Product Event totals per day and name, always published. A per-OS-family split is shown only for OS families with at least k Daily Active Installations that day.                  |
| `GET /v1/public/state-flags`          | `from`, `to` (days)                                | Per day and OS family: the summed Flag Census, each flag's total and rate over its own census, and census coverage. Rows whose summed census is below k are `withheld`.            |

- The total minus the published values of a breakdown would reveal the
  withheld values as one figure. A breakdown is therefore empty when its
  withheld values cover between 1 and k - 1 installations. The same applies to
  the OS-family split of each event total, checked per event, when an OS family
  has that event but fewer than k Daily Active Installations.
- Ranges are inclusive. Defaults are the last 30 days or the last 12 months. A
  request may read at most 366 days or 36 months.
- Every response names its metric, gives its definition and its "is not" line,
  carries `k`, and includes `dataQuality`: the quality counters for the days it
  covers and any suspect marks.
- A period is `final` once the ingest window has closed on it.
- The launch cohort (`2026-12`) and months with a contract version change are
  labeled.
- A rate over several days is the sum of flag totals over the sum of census
  entries: a share of installation-days. The endpoint publishes daily rows only.
- Each flag carries `sinceSchema`, the schema version that introduced it. Its
  rate is the flag total over the Flag Census of that schema version or later,
  with the total summed over the same versions: a batch of an older version
  could not carry the flag and would otherwise count as "off". A flag from
  contract v1 is read over the census summed over every version. An exclusive
  or reason group (`provider_not_answered.<provider>`) is read as one
  breakdown over the census of its latest value, so its shares sum to 1. The
  rate lists its own `census` and `total`; a per-version census or rate is
  never published.
- A flag rate is withheld, with no total, rate, or census, when its census is
  below k (`reason: "below_k"`), or when it would let a reader work out a
  population below k by subtraction (`reason: "derivable"`). The second case
  applies to two rates over censuses of schema `M` or later and schema `N` or
  later, `M` below `N`, when the batches of versions `M` through `N - 1` number
  between 1 and k - 1: the rate over the later census is withheld and the
  earlier one kept. The summed census (version 1) is always kept. While
  between 1 and k - 1 Windows batches of schema 1 arrive on a day beside the
  schema 2 ones, the `provider_not_answered` breakdown is withheld and
  `provider_available` stays.
- `provider_available` is read over the summed census and is never added to
  the `provider_not_answered` rates, whose census is smaller.

## Marking a period suspect

After an anomaly review, the maintainer records a mark with its reason. The
period's rows are neither deleted nor rewritten; the mark is published beside
them.

```bash
npx wrangler d1 execute hardviz-product-analytics --remote --command \
  "INSERT INTO suspect_periods (period_kind, period, reason, marked_on)
   VALUES ('day', '2026-12-10', 'Spike in one app version from one OS family', '2026-12-12')"
```

`period_kind` is `day` or `month`; `period` is `YYYY-MM-DD` or `YYYY-MM`.

## Corrections

Stored rows have been rewritten once, as a reviewed exception to the rule
above. This section is the record of it.

**App version `1.0.0`, 2026-12 (from day 2026-12-06).** HardwareVisualizer
1.13.0 sent `appVersion` `1.0.0`: its `CARGO_PKG_VERSION`, which the release
build does not update. 1.13.1 sends the release version, and no release before
1.13.0 sends analytics, so every `1.0.0` is 1.13.0.
[`migrations/0003`](migrations/0003_relabel_app_version_1_0_0.sql) relabels the
stored `1.0.0` Active Installation rows as `1.13.0`, and ingest maps `1.0.0` to
`1.13.0` (`MISREPORTED_APP_VERSIONS` in [`src/contract.ts`](src/contract.ts)).
No count changed, and the other tables hold no app version. The 2026-12
suspect mark, recorded for this label alone, was removed by the same migration.

The deploy applies the migration before the new code runs, so a batch the old
code accepts in between is stored as `1.0.0`. After the deploy, look for such
rows:

```bash
npx wrangler d1 execute hardviz-product-analytics --remote --command \
  "SELECT * FROM active_installations WHERE app_version = '1.0.0'"
```

If any is left, run the migration file again as one request:

```bash
npx wrangler d1 execute hardviz-product-analytics --remote \
  --file migrations/0003_relabel_app_version_1_0_0.sql
```

Never run its `INSERT` and `DELETE` as separate commands: if the `DELETE` then
failed, running the `INSERT` again would add the same rows twice. If the
command fails, run the query above, and compare the `1.13.0` rows with those
before the run, before trying again.

## Development

```bash
npm ci
npm run typecheck
npm run check
npm test
```

Tests run inside the Workers runtime through
[`@cloudflare/vitest-plugin`](https://www.npmjs.com/package/@cloudflare/vitest-plugin),
so storage behaves like D1 in production.

| Directory            | Scope                                                                                    |
| -------------------- | ---------------------------------------------------------------------------------------- |
| `tests/unit/`        | Pure modules (dates, contract, validation, ranges, suppression rules) called directly.   |
| `tests/integration/` | Ingest, retention, and metric functions against D1; HTTP edge cases through `createApp`. |
| `tests/e2e/`         | The Worker entry point with its wrangler.jsonc bindings and its own (faked) clock.       |
| `tests/*.test.ts`    | Contract behavior over HTTP: validation, ingest, public endpoints, schema, retention.    |

## Local preview

Run the Worker on your machine and fill it with synthetic batches. Both
commands assume `npm ci` has run.

```bash
cp .dev.vars.example .dev.vars
npm run preview:local
```

`preview:local` applies the migrations to the local D1 database and starts
`wrangler dev --test-scheduled`. The first run asks to apply the migrations;
the default answer is yes.

The production go-live month (2026-12) can be later than today, and ingest
rejects every `cohortMonth` before it. `.dev.vars` sets `GO_LIVE_MONTH` to an
earlier month for local runs only. It is gitignored and never deployed, so
production reads the value in `wrangler.jsonc`, and changing that takes a
reviewed commit. `wrangler dev` reads `.dev.vars` when it starts: restart it
after editing the file. A malformed value fails ingest and the endpoints that
report the launch cohort with `500`.

In a second terminal:

```bash
npm run seed:local
```

The script posts today's batches to `http://localhost:8787`: 22 Windows
installations, 3 macOS installations, a retry of a batch id already sent, and
one request for each rejection reason. It prints each request's expected and
actual status side by side, then today's quality counters, Daily Active
Installations, and State Flags from the public endpoints, and exits 1 on any
mismatch. Requests are spaced to stay under the local rate limit. If
`wrangler dev` printed another port, pass it as
`SEED_BASE_URL=http://127.0.0.1:8788 npm run seed:local`.

The macOS group stays below k, so the State Flags row for macOS is withheld,
and the OS-family and architecture breakdowns are empty: the total minus the
Windows value would reveal it. Each run adds new installations to the same day.

Everything stays on your machine: `wrangler dev` runs without `--remote`,
the D1 database lives in `.wrangler/state`, and the script sends requests only
to the local server. Delete `.wrangler/state` to start again from an empty
database.

## Workflows

Workflows reference actions by tag, and
[`.github/workflows/actions.lock`](.github/workflows/actions.lock) records the
commit each tag resolves to. After adding a workflow or changing a `uses:`
line, run [`gh actions-lock`](https://github.com/github/gh-actions-lock) and
commit the updated lockfile. CI fails when the two disagree.

## Deployment

Every push to `main` deploys to production once CI passes on it.
[`.github/workflows/deploy.yml`](.github/workflows/deploy.yml), a workflow
separate from CI, starts when a CI run for a push to `main` succeeds, checks
out the commit that run checked, applies pending D1 migrations with
`wrangler d1 migrations apply --remote`, then runs `wrangler deploy`. It can
also be started by hand on `main`. Only one deploy runs at a time and none is
cancelled, so a deploy never stops between migrating and deploying. A
migration must therefore keep the currently deployed code working, or make it
fail only with `5xx` responses, which the client retries: a sealed batch stays
at the head of its queue on `5xx` and is sent again unchanged with the same
batch id, so nothing is lost silently or counted twice.
[`migrations/0004`](migrations/0004_flags_by_schema_version.sql) is the second
case: it changes the primary keys of the flag tables, so the previous code's
flag upserts fail until the new code runs.

The deploy workflow reads two secrets from the `production` environment:

| Secret                  | Value                                                                                                                                                            |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CLOUDFLARE_ACCOUNT_ID` | The account that owns the Worker and the D1 database                                                                                                             |
| `CLOUDFLARE_API_TOKEN`  | An account API token with **Workers Scripts: Edit** and **D1: Edit** on that account, and **Workers Routes: Edit** on the `hardviz.com` zone (the custom domain) |

No other workflow and no pull request run receives them.

## License

[GPL-3.0-or-later](LICENSE)
