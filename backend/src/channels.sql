-- Each observed Mercado Libre listing has an explicit, branch-bound quota.
-- A remote sale transfers a hold from this table to the order, without
-- manufacturing another physical unit or incrementing the checkout drawer.
CREATE TABLE channel_stock (
    id INTEGER PRIMARY KEY, tenant TEXT NOT NULL, branch TEXT NOT NULL,
    mode TEXT NOT NULL CHECK(mode IN ('demo','test','ml')),
    seller TEXT NOT NULL, item TEXT NOT NULL, sku TEXT NOT NULL,
    product INTEGER NOT NULL REFERENCES pos_products(id),
    qty INTEGER NOT NULL CHECK(qty BETWEEN 0 AND 999999),
    observed INTEGER NOT NULL CHECK(observed BETWEEN 0 AND 999999),
    sold INTEGER NOT NULL CHECK(sold>=0), linked INTEGER NOT NULL, at INTEGER NOT NULL,
    version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
    UNIQUE(tenant,branch,mode,item), UNIQUE(tenant,branch,mode,sku),
    FOREIGN KEY(tenant,branch) REFERENCES branches(tenant,id)
) STRICT;
CREATE UNIQUE INDEX channel_remote_item ON channel_stock(item) WHERE mode<>'demo';
CREATE INDEX channel_reserved ON channel_stock(product,qty) WHERE qty>0;
CREATE TABLE channel_orders (
    id INTEGER PRIMARY KEY, tenant TEXT NOT NULL, branch TEXT NOT NULL,
    mode TEXT NOT NULL CHECK(mode IN ('local','demo','test','ml')),
    reference TEXT NOT NULL, listing INTEGER REFERENCES channel_stock(id),
    product INTEGER NOT NULL REFERENCES pos_products(id),
    qty INTEGER NOT NULL CHECK(qty BETWEEN 1 AND 999999),
    state TEXT NOT NULL CHECK(state IN ('Reservado','En ruta','Entregado','Cancelado','Devuelto')),
    at INTEGER NOT NULL, version INTEGER NOT NULL CHECK(version>0),
    body TEXT NOT NULL CHECK(json_type(body)='object'),
    CHECK((mode='local')=(listing IS NULL)),
    UNIQUE(tenant,branch,mode,reference),
    FOREIGN KEY(tenant,branch) REFERENCES branches(tenant,id)
) STRICT;
CREATE UNIQUE INDEX channel_remote_order ON channel_orders(reference) WHERE mode IN ('test','ml');
CREATE INDEX channel_waiting ON channel_orders(product,qty) WHERE state='Reservado';
CREATE TABLE channel_events (
    id INTEGER PRIMARY KEY, ticket INTEGER NOT NULL REFERENCES channel_orders(id),
    actor TEXT NOT NULL, at INTEGER NOT NULL, action TEXT NOT NULL,
    version INTEGER NOT NULL, delta INTEGER NOT NULL,
    body TEXT NOT NULL CHECK(json_type(body)='object'),
    UNIQUE(ticket,version)
) STRICT;
CREATE VIEW channel_holds AS
    SELECT product,qty FROM channel_stock WHERE qty>0
    UNION ALL SELECT product,qty FROM channel_orders WHERE state='Reservado';
DROP VIEW IF EXISTS inventory_holds;
CREATE VIEW inventory_holds AS
    SELECT product,qty,expires FROM pickup_holds
    UNION ALL SELECT product,qty,NULL FROM terminal_holds
    UNION ALL SELECT product,qty,NULL FROM channel_holds;
