-- Contract v1 storage. Nothing here records an IP address, a User-Agent, any
-- other request header, or a request body; no table holds one installation's
-- State Flags together; and no table pairs a day token with a month token.
-- tests/schema.test.ts pins the full column list, so a new column is a
-- reviewed change.

-- Installation Tokens: one row per token per period and nothing else, so a
-- token row carries no cohort, version, OS, architecture, or flag. A batch's
-- day and month tokens land in separate rows that share no column, and WITHOUT
-- ROWID orders rows by key alone, so no insertion-order rowid links the two.
-- Rows are deleted 3 days after their period ends.
CREATE TABLE installation_tokens (
  period_kind TEXT NOT NULL CHECK (period_kind IN ('day', 'month')),
  period TEXT NOT NULL CHECK (
    (period_kind = 'day' AND length(period) = 10)
    OR (period_kind = 'month' AND length(period) = 7)
  ),
  token TEXT NOT NULL CHECK (length(token) = 32),
  PRIMARY KEY (period_kind, period, token)
) WITHOUT ROWID;

-- Active Installations per period and dimension, incremented once when a
-- period's token is first accepted. The dimensions are those of that first
-- batch, so every breakdown sums to the period total. A period's counts are
-- final once its tokens are deleted, because the day window then rejects any
-- batch that could add to them.
CREATE TABLE active_installations (
  period_kind TEXT NOT NULL CHECK (period_kind IN ('day', 'month')),
  period TEXT NOT NULL CHECK (
    (period_kind = 'day' AND length(period) = 10)
    OR (period_kind = 'month' AND length(period) = 7)
  ),
  cohort_month TEXT NOT NULL CHECK (length(cohort_month) = 7),
  os_family TEXT NOT NULL CHECK (os_family IN ('windows', 'macos', 'linux')),
  cpu_arch TEXT NOT NULL CHECK (cpu_arch IN ('x86_64', 'aarch64')),
  app_version TEXT NOT NULL CHECK (length(app_version) > 0),
  installations INTEGER NOT NULL CHECK (installations > 0),
  PRIMARY KEY (period_kind, period, cohort_month, os_family, cpu_arch, app_version)
) WITHOUT ROWID;

-- Flag Census: accepted batches that carried a State Flag set, per UTC day and
-- OS family. The only denominator for State Flag rates.
CREATE TABLE flag_census (
  day TEXT NOT NULL CHECK (length(day) = 10),
  os_family TEXT NOT NULL CHECK (os_family IN ('windows', 'macos', 'linux')),
  batches INTEGER NOT NULL CHECK (batches > 0),
  PRIMARY KEY (day, os_family)
) WITHOUT ROWID;

-- State Flag totals, one row per flag. A batch's flags are added here one at a
-- time at ingest; no row says which flags arrived together.
CREATE TABLE flag_totals (
  day TEXT NOT NULL CHECK (length(day) = 10),
  name TEXT NOT NULL CHECK (length(name) > 0),
  os_family TEXT NOT NULL CHECK (os_family IN ('windows', 'macos', 'linux')),
  total INTEGER NOT NULL CHECK (total > 0),
  PRIMARY KEY (day, name, os_family)
) WITHOUT ROWID;

-- Product Event counters summed over every accepted batch.
CREATE TABLE event_counters (
  day TEXT NOT NULL CHECK (length(day) = 10),
  name TEXT NOT NULL CHECK (length(name) > 0),
  os_family TEXT NOT NULL CHECK (os_family IN ('windows', 'macos', 'linux')),
  total INTEGER NOT NULL CHECK (total > 0),
  PRIMARY KEY (day, name, os_family)
) WITHOUT ROWID;

-- Quality counters per UTC day of receipt: accepted batches, repeated batch
-- ids, and rejected requests by reason. Published beside the metrics.
CREATE TABLE quality_counters (
  day TEXT NOT NULL CHECK (length(day) = 10),
  counter TEXT NOT NULL CHECK (
    counter IN (
      'accepted',
      'repeated_batch_id',
      'invalid',
      'too_large',
      'rate_limited',
      'outside_day_window'
    )
  ),
  value INTEGER NOT NULL CHECK (value > 0),
  PRIMARY KEY (day, counter)
) WITHOUT ROWID;

-- Periods the maintainer marked suspect after an anomaly review. The marked
-- rows are neither deleted nor rewritten; the mark and its reason are
-- published beside them.
CREATE TABLE suspect_periods (
  period_kind TEXT NOT NULL CHECK (period_kind IN ('day', 'month')),
  period TEXT NOT NULL CHECK (
    (period_kind = 'day' AND length(period) = 10)
    OR (period_kind = 'month' AND length(period) = 7)
  ),
  reason TEXT NOT NULL CHECK (length(reason) > 0),
  marked_on TEXT NOT NULL CHECK (length(marked_on) = 10),
  PRIMARY KEY (period_kind, period)
) WITHOUT ROWID;

-- Accepted batch ids with the UTC day they arrived, kept 7 days so a retried
-- batch is acknowledged without being counted again.
CREATE TABLE batch_ids (
  batch_id TEXT NOT NULL PRIMARY KEY CHECK (length(batch_id) = 36),
  received_day TEXT NOT NULL CHECK (length(received_day) = 10)
) WITHOUT ROWID;

CREATE INDEX batch_ids_received_day ON batch_ids (received_day);
