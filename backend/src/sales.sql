-- Authoritative inventory, checkout and shifts. All prices are integer MXN cents.
CREATE TABLE pos_products (
    id INTEGER PRIMARY KEY, tenant TEXT NOT NULL, branch TEXT NOT NULL,
    name TEXT NOT NULL, code TEXT NOT NULL, barcode TEXT NOT NULL, category TEXT NOT NULL,
    image TEXT NOT NULL, stock INTEGER NOT NULL DEFAULT 0 CHECK(stock BETWEEN 0 AND 999999),
    price INTEGER NOT NULL CHECK(price>0), cost INTEGER NOT NULL CHECK(cost>=0),
    min INTEGER NOT NULL CHECK(min>=0), archived INTEGER NOT NULL DEFAULT 0,
    version INTEGER NOT NULL DEFAULT 1,
    UNIQUE(tenant,branch,barcode)
) STRICT;
CREATE INDEX pos_products_catalog ON pos_products(tenant,branch,id);
CREATE TABLE pos_lots (
    id INTEGER PRIMARY KEY, tenant TEXT NOT NULL, branch TEXT NOT NULL,
    product INTEGER NOT NULL REFERENCES pos_products(id),
    code TEXT NOT NULL, expiry TEXT NOT NULL, qty INTEGER NOT NULL CHECK(qty>=0),
    cost INTEGER NOT NULL, UNIQUE(tenant,branch,product,code)
) STRICT;
CREATE INDEX pos_lots_fefo ON pos_lots(tenant,branch,product,expiry,id);
CREATE TABLE pos_promotions (
    id INTEGER PRIMARY KEY, tenant TEXT NOT NULL, branch TEXT NOT NULL,
    product INTEGER NOT NULL REFERENCES pos_products(id), name TEXT NOT NULL,
    min INTEGER NOT NULL, percent INTEGER NOT NULL CHECK(percent BETWEEN 1 AND 99),
    start TEXT NOT NULL, end TEXT NOT NULL, active INTEGER NOT NULL
) STRICT;
CREATE INDEX pos_promos_product ON pos_promotions(tenant,branch,product,active,percent DESC);
CREATE TABLE pos_movements (
    id INTEGER PRIMARY KEY, tenant TEXT NOT NULL, branch TEXT NOT NULL,
    product INTEGER NOT NULL REFERENCES pos_products(id), at INTEGER NOT NULL,
    qty INTEGER NOT NULL, stock INTEGER NOT NULL, reason TEXT NOT NULL, actor TEXT NOT NULL,
    cost INTEGER NOT NULL, lot INTEGER REFERENCES pos_lots(id), waste INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX pos_movement_log ON pos_movements(tenant,branch,id);
CREATE TABLE pos_tills (
    tenant TEXT NOT NULL, branch TEXT NOT NULL, name TEXT NOT NULL,
    open INTEGER NOT NULL, float INTEGER NOT NULL, cash INTEGER NOT NULL,
    PRIMARY KEY(tenant,branch,name)
) STRICT;
CREATE TABLE pos_cuts (
    id INTEGER PRIMARY KEY, tenant TEXT NOT NULL, branch TEXT NOT NULL,
    name TEXT NOT NULL, at INTEGER NOT NULL, expected INTEGER NOT NULL,
    count INTEGER NOT NULL, actor TEXT NOT NULL
) STRICT;
CREATE INDEX pos_cuts_history ON pos_cuts(tenant,branch,id);
CREATE TABLE pos_sales (
    id INTEGER PRIMARY KEY, tenant TEXT NOT NULL, branch TEXT NOT NULL,
    ref TEXT NOT NULL UNIQUE, at INTEGER NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)),
    total INTEGER NOT NULL, credited INTEGER NOT NULL DEFAULT 0 CHECK(credited BETWEEN 0 AND total)
) STRICT;
CREATE INDEX pos_sales_history ON pos_sales(tenant,branch,id);
CREATE INDEX pos_sales_summary ON pos_sales(tenant,branch,at,total,credited);
CREATE TABLE pos_approvals (
    id INTEGER PRIMARY KEY, tenant TEXT NOT NULL, branch TEXT NOT NULL,
    actor TEXT NOT NULL, box TEXT NOT NULL, ticket INTEGER NOT NULL REFERENCES pos_sales(id),
    at INTEGER NOT NULL, status TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX pos_approval_active ON pos_approvals(tenant,branch,actor,box,ticket)
    WHERE status IN ('Pendiente','Aprobada');
CREATE TABLE pos_paused (
    id INTEGER PRIMARY KEY AUTOINCREMENT, tenant TEXT NOT NULL, branch TEXT NOT NULL,
    box TEXT NOT NULL, at INTEGER NOT NULL, lines TEXT NOT NULL, wallet TEXT
) STRICT;
CREATE INDEX pos_paused_branch ON pos_paused(tenant,branch,id);
CREATE TABLE pos_counts (
    tenant TEXT NOT NULL, branch TEXT NOT NULL, product INTEGER NOT NULL REFERENCES pos_products(id),
    version INTEGER NOT NULL, expected INTEGER NOT NULL, qty INTEGER NOT NULL,
    code TEXT NOT NULL, PRIMARY KEY(tenant,branch,product)
) STRICT;
CREATE TABLE pos_requests (
    tenant TEXT NOT NULL, branch TEXT NOT NULL, actor TEXT NOT NULL,
    request_id TEXT NOT NULL, action TEXT NOT NULL, digest BLOB NOT NULL,
    result TEXT NOT NULL, at INTEGER NOT NULL,
    PRIMARY KEY(tenant,branch,actor,request_id)
) STRICT;
CREATE TABLE pos_wallet_links (
    tenant TEXT NOT NULL, branch TEXT NOT NULL, ticket INTEGER NOT NULL REFERENCES pos_sales(id),
    token TEXT NOT NULL, PRIMARY KEY(tenant,branch,ticket)
) STRICT;
