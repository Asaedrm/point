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

-- Only a freshly authenticated platform login creates this row. Legacy POS,
-- mobile and social sessions have no row and can never enter the admin portal.
CREATE TABLE IF NOT EXISTS staff_admin_sessions (
    digest BLOB PRIMARY KEY REFERENCES staff_sessions(digest) ON DELETE CASCADE,
    enrollment INTEGER NOT NULL CHECK(enrollment IN (0,1)),
    pending BLOB, created INTEGER
) STRICT;
CREATE TABLE IF NOT EXISTS admin_recovery_codes (
    tenant TEXT NOT NULL, user_id TEXT NOT NULL, digest BLOB NOT NULL CHECK(length(digest)=32),
    PRIMARY KEY(tenant,user_id,digest),
    FOREIGN KEY(tenant,user_id) REFERENCES staff_totp(tenant,user_id) ON DELETE CASCADE
) STRICT;
