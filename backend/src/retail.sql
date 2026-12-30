-- Products keep one stock ledger. Pack barcodes share its branch namespace.
CREATE TABLE retail_products (
    product INTEGER PRIMARY KEY REFERENCES pos_products(id),
    tenant TEXT NOT NULL, branch TEXT NOT NULL, plu TEXT,
    body TEXT NOT NULL CHECK(json_type(body)='object'),
    UNIQUE(tenant,branch,plu)
) STRICT;
CREATE TABLE retail_codes (
    tenant TEXT NOT NULL, branch TEXT NOT NULL, barcode TEXT NOT NULL,
    product INTEGER NOT NULL REFERENCES retail_products(product),
    PRIMARY KEY(tenant,branch,barcode)
) STRICT, WITHOUT ROWID;
CREATE INDEX retail_by_product ON retail_codes(product);
-- Including imports and legacy product updates that bypass the POS editor.
CREATE TRIGGER retail_product_insert BEFORE INSERT ON pos_products
WHEN EXISTS (SELECT 1 FROM retail_codes WHERE tenant=NEW.tenant AND branch=NEW.branch AND barcode=NEW.barcode)
BEGIN SELECT RAISE(ABORT,'reserved presentation code'); END;
CREATE TRIGGER retail_product_update BEFORE UPDATE OF barcode ON pos_products
WHEN EXISTS (SELECT 1 FROM retail_codes WHERE tenant=NEW.tenant AND branch=NEW.branch AND barcode=NEW.barcode)
BEGIN SELECT RAISE(ABORT,'reserved presentation code'); END;

-- Only packed lines have a net value different from remaining qty * loose price.
CREATE TABLE retail_net (
    ticket INTEGER NOT NULL REFERENCES pos_sales(id), product INTEGER NOT NULL REFERENCES pos_products(id),
    amount INTEGER NOT NULL CHECK(amount>=0), PRIMARY KEY(ticket,product)
) STRICT, WITHOUT ROWID;
CREATE TABLE retail_containers (
    ticket INTEGER NOT NULL REFERENCES pos_sales(id), product INTEGER NOT NULL REFERENCES pos_products(id),
    tenant TEXT NOT NULL, branch TEXT NOT NULL, name TEXT NOT NULL,
    qty INTEGER NOT NULL CHECK(qty>0), deposit INTEGER NOT NULL CHECK(deposit>0),
    returned INTEGER NOT NULL CHECK(returned>=0), paid INTEGER NOT NULL CHECK(paid>=0),
    pending INTEGER NOT NULL CHECK(pending>=0), version INTEGER NOT NULL DEFAULT 1,
    CHECK(returned+paid+pending=qty), PRIMARY KEY(ticket,product)
) STRICT, WITHOUT ROWID;
CREATE INDEX retail_open ON retail_containers(tenant,branch,ticket DESC) WHERE paid+pending>0;
CREATE TABLE retail_container_events (
    id INTEGER PRIMARY KEY, ticket INTEGER NOT NULL, product INTEGER NOT NULL, actor TEXT NOT NULL,
    at INTEGER NOT NULL, box TEXT NOT NULL, shift_id TEXT NOT NULL,
    initial INTEGER NOT NULL CHECK(initial IN (0,1)),
    paid INTEGER NOT NULL CHECK(paid>=0), pending INTEGER NOT NULL CHECK(pending>=0),
    movement INTEGER UNIQUE REFERENCES counter_moves(id),
    CHECK((paid>0)=(movement IS NOT NULL)),
    FOREIGN KEY(ticket,product) REFERENCES retail_containers(ticket,product)
) STRICT;
CREATE INDEX retail_history ON retail_container_events(ticket,product,id);
CREATE UNIQUE INDEX retail_initial ON retail_container_events(ticket,product) WHERE initial=1;
PRAGMA user_version=10;
