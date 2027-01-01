-- Upgrade only the derived catalog. The existing consent records and every
-- merchant's products stay intact. The queue exists only for active proposals.
DROP TRIGGER IF EXISTS global_catalog_added;
DROP TRIGGER IF EXISTS global_catalog_removed;
DROP VIEW IF EXISTS global_catalog_consensus;
DROP TRIGGER IF EXISTS global_catalog_rebuild;
DROP TRIGGER IF EXISTS global_catalog_withdraw;

CREATE TABLE IF NOT EXISTS global_catalog_queue (
    gtin TEXT PRIMARY KEY,
    version TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','conflict','published','rejected')),
    businesses INTEGER NOT NULL,
    product INTEGER NOT NULL,
    name_key TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS global_catalog_status ON global_catalog_queue(status,gtin);

CREATE TABLE IF NOT EXISTS global_catalog_decisions (
    gtin TEXT PRIMARY KEY,
    action TEXT NOT NULL CHECK(action IN ('approve','correct','reject')),
    name TEXT,
    category TEXT,
    name_key TEXT,
    actor TEXT NOT NULL,
    at INTEGER NOT NULL,
    reason TEXT NOT NULL,
    CHECK ((action='reject' AND name IS NULL AND category IS NULL AND name_key IS NULL)
        OR (action<>'reject' AND name IS NOT NULL AND category IS NOT NULL AND name_key IS NOT NULL))
) STRICT;

-- The reviewer can resolve a disagreement only for the normalized variants
-- present at that revision. This stores no shop or employee identifiers.
CREATE TABLE IF NOT EXISTS global_catalog_basis (
    gtin TEXT NOT NULL REFERENCES global_catalog_decisions(gtin) ON DELETE CASCADE,
    name_key TEXT NOT NULL,
    category_key TEXT NOT NULL,
    PRIMARY KEY(gtin,name_key,category_key)
) STRICT;

-- One original label per explicitly shared product. Corrections may change the
-- last applied name, never the source of a vote. Rows are removed with consent.
CREATE TABLE global_catalog_labels (
    product INTEGER PRIMARY KEY REFERENCES global_catalog_votes(product) ON DELETE CASCADE,
    tenant TEXT NOT NULL,
    branch TEXT NOT NULL,
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    applied TEXT,
    deferred INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX global_catalog_deferred ON global_catalog_labels(tenant,branch) WHERE deferred=1;
CREATE INDEX global_catalog_gtin_products ON global_catalog_votes(gtin,product);

-- A pre-migration decision did not authorize an inventory change. Only a new
-- review can create a propagation rule. Superseding it cancels the rule.
CREATE TABLE global_catalog_propagation (
    gtin TEXT PRIMARY KEY REFERENCES global_catalog_decisions(gtin) ON DELETE CASCADE,
    source_name TEXT,
    category_key TEXT NOT NULL,
    published_once INTEGER NOT NULL DEFAULT 0
) STRICT;

INSERT INTO global_catalog_labels(product,tenant,branch,code,name,category)
    SELECT p.id,p.tenant,p.branch,p.code,p.name,p.category
    FROM global_catalog_votes v JOIN pos_products p ON p.id=v.product AND p.tenant=v.tenant;

-- Only the precise system write, pre-authorized in the same transaction by
-- setting applied, may change a label without withdrawing the original vote.
CREATE TRIGGER global_catalog_withdraw
AFTER UPDATE OF code,name,category,archived,unit,tenant,branch ON pos_products
WHEN NEW.code<>OLD.code OR NEW.category<>OLD.category OR NEW.tenant<>OLD.tenant
     OR NEW.branch<>OLD.branch OR NEW.archived<>0 OR NEW.unit IS NOT NULL
     OR (NEW.name<>OLD.name AND NOT EXISTS (
           SELECT 1 FROM global_catalog_labels
           WHERE product=OLD.id AND tenant=OLD.tenant AND branch=OLD.branch AND applied=NEW.name))
BEGIN
    DELETE FROM global_catalog_votes WHERE product=OLD.id;
END;

-- One refresh path, including withdrawals initiated by older POS commands.
-- It is always invoked in the transaction changing the votes or decision.
CREATE VIEW IF NOT EXISTS global_catalog_refresh AS SELECT gtin FROM global_catalog_queue;
CREATE TRIGGER global_catalog_rebuild INSTEAD OF INSERT ON global_catalog_refresh
BEGIN
    DELETE FROM global_catalog_decisions WHERE gtin=NEW.gtin AND action<>'reject'
        AND (
          EXISTS (SELECT name_key,category_key FROM global_catalog_votes WHERE gtin=NEW.gtin
                  EXCEPT SELECT name_key,category_key FROM global_catalog_basis WHERE gtin=NEW.gtin
                  -- After publication a merchant can contribute the approved
                  -- label directly. This is an allowed variant, not a vote.
                  EXCEPT SELECT d.name_key,x.category_key FROM global_catalog_decisions d
                      JOIN global_catalog_propagation x USING(gtin)
                      WHERE d.gtin=NEW.gtin AND x.published_once=1)
          OR EXISTS (SELECT name_key,category_key FROM global_catalog_basis WHERE gtin=NEW.gtin
                     EXCEPT SELECT name_key,category_key FROM global_catalog_votes WHERE gtin=NEW.gtin)
          OR (action='approve' AND NOT EXISTS (
              SELECT 1 FROM global_catalog_votes v JOIN global_catalog_labels p ON p.product=v.product
              WHERE v.gtin=NEW.gtin AND p.name=global_catalog_decisions.name AND p.category=global_catalog_decisions.category))
        );
    DELETE FROM global_catalog_queue WHERE gtin=NEW.gtin;
    INSERT INTO global_catalog_queue(gtin,version,status,businesses,product,name_key)
    SELECT v.gtin,lower(hex(randomblob(16))),
           CASE WHEN d.action='reject' THEN 'rejected'
                WHEN count(*)<2 THEN 'pending'
                WHEN d.action IS NOT NULL THEN 'published'
                WHEN min(v.name_key)<>max(v.name_key)
                  OR min(v.category_key)<>max(v.category_key) THEN 'conflict'
                ELSE 'published' END,
           count(*),min(v.product),coalesce(d.name_key,min(v.name_key))
    FROM global_catalog_votes v LEFT JOIN global_catalog_decisions d USING(gtin)
    WHERE v.gtin=NEW.gtin GROUP BY v.gtin;

    DELETE FROM global_catalog WHERE gtin=NEW.gtin;
    INSERT INTO global_catalog(gtin,product,name_key,same_category)
        SELECT gtin,product,name_key,1 FROM global_catalog_queue
        WHERE gtin=NEW.gtin AND status='published';
    UPDATE global_catalog_propagation SET published_once=1
        WHERE gtin=NEW.gtin AND published_once=0 AND EXISTS (
            SELECT 1 FROM global_catalog WHERE gtin=NEW.gtin);
END;

CREATE TRIGGER global_catalog_added AFTER INSERT ON global_catalog_votes
BEGIN
    INSERT INTO global_catalog_labels(product,tenant,branch,code,name,category)
        SELECT id,tenant,branch,code,name,category FROM pos_products
        WHERE id=NEW.product AND tenant=NEW.tenant AND unit IS NULL AND archived=0;
    INSERT INTO global_catalog_refresh VALUES (NEW.gtin);
END;
CREATE TRIGGER global_catalog_removed AFTER DELETE ON global_catalog_votes
BEGIN
    INSERT INTO global_catalog_refresh VALUES (OLD.gtin);
END;

-- Initialize pre-moderation votes, preserving existing decisions and revisions.
INSERT INTO global_catalog_refresh SELECT DISTINCT v.gtin FROM global_catalog_votes v
    WHERE NOT EXISTS (SELECT 1 FROM global_catalog_queue q WHERE q.gtin=v.gtin);
