-- Counter services are always scoped to an authenticated branch.
CREATE TABLE counter_settings (
    tenant TEXT NOT NULL, branch TEXT NOT NULL, shared INTEGER NOT NULL CHECK(shared IN (0,1)),
    PRIMARY KEY(tenant,branch), FOREIGN KEY(tenant,branch) REFERENCES branches(tenant,id)
) STRICT, WITHOUT ROWID;
CREATE TABLE counter_confirmations (
    session BLOB PRIMARY KEY REFERENCES staff_sessions(digest) ON DELETE CASCADE,
    tenant TEXT NOT NULL, branch TEXT NOT NULL, actor TEXT NOT NULL, expires INTEGER NOT NULL
) STRICT;
CREATE TABLE counter_requests (
    id INTEGER PRIMARY KEY, tenant TEXT NOT NULL, branch TEXT NOT NULL,
    actor TEXT NOT NULL, at INTEGER NOT NULL, code TEXT NOT NULL, barcode TEXT NOT NULL,
    resolved INTEGER, FOREIGN KEY(tenant,branch) REFERENCES branches(tenant,id)
) STRICT;
CREATE UNIQUE INDEX counter_open_code ON counter_requests(tenant,branch,barcode) WHERE resolved IS NULL;
CREATE TABLE counter_batches (
    id INTEGER PRIMARY KEY, tenant TEXT NOT NULL, branch TEXT NOT NULL,
    at INTEGER NOT NULL, actor TEXT NOT NULL, count INTEGER NOT NULL CHECK(count BETWEEN 1 AND 500),
    undone INTEGER, FOREIGN KEY(tenant,branch) REFERENCES branches(tenant,id)
) STRICT;
CREATE INDEX counter_recent ON counter_batches(tenant,branch,id);
CREATE TABLE counter_items (
    batch INTEGER NOT NULL REFERENCES counter_batches(id), product INTEGER NOT NULL REFERENCES pos_products(id),
    version INTEGER NOT NULL, request INTEGER REFERENCES counter_requests(id), PRIMARY KEY(batch,product)
) STRICT, WITHOUT ROWID;
CREATE TABLE counter_moves (
    id INTEGER PRIMARY KEY, tenant TEXT NOT NULL, branch TEXT NOT NULL,
    shift_id TEXT NOT NULL, box TEXT NOT NULL, actor TEXT NOT NULL, at INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('in','out','expense')), amount INTEGER NOT NULL CHECK(amount>0),
    concept TEXT NOT NULL, category TEXT, expense INTEGER,
    CHECK((kind='expense')=(expense IS NOT NULL)),
    FOREIGN KEY(tenant,branch,shift_id) REFERENCES pos_shifts(tenant,branch,shift_id)
) STRICT;
CREATE INDEX counter_period ON counter_moves(tenant,branch,at);
CREATE TABLE counter_counts (
    id INTEGER PRIMARY KEY, tenant TEXT NOT NULL, branch TEXT NOT NULL, shift_id TEXT NOT NULL,
    actor TEXT NOT NULL, at INTEGER NOT NULL, count INTEGER NOT NULL, expected INTEGER NOT NULL,
    pieces TEXT NOT NULL CHECK(json_valid(pieces)), second TEXT CHECK(second IS NULL OR json_valid(second)),
    cancelled INTEGER, cut INTEGER UNIQUE REFERENCES pos_cuts(id),
    FOREIGN KEY(tenant,branch,shift_id) REFERENCES pos_shifts(tenant,branch,shift_id)
) STRICT;
CREATE UNIQUE INDEX counter_pending ON counter_counts(tenant,branch,shift_id) WHERE cut IS NULL AND cancelled IS NULL;
-- A changed drawer invalidates a pending recount. Keep the first count in the audit trail.
CREATE TRIGGER counter_recount AFTER UPDATE OF cash ON pos_tills WHEN NEW.cash<>OLD.cash
BEGIN
    UPDATE counter_counts SET cancelled=CAST(unixepoch('subsec')*1000 AS INTEGER)
    WHERE tenant=NEW.tenant AND branch=NEW.branch AND cut IS NULL AND cancelled IS NULL
      AND shift_id=(SELECT shift_id FROM pos_shifts WHERE tenant=NEW.tenant AND branch=NEW.branch
                    AND name=NEW.name AND cut_id IS NULL);
END;
-- Keep the original attribution even if the ticket is later settled in another shift.
CREATE TABLE counter_sales (
    ticket INTEGER PRIMARY KEY REFERENCES pos_sales(id), tenant TEXT NOT NULL, branch TEXT NOT NULL,
    shift_id TEXT NOT NULL, drawer_at INTEGER,
    FOREIGN KEY(tenant,branch,shift_id) REFERENCES pos_shifts(tenant,branch,shift_id)
) STRICT;
-- Net merchandise and net receipts use distinct timestamps. Do not guess an
-- operator for historical receipts or returns that lack reliable attribution.
CREATE TABLE counter_flow (
    id INTEGER PRIMARY KEY, tenant TEXT NOT NULL, branch TEXT NOT NULL, at INTEGER NOT NULL,
    actor TEXT, box TEXT NOT NULL, shift_id TEXT, sold INTEGER NOT NULL, collected INTEGER NOT NULL, cash INTEGER NOT NULL
) STRICT;
CREATE INDEX counter_dates ON counter_flow(tenant,branch,at);
INSERT INTO counter_flow(tenant,branch,at,actor,box,sold,collected,cash)
    SELECT tenant,branch,at,seller,coalesce(body->>'$.box',''),total,0,0 FROM pos_sales;
INSERT INTO counter_flow(tenant,branch,at,box,sold,collected,cash)
    SELECT t.tenant,t.branch,coalesce(f.value->>'$.at',t.at),coalesce(f.value->>'$.box',t.body->>'$.box',''),
           -(f.value->>'$.total'),0,0 FROM pos_sales t, json_each(t.body,'$.refunds') f;
INSERT INTO counter_flow(tenant,branch,at,box,sold,collected,cash)
    SELECT tenant,branch,at,box,0,cash+card+transfer+nfc,cash FROM op_receipts;
PRAGMA user_version=8;
