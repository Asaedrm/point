-- Bind the precise split before any request leaves the gateway. The legacy
-- attempt amount stays the full basket so v10 in-flight sales can still close.
CREATE TABLE point_tenders (
    tenant TEXT NOT NULL, branch TEXT NOT NULL, actor TEXT NOT NULL, attempt TEXT NOT NULL,
    account TEXT NOT NULL, box TEXT NOT NULL, shift_id TEXT NOT NULL,
    card INTEGER NOT NULL CHECK(card>0), ticket INTEGER UNIQUE REFERENCES pos_sales(id),
    settlement TEXT, settled_at INTEGER, fee INTEGER, net INTEGER, refunded_at_match INTEGER,
    PRIMARY KEY(tenant,branch,actor,attempt),
    FOREIGN KEY(tenant,branch,actor,attempt) REFERENCES mp_attempts(tenant,branch,actor,attempt),
    UNIQUE(tenant,account,settlement),
    CHECK ((settlement IS NULL AND fee IS NULL AND net IS NULL AND refunded_at_match IS NULL AND settled_at IS NULL)
        OR (settlement IS NOT NULL AND ticket IS NOT NULL AND settled_at IS NOT NULL AND fee>=0 AND net>=0
            AND refunded_at_match>=0 AND fee+net+refunded_at_match=card))
) STRICT;
-- One durable, ordered instruction per credit. Never interpret a timeout as a rejection.
CREATE TABLE point_returns (
    id INTEGER PRIMARY KEY, provider_id TEXT NOT NULL REFERENCES mp_attempts(provider_id),
    ticket INTEGER REFERENCES pos_sales(id), amount INTEGER NOT NULL CHECK(amount>0),
    previous INTEGER NOT NULL CHECK(previous>=0), actor TEXT NOT NULL, created INTEGER NOT NULL,
    completed INTEGER, UNIQUE(provider_id,previous)
) STRICT;
CREATE INDEX point_unconfirmed ON point_returns(provider_id,id) WHERE completed IS NULL;
