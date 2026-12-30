-- The delegate is a different authenticated Wallet. A grant is not a payment instrument.
CREATE TABLE wallet_authorizations (
    id TEXT PRIMARY KEY,
    owner INTEGER NOT NULL,
    scope TEXT NOT NULL,
    buyer INTEGER NOT NULL REFERENCES wallet_accounts(id),
    label TEXT NOT NULL,
    shop TEXT NOT NULL,
    allowance INTEGER NOT NULL CHECK (allowance BETWEEN 1 AND 99999999999),
    points INTEGER NOT NULL CHECK (points BETWEEN 0 AND 999999),
    charged INTEGER NOT NULL DEFAULT 0 CHECK (charged BETWEEN 0 AND allowance),
    spent INTEGER NOT NULL DEFAULT 0 CHECK (spent BETWEEN 0 AND points),
    created INTEGER NOT NULL,
    expires INTEGER NOT NULL,
    accepted INTEGER,
    revoked INTEGER,
    CHECK (buyer <> owner),
    FOREIGN KEY (owner, scope) REFERENCES wallet_scopes(account, scope)
) STRICT;
CREATE INDEX wallet_authorizations_owner ON wallet_authorizations(owner, created DESC);
CREATE INDEX wallet_authorizations_buyer ON wallet_authorizations(buyer, created DESC);

-- Only digests of short-lived, single-use QR codes and their POS bindings are stored.
-- A used binding remains available for refunds after expiry or revocation.
CREATE TABLE wallet_passes (
    digest BLOB PRIMARY KEY,
    grant_id TEXT NOT NULL REFERENCES wallet_authorizations(id),
    kind TEXT NOT NULL CHECK (kind IN ('purchase', 'gift')),
    expires INTEGER NOT NULL,
    link BLOB UNIQUE REFERENCES wallet_links(digest),
    receipt TEXT UNIQUE,
    amount INTEGER,
    at INTEGER,
    CHECK ((at IS NULL) = (amount IS NULL) AND (at IS NULL) = (receipt IS NULL))
) STRICT;
CREATE INDEX wallet_passes_grant ON wallet_passes(grant_id, at DESC);
CREATE INDEX wallet_passes_expiry ON wallet_passes(expires) WHERE link IS NULL;

-- A basket reserves nothing. An authenticated checkout associates exactly one
-- order with that basket in the same transaction as the regular pickup hold.
CREATE TABLE wallet_baskets (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL REFERENCES stores(code),
    creator INTEGER REFERENCES wallet_accounts(id),
    source TEXT,
    shared INTEGER NOT NULL DEFAULT 0 CHECK (shared IN (0, 1)),
    items TEXT NOT NULL CHECK(json_valid(items)),
    created INTEGER NOT NULL,
    expires INTEGER NOT NULL,
    buyer INTEGER REFERENCES wallet_accounts(id),
    order_id TEXT,
    fingerprint BLOB,
    CHECK ((buyer IS NULL) = (order_id IS NULL)),
    UNIQUE (code, order_id)
) STRICT;
CREATE INDEX wallet_baskets_owner ON wallet_baskets(creator, source) WHERE buyer IS NULL;
CREATE INDEX wallet_baskets_checkout ON wallet_baskets(buyer, created DESC);
CREATE INDEX wallet_baskets_expiry ON wallet_baskets(expires) WHERE buyer IS NULL;
CREATE INDEX wallet_baskets_shop ON wallet_baskets(code) WHERE buyer IS NULL;
CREATE INDEX IF NOT EXISTS wallet_ticket_scopes ON wallet_tickets(scope,revision DESC);
