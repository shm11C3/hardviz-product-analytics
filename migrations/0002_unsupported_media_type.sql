-- Adds the `unsupported_media_type` quality counter: requests to
-- POST /v1/batches whose Content-Type is not application/json. SQLite cannot
-- alter a CHECK constraint, so the table is rebuilt with its rows.
CREATE TABLE quality_counters_new (
  day TEXT NOT NULL CHECK (length(day) = 10),
  counter TEXT NOT NULL CHECK (
    counter IN (
      'accepted',
      'repeated_batch_id',
      'invalid',
      'too_large',
      'rate_limited',
      'outside_day_window',
      'unsupported_media_type'
    )
  ),
  value INTEGER NOT NULL CHECK (value > 0),
  PRIMARY KEY (day, counter)
) WITHOUT ROWID;

INSERT INTO quality_counters_new (day, counter, value)
SELECT day, counter, value FROM quality_counters;

DROP TABLE quality_counters;

ALTER TABLE quality_counters_new RENAME TO quality_counters;
