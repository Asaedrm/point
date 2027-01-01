-- New, voluntary contributions only. Never backfill from a merchant's inventory.
CREATE TABLE IF NOT EXISTS global_catalog_votes (
    gtin TEXT NOT NULL,
    tenant TEXT NOT NULL,
    product INTEGER NOT NULL UNIQUE REFERENCES pos_products(id) ON DELETE CASCADE,
    name_key TEXT NOT NULL,
    category_key TEXT NOT NULL,
    PRIMARY KEY(gtin,tenant)
) STRICT;

-- One vote per business, regardless of how many branches carry the item.
-- Disagreement about the variant suppresses it. A business-specific category
-- is never used unless independently corroborated by the other contributors.
CREATE VIEW IF NOT EXISTS global_catalog_consensus AS
    SELECT gtin, min(product) AS product, min(name_key) AS name_key,
           min(category_key) = max(category_key) AS same_category
    FROM global_catalog_votes
    GROUP BY gtin
    HAVING count(*) >= 2 AND min(name_key) = max(name_key);

-- Materialize only the search keys and representative product IDs. Reads
-- need not group the full set of contributions or scan private inventories.
CREATE TABLE IF NOT EXISTS global_catalog (
    gtin TEXT PRIMARY KEY,
    product INTEGER NOT NULL,
    name_key TEXT NOT NULL,
    same_category INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS global_catalog_names ON global_catalog(name_key,gtin);

CREATE TRIGGER IF NOT EXISTS global_catalog_added AFTER INSERT ON global_catalog_votes
BEGIN
    DELETE FROM global_catalog WHERE gtin=NEW.gtin;
    INSERT INTO global_catalog SELECT * FROM global_catalog_consensus WHERE gtin=NEW.gtin;
END;

CREATE TRIGGER IF NOT EXISTS global_catalog_removed AFTER DELETE ON global_catalog_votes
BEGIN
    DELETE FROM global_catalog WHERE gtin=OLD.gtin;
    INSERT INTO global_catalog SELECT * FROM global_catalog_consensus WHERE gtin=OLD.gtin;
END;

-- The original opt-in applies to this particular label only. A later edit
-- withdraws it rather than silently publishing new text from an inventory.
CREATE TRIGGER IF NOT EXISTS global_catalog_withdraw
AFTER UPDATE OF code,name,category,archived,unit ON pos_products
WHEN NEW.code<>OLD.code OR NEW.name<>OLD.name OR NEW.category<>OLD.category
     OR NEW.archived<>0 OR NEW.unit IS NOT NULL
BEGIN
    DELETE FROM global_catalog_votes WHERE product=OLD.id;
END;
