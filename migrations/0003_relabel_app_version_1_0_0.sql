-- HardwareVisualizer 1.13.0 sent appVersion "1.0.0" in every batch: it used
-- CARGO_PKG_VERSION, which its release build leaves at 1.0.0. 1.13.1 sends the
-- release version, and no release before 1.13.0 sends analytics, so every
-- stored "1.0.0" is 1.13.0. Ingest maps "1.0.0" to "1.13.0" from the same
-- change on (MISREPORTED_APP_VERSIONS in src/contract.ts); this relabels the
-- rows stored before it.
--
-- This is the one rewrite of stored counts, an exception to the README's rule
-- that a period's rows are neither deleted nor rewritten. Only the version
-- label changes: no count is added or removed, and the tables without an app
-- version are untouched.

-- Adds each "1.0.0" row to the "1.13.0" row with the same key, if there is one.
-- The deploy applies this before the new code runs, so a batch the old code
-- accepts in between is stored as "1.0.0". To merge it, run this whole file
-- again as one request (README, Corrections), never the INSERT and the DELETE
-- as separate calls: a retry after a lone INSERT would add those rows twice.
INSERT INTO active_installations
  (period_kind, period, cohort_month, os_family, cpu_arch, app_version, installations)
SELECT period_kind, period, cohort_month, os_family, cpu_arch, '1.13.0', installations
FROM active_installations
WHERE app_version = '1.0.0'
ON CONFLICT (period_kind, period, cohort_month, os_family, cpu_arch, app_version)
DO UPDATE SET installations = installations + excluded.installations;

DELETE FROM active_installations WHERE app_version = '1.0.0';

-- The 2026-12 suspect mark was recorded for this version label alone, and the
-- label is now right, so the mark is removed. The README's Corrections section
-- records what was changed. Only the exact reason recorded for the label
-- matches; a mark with any other reason is kept.
DELETE FROM suspect_periods
WHERE period_kind = 'month'
  AND period = '2026-12'
  AND reason = 'app_version is 1.0.0 for every release: the client sends CARGO_PKG_VERSION, which the release build does not update. Version breakdowns are wrong; totals, OS, architecture, and cohort are unaffected.';
