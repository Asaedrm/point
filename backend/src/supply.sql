-- Orders remain in op_documents so old pending documents can be received
-- incrementally. A receipt recognizes stock and supplier liability once.
CREATE TABLE supply_events (
    id INTEGER PRIMARY KEY,
    tenant TEXT NOT NULL,
    branch TEXT NOT NULL,
    purchase INTEGER NOT NULL,
    document_kind TEXT NOT NULL DEFAULT 'purchases' CHECK(document_kind='purchases'),
    supplier INTEGER NOT NULL,
    at INTEGER NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL CHECK(action IN ('receive','pay','cancel')),
    invoice TEXT NOT NULL,
    invoice_key TEXT,
    amount INTEGER NOT NULL CHECK(amount>=0),
    paid INTEGER NOT NULL CHECK(paid BETWEEN 0 AND amount),
    balance INTEGER NOT NULL CHECK(balance>=0),
    due TEXT CHECK(due IS NULL OR date(due,'+0 days') IS due),
    method TEXT NOT NULL CHECK(method IN ('','Caja','Externo')),
    box TEXT NOT NULL,
    movement INTEGER UNIQUE REFERENCES counter_moves(id),
    note TEXT NOT NULL,
    lines TEXT NOT NULL CHECK(json_type(lines)='array'),
    allocations TEXT NOT NULL CHECK(json_type(allocations)='array'),
    FOREIGN KEY(tenant,branch,document_kind,purchase) REFERENCES op_documents(tenant,branch,kind,id),
    CHECK((method='Caja')=(movement IS NOT NULL)),
    CHECK((method='Caja')=(box<>'')),
    CHECK((method='')=(paid=0)),
    CHECK((action='cancel')=(amount=0)),
    CHECK(action<>'pay' OR paid=amount),
    CHECK((amount>paid)=(due IS NOT NULL)),
    CHECK((invoice='')=(invoice_key IS NULL))
) STRICT;
CREATE UNIQUE INDEX supply_invoice ON supply_events(tenant,branch,supplier,invoice_key)
    WHERE invoice_key IS NOT NULL;
CREATE INDEX supply_order ON supply_events(tenant,branch,purchase,id);
CREATE TABLE supply_debts (
    receipt INTEGER PRIMARY KEY REFERENCES supply_events(id),
    balance INTEGER NOT NULL CHECK(balance>=0)
) STRICT;
