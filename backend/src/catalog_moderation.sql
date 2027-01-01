-- Upgrade only the derived catalog. The existing consent records and every
-- merchant's products stay intact. The queue exists only for active proposals.
DROP TRIGGER IF EXISTS global_catalog_added;
DROP TRIGGER IF EXISTS global_catalog_removed;
DROP VIEW IF EXISTS global_catalog_consensus;

CREATE TABLE global_catalog_queue (
    gtin TEXT PRIMARY KEY,
    version TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','conflict','published','rejected')),
    businesses INTEGER NOT NULL,
    product INTEGER NOT NULL,
    name_key TEXT NOT NULL
) STRICT;
CREATE INDEX global_catalog_status ON global_catalog_queue(status,gtin);

CREATE TABLE global_catalog_decisions (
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
CREATE TABLE global_catalog_basis (
    gtin TEXT NOT NULL REFERENCES global_catalog_decisions(gtin) ON DELETE CASCADE,
    name_key TEXT NOT NULL,
    category_key TEXT NOT NULL,
    PRIMARY KEY(gtin,name_key,category_key)
) STRICT;

-- One refresh path, including withdrawals initiated by older POS commands.
-- It is always invoked in the transaction changing the votes or decision.
CREATE VIEW global_catalog_refresh AS SELECT gtin FROM global_catalog_queue;
CREATE TRIGGER global_catalog_rebuild INSTEAD OF INSERT ON global_catalog_refresh
BEGIN
    DELETE FROM global_catalog_decisions WHERE gtin=NEW.gtin AND action<>'reject'
        AND (
          EXISTS (SELECT name_key,category_key FROM global_catalog_votes WHERE gtin=NEW.gtin
                  EXCEPT SELECT name_key,category_key FROM global_catalog_basis WHERE gtin=NEW.gtin)
          OR EXISTS (SELECT name_key,category_key FROM global_catalog_basis WHERE gtin=NEW.gtin
                     EXCEPT SELECT name_key,category_key FROM global_catalog_votes WHERE gtin=NEW.gtin)
          OR (action='approve' AND NOT EXISTS (
              SELECT 1 FROM global_catalog_votes v JOIN pos_products p ON p.id=v.product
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
END;

CREATE TRIGGER global_catalog_added AFTER INSERT ON global_catalog_votes
BEGIN
    INSERT INTO global_catalog_refresh VALUES (NEW.gtin);
END;
CREATE TRIGGER global_catalog_removed AFTER DELETE ON global_catalog_votes
BEGIN
    INSERT INTO global_catalog_refresh VALUES (OLD.gtin);
END;

-- Re-evaluate all *voluntary* votes once, including formerly hidden conflicts.
INSERT INTO global_catalog_refresh SELECT DISTINCT gtin FROM global_catalog_votes;
