-- New, voluntary contributions only. Never backfill from a merchant's inventory.
CREATE TABLE IF NOT EXISTS global_catalog_votes (
    gtin TEXT NOT NULL,
    tenant TEXT NOT NULL,
    product INTEGER NOT NULL UNIQUE REFERENCES pos_products(id) ON DELETE CASCADE,
    name_key TEXT NOT NULL,
    category_key TEXT NOT NULL,
    PRIMARY KEY(gtin,tenant)
) STRICT;

-- Materialize only the search keys and representative product IDs. Reads
-- need not group the full set of contributions or scan private inventories.
CREATE TABLE IF NOT EXISTS global_catalog (
    gtin TEXT PRIMARY KEY,
    product INTEGER NOT NULL,
    name_key TEXT NOT NULL,
    same_category INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS global_catalog_names ON global_catalog(name_key,gtin);

-- The original opt-in applies to this particular label only. A later edit
-- withdraws it rather than silently publishing new text from an inventory.
CREATE TRIGGER IF NOT EXISTS global_catalog_withdraw
AFTER UPDATE OF code,name,category,archived,unit ON pos_products
WHEN NEW.code<>OLD.code OR NEW.name<>OLD.name OR NEW.category<>OLD.category
     OR NEW.archived<>0 OR NEW.unit IS NOT NULL
BEGIN
    DELETE FROM global_catalog_votes WHERE product=OLD.id;
END;
