-- Use separate realms so a buyer and an employee can use the same contacts.
CREATE TABLE IF NOT EXISTS verified_contacts (
    realm TEXT NOT NULL,
    principal TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT NOT NULL,
    verified_at INTEGER NOT NULL,
    PRIMARY KEY (realm, principal),
    UNIQUE (realm, email),
    UNIQUE (realm, phone)
) STRICT;

CREATE TABLE IF NOT EXISTS social_logins (
    realm TEXT NOT NULL,
    principal TEXT NOT NULL,
    provider TEXT NOT NULL CHECK(provider IN ('google','apple')),
    subject TEXT NOT NULL,
    PRIMARY KEY (realm, principal, provider),
    UNIQUE(realm, provider, subject),
    FOREIGN KEY(realm,principal) REFERENCES verified_contacts(realm,principal) ON DELETE CASCADE
) STRICT;

CREATE TABLE IF NOT EXISTS wallet_passkeys (
    credential TEXT PRIMARY KEY,
    account INTEGER NOT NULL REFERENCES wallet_accounts(id),
    handle TEXT NOT NULL,
    public_key TEXT NOT NULL,
    counter INTEGER NOT NULL CHECK(counter >= 0),
    created INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS wallet_passkey_owner ON wallet_passkeys(account);
