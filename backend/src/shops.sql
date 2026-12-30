-- Publish a hostname only after an explicit management action. Manual orders
-- also create branch_publications; those must not allocate public hostnames.
CREATE TABLE IF NOT EXISTS shop_domains (
    code TEXT PRIMARY KEY REFERENCES branch_publications(code),
    slug TEXT UNIQUE NOT NULL CHECK(length(slug) BETWEEN 3 AND 57)
) STRICT;

-- Keep the current DNS label in the original table for older readers.
-- Every label ever issued belongs to one public branch code. There is no
-- automatic deletion or transfer when a shop closes or its plan expires.
CREATE TABLE IF NOT EXISTS shop_aliases (
    slug TEXT PRIMARY KEY,
    code TEXT NOT NULL REFERENCES branch_publications(code),
    created INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS shop_aliases_code ON shop_aliases(code,created);
INSERT OR IGNORE INTO shop_aliases SELECT slug,code,0 FROM shop_domains;
CREATE TRIGGER IF NOT EXISTS shop_claim_guard BEFORE INSERT ON shop_domains
WHEN EXISTS(SELECT 1 FROM shop_aliases WHERE slug=NEW.slug AND code<>NEW.code)
BEGIN
    SELECT RAISE(ABORT,'alias owner');
END;
CREATE TRIGGER IF NOT EXISTS shop_rename_guard BEFORE UPDATE ON shop_domains
WHEN NEW.code<>OLD.code OR NOT EXISTS(
    SELECT 1 FROM shop_aliases WHERE slug=NEW.slug AND code=OLD.code)
BEGIN
    SELECT RAISE(ABORT,'alias owner');
END;
CREATE TRIGGER IF NOT EXISTS shop_claim AFTER INSERT ON shop_domains
BEGIN
    INSERT INTO shop_aliases(slug,code,created) VALUES(NEW.slug,NEW.code,0);
END;
CREATE TABLE IF NOT EXISTS shop_reserved (
    slug TEXT PRIMARY KEY,
    created INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS shop_profiles (
    code TEXT PRIMARY KEY REFERENCES branch_publications(code),
    published INTEGER NOT NULL DEFAULT 0 CHECK(published IN (0,1)),
    suspended INTEGER NOT NULL DEFAULT 0 CHECK(suspended IN (0,1)),
    version INTEGER NOT NULL DEFAULT 0,
    renamed_at INTEGER,
    profile TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(profile)),
    bytes INTEGER GENERATED ALWAYS AS (length(CAST(profile AS BLOB))) STORED
) STRICT;
-- Previous versions assigned a domain only when /publish was called.
-- Manual counter orders also have a code but must not go live on upgrade.
INSERT OR IGNORE INTO shop_profiles(code,published) SELECT code,1 FROM shop_domains;
CREATE INDEX IF NOT EXISTS shop_admin_changes ON audit_log(seq DESC)
    WHERE action='shop.manage';

-- UTC-day counters contain no IP, session, browser, order or customer IDs.
CREATE TABLE IF NOT EXISTS shop_daily (
    code TEXT NOT NULL REFERENCES branch_publications(code),
    day INTEGER NOT NULL,
    visits INTEGER NOT NULL DEFAULT 0,
    orders INTEGER NOT NULL DEFAULT 0,
    completed INTEGER NOT NULL DEFAULT 0,
    sales INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(code,day)
) WITHOUT ROWID, STRICT;
CREATE TABLE IF NOT EXISTS shop_product_views (
    code TEXT NOT NULL REFERENCES branch_publications(code),
    day INTEGER NOT NULL,
    product INTEGER NOT NULL,
    views INTEGER NOT NULL,
    PRIMARY KEY(code,day,product)
) WITHOUT ROWID, STRICT;
CREATE INDEX IF NOT EXISTS shop_daily_retention ON shop_daily(day);
CREATE INDEX IF NOT EXISTS shop_views_retention ON shop_product_views(day);
CREATE TRIGGER IF NOT EXISTS shop_daily_clean AFTER INSERT ON shop_daily
BEGIN
    DELETE FROM shop_daily WHERE day < NEW.day-179;
    DELETE FROM shop_product_views WHERE day < NEW.day-179;
END;
CREATE TRIGGER IF NOT EXISTS shop_online_order AFTER INSERT ON orders
WHEN NEW.body->>'channel'='Tienda en línea'
    AND EXISTS(SELECT 1 FROM branch_publications WHERE code=NEW.code)
BEGIN
    INSERT INTO shop_daily(code,day,orders) VALUES(NEW.code,(NEW.body->>'at')/86400000,1)
    ON CONFLICT(code,day) DO UPDATE SET orders=orders+1;
END;
-- Completion belongs to the original order's cohort. It rolls back together
-- with the sale if checkout, stock verification or scanner checks fail.
CREATE TRIGGER IF NOT EXISTS shop_online_delivery AFTER UPDATE OF body ON orders
WHEN OLD.status<>'Entregado' AND NEW.status='Entregado'
    AND NEW.body->>'channel'='Tienda en línea'
BEGIN
    UPDATE shop_daily SET completed=completed+1,
        sales=sales+(SELECT sum((value->>'price')*(value->>'qty')) FROM json_each(NEW.body,'$.lines'))
    WHERE code=NEW.code AND day=(NEW.body->>'at')/86400000;
END;

-- Preserve all products the owner already allowed, including sold-out items.
-- Future additions should await explicit selection before appearing online.
UPDATE branch_settings AS s
SET settings=json_set(settings,'$.visible',json((
    SELECT json_group_array(id) FROM pos_products
    WHERE tenant=s.tenant AND branch=s.branch AND code<>'' AND unit IS NULL
      AND id NOT IN (SELECT value FROM json_each(s.settings,'$.hidden')))))
WHERE json_type(settings,'$.visible') IS NULL AND
    (settings->>'open' OR EXISTS(SELECT 1 FROM branch_publications b
      WHERE b.tenant=s.tenant AND b.branch=s.branch));

-- Pending requests hold online availability for 15 minutes. Once a member
-- of staff accepts, the hold also protects the units at checkout until close.
CREATE TABLE IF NOT EXISTS pickup_holds (
    code TEXT NOT NULL,
    order_id TEXT NOT NULL,
    product INTEGER NOT NULL REFERENCES pos_products(id),
    qty INTEGER NOT NULL CHECK(qty > 0),
    expires INTEGER,
    PRIMARY KEY(code,order_id,product),
    FOREIGN KEY(code,order_id) REFERENCES orders(code,id)
) STRICT;
CREATE INDEX IF NOT EXISTS pickup_by_product ON pickup_holds(product,expires,qty);
-- Protect previously accepted requests when upgrading a staging database.
-- The pending_orders index excludes all historical deliveries and cancellations.
INSERT OR IGNORE INTO pickup_holds(code,order_id,product,qty,expires)
SELECT o.code,o.id,l.value->>'id',l.value->>'qty',NULL
FROM orders o JOIN branch_publications b ON b.code=o.code, json_each(o.body,'$.lines') l
JOIN pos_products p ON p.id=l.value->>'id' AND p.tenant=b.tenant AND p.branch=b.branch
WHERE o.status NOT IN ('Entregado','Cancelado') AND o.status IN ('En preparación','Listo')
  AND o.body->>'channel'='Tienda en línea';
CREATE TRIGGER IF NOT EXISTS pickup_close AFTER UPDATE OF body ON orders
WHEN NEW.status IN ('Entregado','Cancelado')
BEGIN
    DELETE FROM pickup_holds WHERE code=NEW.code AND order_id=NEW.id;
END;

-- A Point attempt may outlive the gateway. Derive holds from its journal so
-- rollback, rejection and settlement cannot leave a second ledger out of sync.
-- Pending inventory has a time limit. The payment attempt itself never expires
-- into permission to charge again. Approved units await the actual receipt.
CREATE VIEW IF NOT EXISTS terminal_holds AS
SELECT p.id AS product, l.value->>'qty' AS qty, a.actor, a.tenant, a.branch
FROM pos_products p JOIN mp_attempts a ON a.tenant=p.tenant AND a.branch=p.branch,
     json_each(a.lines) l
WHERE a.state IN ('pending','approved')
  AND (a.state='approved' OR a.created>unixepoch('subsec')*1000-900000
       OR EXISTS(SELECT 1 FROM mp_point_events e WHERE e.provider_id=a.provider_id
                 AND e.tenant=a.tenant AND e.state='approved'))
  AND p.id=l.value->>'id';

CREATE VIEW IF NOT EXISTS inventory_holds AS
SELECT product,qty,expires FROM pickup_holds
UNION ALL
SELECT product,qty,NULL FROM terminal_holds;
