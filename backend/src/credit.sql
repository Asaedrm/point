-- Account IDs are local identifiers, never bearer credentials. No phone,
-- contact details or Wallet login secrets belong in a sale or its snapshots.
CREATE TABLE credit_settings (
    tenant TEXT NOT NULL, branch TEXT NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
    PRIMARY KEY(tenant,branch),
    FOREIGN KEY(tenant,branch) REFERENCES branches(tenant,id)
) STRICT, WITHOUT ROWID;
CREATE TABLE credit_accounts (
    id INTEGER PRIMARY KEY,
    tenant TEXT NOT NULL, branch TEXT NOT NULL,
    name TEXT NOT NULL,
    limit_cents INTEGER NOT NULL CHECK(limit_cents BETWEEN 1 AND 99999999999),
    blocked INTEGER NOT NULL DEFAULT 0 CHECK(blocked IN (0,1)),
    balance INTEGER NOT NULL DEFAULT 0 CHECK(balance BETWEEN 0 AND 99999999999),
    version INTEGER NOT NULL DEFAULT 1,
    wallet INTEGER REFERENCES wallet_accounts(id),
    invite BLOB, expires INTEGER,
    CHECK((invite IS NULL AND expires IS NULL) OR
          (wallet IS NULL AND invite IS NOT NULL AND length(invite)=32 AND expires IS NOT NULL)),
    FOREIGN KEY(tenant,branch) REFERENCES branches(tenant,id)
) STRICT;
CREATE UNIQUE INDEX credit_wallet_branch ON credit_accounts(tenant,branch,wallet);
CREATE UNIQUE INDEX credit_invite ON credit_accounts(invite) WHERE invite IS NOT NULL;
CREATE INDEX credit_buyer ON credit_accounts(wallet,id) WHERE wallet IS NOT NULL;
CREATE TABLE credit_debts (
    -- Positive keys are actual tickets. Each account can carry exactly one
    -- imported balance, keyed by -account, without creating a fictitious sale.
    ticket INTEGER PRIMARY KEY CHECK(ticket>0 OR ticket=-account),
    sale INTEGER GENERATED ALWAYS AS (CASE WHEN ticket>0 THEN ticket END) VIRTUAL REFERENCES pos_sales(id),
    account INTEGER NOT NULL REFERENCES credit_accounts(id),
    due TEXT NOT NULL,
    original INTEGER NOT NULL CHECK(original>0),
    outstanding INTEGER NOT NULL CHECK(outstanding BETWEEN 0 AND original),
    waived INTEGER NOT NULL DEFAULT 0 CHECK(waived BETWEEN 0 AND original-outstanding)
) STRICT;
CREATE INDEX credit_due ON credit_debts(account,due,ticket);
CREATE INDEX credit_ticket ON credit_debts(account,ticket);
CREATE TABLE credit_events (
    id INTEGER PRIMARY KEY,
    account INTEGER NOT NULL REFERENCES credit_accounts(id),
    ticket INTEGER NOT NULL REFERENCES credit_debts(ticket),
    at INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('Cargo','Abono','Devolución','Ajuste','Reverso','Plazo','Apertura')),
    amount INTEGER NOT NULL, balance INTEGER NOT NULL CHECK(balance>=0),
    box TEXT NOT NULL, actor TEXT NOT NULL, note TEXT NOT NULL,
    shift_id TEXT,
    reverses INTEGER UNIQUE REFERENCES credit_events(id)
) STRICT;
CREATE INDEX credit_history ON credit_events(account,id);
CREATE INDEX credit_allocation ON credit_events(ticket);
CREATE INDEX credit_recent ON credit_events(account,at);
CREATE INDEX credit_paid ON credit_events(account,id) WHERE kind='Abono';
CREATE UNIQUE INDEX credit_opening ON credit_events(account) WHERE kind='Apertura';
-- Advance the standard Wallet live cursor without copying private ledger
-- entries into the normal loyalty balance or the offline ticket cache.
CREATE TRIGGER credit_wallet_change AFTER UPDATE OF version ON credit_accounts
WHEN OLD.wallet IS NOT NULL OR NEW.wallet IS NOT NULL
BEGIN
    UPDATE wallet_accounts SET revision=revision+1 WHERE id IN (OLD.wallet,NEW.wallet);
END;
PRAGMA user_version=7;
