-- Business documents are scoped to one branch. The API constructs every body.
CREATE TABLE op_documents (
    tenant TEXT NOT NULL,
    branch TEXT NOT NULL,
    kind TEXT NOT NULL,
    id INTEGER NOT NULL CHECK(id > 0),
    at INTEGER NOT NULL,
    body TEXT NOT NULL CHECK(json_valid(body)),
    status TEXT AS (json_extract(body, '$.status')),
    PRIMARY KEY (tenant,branch,kind,id)
) STRICT, WITHOUT ROWID;
CREATE INDEX op_activity ON op_documents(tenant,branch,kind,at);
CREATE INDEX op_pending ON op_documents(tenant,branch,kind,status,id);
CREATE INDEX op_claims ON op_documents(tenant,branch,json_extract(body,'$.ticket'))
    WHERE kind='claims' AND status='En revisión';
CREATE UNIQUE INDEX op_invoice ON op_documents(tenant,branch,json_extract(body,'$.ticket'))
    WHERE kind='invoices';

-- Keep cash flows separate from revenue. Deposits precede checkout and
-- refunds can be made on a different date or at a different till.
CREATE TABLE op_receipts (
    tenant TEXT NOT NULL,
    branch TEXT NOT NULL,
    at INTEGER NOT NULL,
    box TEXT NOT NULL,
    cash INTEGER NOT NULL,
    card INTEGER NOT NULL,
    transfer INTEGER NOT NULL,
    nfc INTEGER NOT NULL,
    refund INTEGER NOT NULL CHECK(refund IN (0,1))
) STRICT;
CREATE INDEX op_receipt_date ON op_receipts(tenant,branch,at,box);

CREATE TABLE op_net_lines (
    tenant TEXT NOT NULL,
    branch TEXT NOT NULL,
    ticket INTEGER NOT NULL,
    at INTEGER NOT NULL,
    product INTEGER NOT NULL,
    name TEXT NOT NULL,
    qty INTEGER NOT NULL CHECK(qty >= 0),
    price INTEGER NOT NULL,
    cost INTEGER NOT NULL,
    PRIMARY KEY (tenant,branch,ticket,product)
) STRICT, WITHOUT ROWID;
CREATE INDEX op_net_date ON op_net_lines (tenant,branch,at,product);
CREATE INDEX op_recent_product ON op_net_lines (tenant,branch,product,at) WHERE qty>0;
