-- The device belongs to one authenticated session. Logout, password changes
-- and deactivation revoke its queued deliveries in the same transaction.
CREATE TABLE IF NOT EXISTS push_devices (
    session BLOB PRIMARY KEY REFERENCES staff_sessions(digest) ON DELETE CASCADE,
    tenant TEXT NOT NULL,
    fid TEXT NOT NULL UNIQUE,
    platform TEXT NOT NULL CHECK(platform IN ('android','ios','web'))
) STRICT;
CREATE INDEX IF NOT EXISTS push_tenant ON push_devices(tenant);
CREATE TABLE IF NOT EXISTS push_usage (
    tenant TEXT PRIMARY KEY, month TEXT NOT NULL, used INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS push_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session BLOB NOT NULL REFERENCES push_devices(session) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('order','stock','cut','refund')),
    created INTEGER NOT NULL DEFAULT (unixepoch()*1000),
    due INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX IF NOT EXISTS push_due ON push_queue(due,id);
CREATE INDEX IF NOT EXISTS push_by_device ON push_queue(session);
-- Limit pending work even when a provider is down. Only generic event kinds
-- leave the database, never amounts, product names or customer details.
CREATE VIEW IF NOT EXISTS push_targets AS
SELECT d.tenant,d.session FROM push_devices d JOIN staff_sessions s ON d.session=s.digest
WHERE s.expires>unixepoch()*1000 AND NOT EXISTS(
    SELECT 1 FROM push_queue q WHERE q.session=d.session LIMIT 1 OFFSET 99
);
CREATE TRIGGER IF NOT EXISTS push_audit AFTER INSERT ON audit_log
WHEN NEW.action IN ('order.receive','pos/refunds')
BEGIN
    INSERT INTO push_queue(session,kind)
    SELECT session,CASE NEW.action WHEN 'order.receive' THEN 'order' ELSE 'refund' END
    FROM push_targets WHERE tenant=NEW.tenant;
END;
CREATE TRIGGER IF NOT EXISTS push_stock AFTER UPDATE OF stock ON pos_products
WHEN NEW.archived=0 AND NEW.stock<=NEW.min AND OLD.stock>NEW.min
BEGIN
    INSERT INTO push_queue(session,kind)
    SELECT session,'stock' FROM push_targets WHERE tenant=NEW.tenant;
END;
CREATE TRIGGER IF NOT EXISTS push_cut AFTER INSERT ON pos_cuts
BEGIN
    INSERT INTO push_queue(session,kind)
    SELECT session,'cut' FROM push_targets WHERE tenant=NEW.tenant;
END;
