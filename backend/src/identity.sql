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

CREATE TABLE IF NOT EXISTS staff_totp (
    tenant TEXT NOT NULL, user_id TEXT NOT NULL, encrypted BLOB NOT NULL,
    enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), created INTEGER NOT NULL, last_step INTEGER NOT NULL,
    PRIMARY KEY(tenant,user_id),
    FOREIGN KEY(tenant,user_id) REFERENCES staff(tenant,id)
) STRICT;
CREATE TABLE IF NOT EXISTS security_attempts (
    tenant TEXT NOT NULL, user_id TEXT NOT NULL, started INTEGER NOT NULL, attempts INTEGER NOT NULL,
    PRIMARY KEY (tenant,user_id), FOREIGN KEY(tenant,user_id) REFERENCES staff(tenant,id)
) STRICT;

-- One emergency password reset per enrollment. Separate from the platform
-- owner's authenticator recovery codes, including for staff without TOTP.
CREATE TABLE IF NOT EXISTS staff_recovery_keys (
    tenant TEXT NOT NULL, user_id TEXT NOT NULL, digest BLOB NOT NULL CHECK(length(digest)=32),
    PRIMARY KEY (tenant,user_id), FOREIGN KEY(tenant,user_id) REFERENCES staff(tenant,id) ON DELETE CASCADE
) STRICT;
CREATE TRIGGER IF NOT EXISTS invalidate_staff_recovery_key
AFTER UPDATE OF hash, login, active ON staff
WHEN NEW.hash <> OLD.hash OR NEW.login <> OLD.login OR NEW.active=0
BEGIN
    DELETE FROM staff_recovery_keys WHERE tenant=OLD.tenant AND user_id=OLD.id;
END;

CREATE TABLE IF NOT EXISTS business_profiles (
    tenant TEXT NOT NULL, branch TEXT NOT NULL, business_name TEXT NOT NULL, address TEXT NOT NULL,
    latitude REAL, longitude REAL, consent_at INTEGER, version INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (tenant,branch), FOREIGN KEY(tenant,branch) REFERENCES branches(tenant,id),
    CHECK ((latitude IS NULL AND longitude IS NULL AND consent_at IS NULL) OR
    (latitude IS NOT NULL AND longitude IS NOT NULL AND latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180 AND consent_at IS NOT NULL))
) STRICT;

-- A private address or a GPS permission never implies participation in analytics.
CREATE TABLE IF NOT EXISTS business_map_consent (
    tenant TEXT NOT NULL, branch TEXT NOT NULL,
    state_code TEXT NOT NULL CHECK(state_code GLOB '[0-9][0-9]' AND state_code BETWEEN '01' AND '32'),
    consent_at INTEGER NOT NULL, notice_url TEXT NOT NULL, controller TEXT NOT NULL,
    PRIMARY KEY (tenant,branch),
    FOREIGN KEY (tenant,branch) REFERENCES business_profiles(tenant,branch) ON DELETE CASCADE
) STRICT;
