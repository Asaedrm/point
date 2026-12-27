-- A shift is a durable fence, not a time-based lock. Expiration stops new sales,
-- never unlocks stock that might already have been sold on the host.
CREATE TABLE IF NOT EXISTS pos_lan (
  session TEXT PRIMARY KEY, tenant TEXT NOT NULL, branch TEXT NOT NULL,
  actor TEXT NOT NULL, proof BLOB NOT NULL, box TEXT NOT NULL,
  opened INTEGER NOT NULL, deadline INTEGER NOT NULL, business_day TEXT NOT NULL,
  applied INTEGER NOT NULL DEFAULT 0, closed INTEGER
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS pos_lan_active ON pos_lan(tenant,branch) WHERE closed IS NULL;
