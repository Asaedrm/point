-- Only sandbox activations live in trial_* tables. A production entitlement
-- must come from a verified payment provider and never consume these rows.
CREATE TABLE IF NOT EXISTS trial_subscriptions (
    tenant TEXT PRIMARY KEY, plan TEXT NOT NULL CHECK(plan IN ('Pro','Plus')),
    until_ms INTEGER NOT NULL
) STRICT;
-- Preserve the paid row and its expiry. A downgrade takes effect on the
-- half-open boundary of that term, without a cron job or an operator.
CREATE TABLE IF NOT EXISTS trial_schedule (
    tenant TEXT PRIMARY KEY REFERENCES trial_subscriptions(tenant) ON DELETE CASCADE,
    plan TEXT NOT NULL CHECK(plan IN ('Pro','Esencial')),
    until_ms INTEGER
) STRICT;
CREATE TABLE IF NOT EXISTS trial_coupons (
    code TEXT PRIMARY KEY, plan TEXT NOT NULL CHECK(plan IN ('Pro','Plus','*')),
    kind TEXT NOT NULL CHECK(kind IN ('percent','months','amount')),
    benefit INTEGER NOT NULL CHECK(benefit>0),
    starts INTEGER NOT NULL, ends INTEGER NOT NULL CHECK(ends>starts),
    max_uses INTEGER NOT NULL CHECK(max_uses>0),
    active INTEGER NOT NULL CHECK(active IN (0,1)),
    version INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS trial_activations (
    tenant TEXT NOT NULL, request_id TEXT NOT NULL, actor TEXT NOT NULL,
    plan TEXT NOT NULL, code TEXT REFERENCES trial_coupons(code),
    due INTEGER NOT NULL CHECK(due>=0), months INTEGER NOT NULL,
    at INTEGER NOT NULL, until_ms INTEGER NOT NULL,
    PRIMARY KEY(tenant,request_id), UNIQUE(code,tenant)
) STRICT;
CREATE INDEX IF NOT EXISTS trial_plus_expiry ON trial_activations(tenant,until_ms DESC)
    WHERE plan='Plus';

-- Operator-reconciled membership sales, solely for reporting. An import
-- cannot activate, cancel or extend a subscription. Amounts are MXN cents.
CREATE TABLE IF NOT EXISTS membership_payments (
    sandbox INTEGER NOT NULL CHECK(sandbox IN (0,1)),
    reference_digest BLOB NOT NULL CHECK(length(reference_digest)=32),
    tenant TEXT NOT NULL, plan TEXT NOT NULL CHECK(plan IN ('Pro','Plus')),
    day TEXT NOT NULL CHECK(date(day,'+0 days') IS day AND day>='1970-01-01'),
    gross INTEGER NOT NULL CHECK(gross BETWEEN 1 AND 100000000),
    refunded INTEGER NOT NULL CHECK(refunded BETWEEN 0 AND gross),
    imported_at INTEGER NOT NULL,
    PRIMARY KEY(sandbox,reference_digest)
) STRICT;
CREATE INDEX IF NOT EXISTS membership_payments_daily ON membership_payments(sandbox,day,plan);

-- One compact aggregate per branch, 15-minute UTC interval and product.
-- Both the initial projection and the update trigger use the same definition
-- of net units. Refunds change the original time slot, including exchanges.
CREATE TABLE IF NOT EXISTS inventory_slots (
    tenant TEXT NOT NULL, branch TEXT NOT NULL, slot INTEGER NOT NULL,
    product INTEGER NOT NULL, units INTEGER NOT NULL CHECK(units>=0),
    PRIMARY KEY(tenant,branch,slot,product)
) WITHOUT ROWID, STRICT;
CREATE TRIGGER IF NOT EXISTS inventory_sale_insert AFTER INSERT ON pos_sales
WHEN NEW.body<>'{}' BEGIN
    INSERT INTO inventory_slots
    SELECT NEW.tenant,NEW.branch,NEW.at/900000,value->>'id',
        (value->>'qty')-coalesce(value->>'refundedQty',0)
    FROM json_each(NEW.body,'$.lines') WHERE value->>'qty'>coalesce(value->>'refundedQty',0)
    ON CONFLICT(tenant,branch,slot,product) DO UPDATE SET units=units+excluded.units;
END;
CREATE TRIGGER IF NOT EXISTS inventory_sale_change AFTER UPDATE OF body ON pos_sales
BEGIN
    UPDATE inventory_slots SET units=units-coalesce((
        SELECT sum((value->>'qty')-coalesce(value->>'refundedQty',0))
        FROM json_each(OLD.body,'$.lines') WHERE value->>'id'=product
    ),0)
    WHERE tenant=OLD.tenant AND branch=OLD.branch AND slot=OLD.at/900000
      AND product IN (SELECT value->>'id' FROM json_each(OLD.body,'$.lines'));
    INSERT INTO inventory_slots
    SELECT NEW.tenant,NEW.branch,NEW.at/900000,value->>'id',
        (value->>'qty')-coalesce(value->>'refundedQty',0)
    FROM json_each(NEW.body,'$.lines') WHERE 1
    ON CONFLICT(tenant,branch,slot,product) DO UPDATE SET units=units+excluded.units;
    DELETE FROM inventory_slots WHERE tenant=OLD.tenant AND branch=OLD.branch AND slot=OLD.at/900000 AND units=0
      AND product IN (SELECT value->>'id' FROM json_each(OLD.body,'$.lines'));
END;
