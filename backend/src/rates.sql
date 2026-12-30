-- Calendar months and cents in MXN. Version 1 preserves all pre-v9 prices.
-- Each later rate is append-only and selected by the UTC date of payment.
CREATE TABLE membership_rates (
    sandbox INTEGER NOT NULL CHECK(sandbox IN (0,1)),
    plan TEXT NOT NULL CHECK(plan IN ('Pro','Plus')),
    version INTEGER NOT NULL CHECK(version BETWEEN 1 AND 1000000),
    effective TEXT NOT NULL CHECK(date(effective,'+0 days') IS effective AND effective>='1970-01-01'),
    gross INTEGER NOT NULL CHECK(gross BETWEEN 1 AND 100000000),
    months INTEGER NOT NULL CHECK(months=1),
    PRIMARY KEY(sandbox,plan,version),
    UNIQUE(sandbox,plan,effective)
) STRICT, WITHOUT ROWID;
INSERT INTO membership_rates VALUES
    (0,'Pro',1,'1970-01-01',7900,1),(0,'Plus',1,'1970-01-01',14900,1),
    (1,'Pro',1,'1970-01-01',7900,1),(1,'Plus',1,'1970-01-01',14900,1);

CREATE TRIGGER membership_rates_append BEFORE INSERT ON membership_rates
WHEN NEW.version<>(SELECT max(version)+1 FROM membership_rates WHERE sandbox=NEW.sandbox AND plan=NEW.plan)
  OR NEW.effective<=date('now')
  OR NEW.effective<=(SELECT max(effective) FROM membership_rates WHERE sandbox=NEW.sandbox AND plan=NEW.plan)
BEGIN SELECT raise(ABORT,'invalid membership rate'); END;
CREATE TRIGGER membership_rates_locked BEFORE UPDATE ON membership_rates
BEGIN SELECT raise(ABORT,'immutable membership rate'); END;
CREATE TRIGGER membership_rates_keep BEFORE DELETE ON membership_rates
BEGIN SELECT raise(ABORT,'immutable membership rate'); END;

CREATE TABLE membership_payment_rates (
    sandbox INTEGER NOT NULL, reference_digest BLOB NOT NULL,
    plan TEXT NOT NULL, version INTEGER NOT NULL,
    PRIMARY KEY(sandbox,reference_digest),
    FOREIGN KEY(sandbox,reference_digest) REFERENCES membership_payments(sandbox,reference_digest),
    FOREIGN KEY(sandbox,plan,version) REFERENCES membership_rates(sandbox,plan,version)
) STRICT, WITHOUT ROWID;
INSERT INTO membership_payment_rates SELECT sandbox,reference_digest,plan,1 FROM membership_payments;
CREATE TRIGGER membership_pin_payment AFTER INSERT ON membership_payments
BEGIN
    INSERT INTO membership_payment_rates VALUES(NEW.sandbox,NEW.reference_digest,NEW.plan,
        (SELECT version FROM membership_rates WHERE sandbox=NEW.sandbox AND plan=NEW.plan
         AND effective<=NEW.day ORDER BY effective DESC LIMIT 1));
END;
CREATE TABLE membership_trial_rates (
    tenant TEXT NOT NULL, request_id TEXT NOT NULL, plan TEXT NOT NULL, version INTEGER NOT NULL,
    sandbox INTEGER NOT NULL DEFAULT 1 CHECK(sandbox=1),
    PRIMARY KEY(tenant,request_id),
    FOREIGN KEY(tenant,request_id) REFERENCES trial_activations(tenant,request_id) ON DELETE CASCADE,
    FOREIGN KEY(sandbox,plan,version) REFERENCES membership_rates(sandbox,plan,version)
) STRICT, WITHOUT ROWID;
INSERT INTO membership_trial_rates SELECT tenant,request_id,plan,1,1 FROM trial_activations;
CREATE TRIGGER membership_pin_trial AFTER INSERT ON trial_activations
BEGIN
    INSERT INTO membership_trial_rates(tenant,request_id,plan,version) VALUES(NEW.tenant,NEW.request_id,NEW.plan,
        (SELECT version FROM membership_rates WHERE sandbox=1 AND plan=NEW.plan
         AND effective<=date(NEW.at/1000,'unixepoch') ORDER BY effective DESC LIMIT 1));
END;
-- A cancellation is a request to finish after ALL previously paid terms.
-- It never shortens a paid period, issues a refund or charges an external provider.
CREATE TABLE membership_cancellations (
    tenant TEXT NOT NULL, request_id TEXT NOT NULL, actor TEXT NOT NULL,
    until_ms INTEGER NOT NULL CHECK(until_ms>at),
    through_id INTEGER NOT NULL REFERENCES membership_settlements(id),
    at INTEGER NOT NULL,
    PRIMARY KEY(tenant,request_id), UNIQUE(tenant,through_id)
) STRICT, WITHOUT ROWID;
