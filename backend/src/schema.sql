CREATE TABLE stores (
    code TEXT PRIMARY KEY,
    merchant BLOB UNIQUE NOT NULL,
    catalog TEXT NOT NULL CHECK (json_valid(catalog))
) STRICT;

CREATE TABLE orders (
    seq INTEGER PRIMARY KEY,
    code TEXT NOT NULL REFERENCES stores(code),
    body TEXT NOT NULL,
    fingerprint BLOB NOT NULL,
    bytes INTEGER GENERATED ALWAYS AS (length(CAST(body AS BLOB))) STORED NOT NULL,
    id TEXT GENERATED ALWAYS AS (json_extract(body, '$.id')) STORED NOT NULL,
    status TEXT GENERATED ALWAYS AS (json_extract(body, '$.status')) STORED NOT NULL
        CHECK (status IN ('Nuevo', 'En preparación', 'Listo', 'Entregado', 'Cancelado')),
    UNIQUE (code, id)
) STRICT;

CREATE INDEX pending_orders ON orders(code, seq DESC, bytes)
    WHERE status NOT IN ('Entregado', 'Cancelado');
