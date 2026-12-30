-- Verified terms are separate from the accounting import and from trials.
-- The reference is already stored as a digest in membership_payments.
CREATE TABLE membership_settlements (
    id INTEGER PRIMARY KEY,
    sandbox INTEGER NOT NULL DEFAULT 0 CHECK(sandbox=0),
    reference_digest BLOB NOT NULL CHECK(length(reference_digest)=32),
    starts_ms INTEGER,
    until_ms INTEGER,
    confirmed_refund INTEGER NOT NULL CHECK(confirmed_refund>=0),
    confirmed_at INTEGER NOT NULL,
    FOREIGN KEY(sandbox,reference_digest) REFERENCES membership_payments(sandbox,reference_digest),
    CHECK((starts_ms IS NULL AND until_ms IS NULL AND confirmed_refund>0) OR
          (starts_ms IS NOT NULL AND until_ms IS NOT NULL AND starts_ms>=0 AND until_ms>starts_ms))
) STRICT;
CREATE UNIQUE INDEX membership_settled_once ON membership_settlements(sandbox,reference_digest);
CREATE INDEX membership_by_business ON membership_payments(sandbox,tenant,day,plan);

-- An imported refund stops access immediately, including while the feature is
-- disabled. An import alone cannot create a term or undo a prior refund.
CREATE VIEW membership_terms AS
    SELECT p.tenant,p.plan,p.day,s.starts_ms,s.until_ms
    FROM membership_payments p JOIN membership_settlements s USING(sandbox,reference_digest)
    WHERE p.sandbox=0 AND p.refunded=0 AND s.confirmed_refund=0;

PRAGMA user_version=6;
