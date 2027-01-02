-- Daily anonymous totals. No merchant, ticket, GTIN, price or contact in the feed.
CREATE TABLE IF NOT EXISTS admin_activity (
    day INTEGER NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL,
    total INTEGER NOT NULL, seen INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(day,kind)
) STRICT, WITHOUT ROWID;

-- One replaceable destination for the sole platform operator. It can receive
-- generic alerts for 30 days but carries no API/session authority.
CREATE TABLE IF NOT EXISTS admin_destination (
    id INTEGER PRIMARY KEY CHECK(id=1),
    tenant TEXT NOT NULL, user_id TEXT NOT NULL, fid TEXT NOT NULL,
    platform TEXT NOT NULL CHECK(platform IN ('android','ios')),
    expires INTEGER NOT NULL, next_alert INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY(tenant,user_id) REFERENCES staff_totp(tenant,user_id) ON DELETE CASCADE
) STRICT;
CREATE TABLE IF NOT EXISTS admin_delivery (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    destination INTEGER NOT NULL UNIQUE REFERENCES admin_destination(id) ON DELETE CASCADE,
    created INTEGER NOT NULL, due INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TRIGGER IF NOT EXISTS admin_access_changed AFTER UPDATE OF active,role,hash ON staff
WHEN NEW.active=0 OR NEW.role<>'owner' OR NEW.hash<>OLD.hash
BEGIN
    DELETE FROM admin_destination WHERE tenant=OLD.tenant AND user_id=OLD.id;
END;

CREATE INDEX IF NOT EXISTS admin_open_blocks ON support_cases(created)
    WHERE priority='blocked' AND state='open';
CREATE INDEX IF NOT EXISTS admin_open_wallet_blocks ON wallet_support_cases(created)
    WHERE priority='blocked' AND state='open';
DELETE FROM admin_destination WHERE expires<=unixepoch()*1000;
DELETE FROM admin_activity WHERE day<=unixepoch()/86400-30;

CREATE VIEW IF NOT EXISTS admin_event AS SELECT kind FROM admin_activity;
CREATE TRIGGER IF NOT EXISTS admin_record INSTEAD OF INSERT ON admin_event
BEGIN
    INSERT INTO admin_activity(day,kind,at,total)
    VALUES(unixepoch()/86400,NEW.kind,unixepoch()*1000,1)
    ON CONFLICT(day,kind) DO UPDATE SET total=total+1,at=excluded.at;
    DELETE FROM admin_activity WHERE day<=unixepoch()/86400-30;

    -- Collapse bursts across both channels. Never replay a backlog on opt-in.
    DELETE FROM admin_delivery WHERE NEW.kind='blocked' AND created<=unixepoch()*1000-1800000;
    INSERT INTO admin_delivery(destination,created)
        SELECT id,unixepoch()*1000 FROM admin_destination
        WHERE NEW.kind='blocked' AND expires>unixepoch()*1000 AND next_alert<=unixepoch()*1000
        ON CONFLICT(destination) DO NOTHING;
    UPDATE admin_destination SET next_alert=unixepoch()*1000+1800000
        WHERE NEW.kind='blocked' AND next_alert<=unixepoch()*1000;
END;
CREATE TRIGGER IF NOT EXISTS admin_support AFTER INSERT ON support_cases
BEGIN INSERT INTO admin_event VALUES(CASE NEW.priority WHEN 'blocked' THEN 'blocked' ELSE 'support' END); END;
CREATE TRIGGER IF NOT EXISTS admin_wallet_support AFTER INSERT ON wallet_support_cases
BEGIN INSERT INTO admin_event VALUES(CASE NEW.priority WHEN 'blocked' THEN 'blocked' ELSE 'support' END); END;
CREATE TRIGGER IF NOT EXISTS admin_inventory AFTER INSERT ON global_catalog_votes
BEGIN INSERT INTO admin_event VALUES('inventory'); END;
CREATE TRIGGER IF NOT EXISTS admin_wallet_signup AFTER INSERT ON wallet_accounts WHEN NEW.pin_hash IS NOT NULL
BEGIN INSERT INTO admin_event VALUES('wallet'); END;
CREATE TRIGGER IF NOT EXISTS admin_trial AFTER INSERT ON trial_activations
BEGIN INSERT INTO admin_event VALUES('trial'||NEW.plan); END;
CREATE TRIGGER IF NOT EXISTS admin_term AFTER INSERT ON membership_settlements
WHEN NEW.starts_ms IS NOT NULL AND NEW.confirmed_refund=0
BEGIN
    INSERT INTO admin_event SELECT plan FROM membership_payments
    WHERE sandbox=0 AND reference_digest=NEW.reference_digest AND refunded=0;
END;
CREATE TRIGGER IF NOT EXISTS admin_refund AFTER UPDATE OF refunded ON membership_payments
WHEN NEW.sandbox=0 AND NEW.refunded>OLD.refunded
BEGIN INSERT INTO admin_event VALUES('refund'); END;
CREATE TRIGGER IF NOT EXISTS admin_install AFTER INSERT ON site_metrics WHEN NEW.event='install'
BEGIN INSERT INTO admin_event VALUES('install'); END;
CREATE TRIGGER IF NOT EXISTS admin_install_repeat AFTER UPDATE OF hits ON site_metrics WHEN NEW.event='install'
BEGIN INSERT INTO admin_event VALUES('install'); END;
