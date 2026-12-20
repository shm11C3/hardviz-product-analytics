-- Keeps the Flag Census and the State Flag totals per schema version, so a
-- rate can be read over the batches that could carry its flag: a value
-- introduced by schema 2 is counted against the schema 2 census, not against
-- schema 1 batches that could never carry it. SQLite cannot change a primary
-- key, so both tables are rebuilt in place with their rows, which were all
-- written by schema 1 batches. No row holds more than it did: the version is
-- one more key of an aggregate count, and no per-installation row appears.
--
-- Deploy window. The deploy applies this migration before the new code runs,
-- and the previous code's upserts name the old primary key, so they fail with
-- a 5xx. The client keeps a sealed batch at the head of its queue on 5xx and
-- retries it unchanged with the same batch id, so nothing is lost and
-- nothing is counted twice. A batch the failed statements rolled back is
-- stored in full when it is retried.
--
-- Not safe to run twice: the copy would label whatever the tables hold as
-- schema 1. Wrangler records an applied migration and never reruns it.
CREATE TABLE flag_census_new (
  day TEXT NOT NULL CHECK (length(day) = 10),
  os_family TEXT NOT NULL CHECK (os_family IN ('windows', 'macos', 'linux')),
  schema_version INTEGER NOT NULL CHECK (schema_version >= 1),
  batches INTEGER NOT NULL CHECK (batches > 0),
  PRIMARY KEY (day, os_family, schema_version)
) WITHOUT ROWID;

INSERT INTO flag_census_new (day, os_family, schema_version, batches)
SELECT day, os_family, 1, batches FROM flag_census;

DROP TABLE flag_census;

ALTER TABLE flag_census_new RENAME TO flag_census;

CREATE TABLE flag_totals_new (
  day TEXT NOT NULL CHECK (length(day) = 10),
  name TEXT NOT NULL CHECK (length(name) > 0),
  os_family TEXT NOT NULL CHECK (os_family IN ('windows', 'macos', 'linux')),
  schema_version INTEGER NOT NULL CHECK (schema_version >= 1),
  total INTEGER NOT NULL CHECK (total > 0),
  PRIMARY KEY (day, name, os_family, schema_version)
) WITHOUT ROWID;

INSERT INTO flag_totals_new (day, name, os_family, schema_version, total)
SELECT day, name, os_family, 1, total FROM flag_totals;

DROP TABLE flag_totals;

ALTER TABLE flag_totals_new RENAME TO flag_totals;
