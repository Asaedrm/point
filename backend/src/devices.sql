-- A device can outlive its 12-hour session. Only digests reach SQLite.
CREATE TABLE IF NOT EXISTS staff_devices (
    digest BLOB PRIMARY KEY CHECK(length(digest)=32),
    tenant TEXT NOT NULL,
    user_id TEXT NOT NULL,
    expires INTEGER NOT NULL,
    session_digest BLOB UNIQUE REFERENCES staff_sessions(digest) ON DELETE SET NULL,
    FOREIGN KEY (tenant,user_id) REFERENCES staff(tenant,id)
) STRICT;
CREATE INDEX IF NOT EXISTS staff_devices_expiry ON staff_devices(expires);
CREATE INDEX IF NOT EXISTS staff_devices_user ON staff_devices(tenant,user_id,expires DESC);
