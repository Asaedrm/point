-- Sandbox only. This is an attempt journal, not a second ledger. The sale
-- consumes mp_test_orders and closes the attempt in the same SQLite transaction.
CREATE TABLE IF NOT EXISTS mp_attempts (
  tenant TEXT NOT NULL, branch TEXT NOT NULL, actor TEXT NOT NULL,
  attempt TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount>0),
  basket BLOB NOT NULL, lines TEXT NOT NULL CHECK(json_valid(lines)),
  provider_id TEXT UNIQUE, created INTEGER NOT NULL, updated INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','approved','rejected','settled')),
  PRIMARY KEY(tenant,branch,actor,attempt)
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS mp_one_in_flight
ON mp_attempts(tenant,branch,actor) WHERE state IN ('pending','approved');

-- Observations only. A verified delivery never issues an approval or
-- reverses a sale. Capture the local state in the same transaction.
CREATE TABLE IF NOT EXISTS mp_point_events (
  provider_id TEXT NOT NULL REFERENCES mp_attempts(provider_id),
  event_id TEXT NOT NULL CHECK(length(event_id) BETWEEN 1 AND 100),
  tenant TEXT NOT NULL,
  at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','approved','rejected')),
  local_state TEXT NOT NULL CHECK(local_state IN ('pending','approved','rejected','settled')),
  anomaly INTEGER GENERATED ALWAYS AS (local_state='settled' AND state<>'approved') STORED,
  PRIMARY KEY(provider_id,event_id)
) WITHOUT ROWID, STRICT;
CREATE INDEX IF NOT EXISTS mp_point_anomalies ON mp_point_events(tenant,at DESC) WHERE anomaly=1;
