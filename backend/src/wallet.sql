CREATE TABLE wallet_accounts (
    id INTEGER PRIMARY KEY,
    phone TEXT NOT NULL UNIQUE,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    pin_hash TEXT,
    revision INTEGER NOT NULL DEFAULT 0,
    CHECK ((pin_hash IS NULL) = (phone = '525512345678'))
) STRICT;

CREATE TABLE wallet_sessions (
    seq INTEGER PRIMARY KEY,
    digest BLOB NOT NULL UNIQUE,
    account INTEGER NOT NULL REFERENCES wallet_accounts(id),
    expires INTEGER NOT NULL
) STRICT;
CREATE INDEX wallet_sessions_account ON wallet_sessions(account, seq DESC);
CREATE INDEX wallet_sessions_expiry ON wallet_sessions(expires);

CREATE TABLE wallet_attempts (
    subject BLOB PRIMARY KEY,
    attempts INTEGER NOT NULL,
    expires INTEGER NOT NULL
) STRICT;

-- A merchant has a distinct pseudonym for each customer and branch.
CREATE TABLE wallet_scopes (
    scope TEXT PRIMARY KEY,
    account INTEGER NOT NULL REFERENCES wallet_accounts(id),
    merchant BLOB NOT NULL,
    legacy INTEGER NOT NULL CHECK(legacy IN (0, 1)),
    balance INTEGER NOT NULL DEFAULT 0 CHECK (balance BETWEEN -9007199254740991 AND 9007199254740991),
    UNIQUE (account, merchant, legacy),
    UNIQUE (account, scope)
) STRICT;

CREATE TABLE wallet_links (
    digest BLOB PRIMARY KEY,
    scope TEXT NOT NULL REFERENCES wallet_scopes(scope),
    issued INTEGER NOT NULL
) STRICT;
CREATE INDEX wallet_links_scope ON wallet_links(scope);

CREATE TABLE wallet_tickets (
    account INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    scope TEXT NOT NULL,
    ref TEXT NOT NULL UNIQUE,
    body TEXT NOT NULL CHECK(json_valid(body)),
    earned INTEGER NOT NULL CHECK(earned >= 0),
    PRIMARY KEY (account, revision),
    FOREIGN KEY (account, scope) REFERENCES wallet_scopes(account, scope)
) STRICT;

CREATE TABLE wallet_redemptions (
    account INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    link BLOB NOT NULL UNIQUE REFERENCES wallet_links(digest),
    scope TEXT NOT NULL,
    id TEXT NOT NULL,
    points INTEGER NOT NULL CHECK(points BETWEEN 1 AND 999999),
    product TEXT NOT NULL,
    shop TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (account, revision),
    UNIQUE (account, id),
    FOREIGN KEY (account, scope) REFERENCES wallet_scopes(account, scope)
) STRICT;
