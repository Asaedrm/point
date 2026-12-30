-- External payments are manually checked deposits. This ledger never moves funds.
CREATE TABLE deposit_batches (
    id INTEGER PRIMARY KEY, tenant TEXT NOT NULL, branch TEXT NOT NULL, actor TEXT NOT NULL, at INTEGER NOT NULL,
    count INTEGER NOT NULL CHECK(count BETWEEN 1 AND 500), total INTEGER NOT NULL CHECK(total>0),
    FOREIGN KEY(tenant,branch) REFERENCES branches(tenant,id)
) STRICT;
CREATE TABLE deposits (
    id INTEGER PRIMARY KEY, tenant TEXT NOT NULL, branch TEXT NOT NULL,
    ticket INTEGER UNIQUE NOT NULL REFERENCES pos_sales(id),
    method TEXT NOT NULL CHECK(method IN ('Transferencia','Tarjeta')),
    reference TEXT COLLATE NOCASE NOT NULL, amount INTEGER NOT NULL CHECK(amount>0),
    batch INTEGER REFERENCES deposit_batches(id),
    UNIQUE(tenant,reference)
) STRICT;
CREATE INDEX deposits_pending ON deposits(tenant,branch,batch,id);

CREATE TABLE credit_contact (
    account INTEGER PRIMARY KEY REFERENCES credit_accounts(id),
    consent INTEGER NOT NULL CHECK(consent IN (0,1)),
    start_hour INTEGER NOT NULL CHECK(start_hour BETWEEN 0 AND 23),
    end_hour INTEGER NOT NULL CHECK(end_hour BETWEEN start_hour+1 AND 24),
    actor TEXT NOT NULL, changed INTEGER NOT NULL
) STRICT;
CREATE TABLE credit_notices (
    id INTEGER PRIMARY KEY, account INTEGER NOT NULL REFERENCES credit_accounts(id),
    actor TEXT NOT NULL, at INTEGER NOT NULL, day TEXT NOT NULL, balance INTEGER NOT NULL CHECK(balance>0),
    UNIQUE(account,day)
) STRICT;
CREATE TABLE credit_cases (
    id INTEGER PRIMARY KEY, account INTEGER NOT NULL REFERENCES credit_accounts(id),
    ticket INTEGER NOT NULL REFERENCES credit_debts(ticket), at INTEGER NOT NULL,
    wallet INTEGER REFERENCES wallet_accounts(id), opened_by TEXT, question TEXT NOT NULL,
    answer TEXT, closed_at INTEGER, closed_by TEXT,
    CHECK((answer IS NULL)=(closed_at IS NULL) AND (answer IS NULL)=(closed_by IS NULL))
) STRICT;
CREATE UNIQUE INDEX credit_case_open ON credit_cases(account,ticket) WHERE closed_at IS NULL;
CREATE INDEX credit_case_list ON credit_cases(account,id);
CREATE TRIGGER credit_detach_contact AFTER UPDATE OF wallet ON credit_accounts
    WHEN OLD.wallet IS NOT NULL AND NEW.wallet IS NOT OLD.wallet
BEGIN
    UPDATE credit_contact SET consent=0,actor='unlink',changed=CAST(unixepoch('subsec')*1000 AS INTEGER)
    WHERE account=NEW.id;
END;

-- Expiry stops further offline issuance. Never return the remaining amount to
-- the online balance until the originating device reconciles its queue.
CREATE TABLE credit_reservations (
    id INTEGER PRIMARY KEY, tenant TEXT NOT NULL, branch TEXT NOT NULL,
    account INTEGER NOT NULL REFERENCES credit_accounts(id),
    device BLOB NOT NULL CHECK(length(device)=32), actor TEXT NOT NULL,
    box TEXT NOT NULL, shift_id TEXT NOT NULL,
    amount INTEGER NOT NULL CHECK(amount>0), remaining INTEGER NOT NULL CHECK(remaining BETWEEN 0 AND amount),
    created INTEGER NOT NULL, expires INTEGER NOT NULL CHECK(expires>created), due TEXT NOT NULL,
    next INTEGER NOT NULL DEFAULT 1 CHECK(next>0), closed INTEGER,
    FOREIGN KEY(tenant,branch,shift_id) REFERENCES pos_shifts(tenant,branch,shift_id)
) STRICT;
CREATE UNIQUE INDEX credit_one_reservation ON credit_reservations(account) WHERE closed IS NULL;
CREATE INDEX credit_devices ON credit_reservations(tenant,branch) WHERE closed IS NULL;
CREATE TABLE credit_consumptions (
    reservation INTEGER NOT NULL REFERENCES credit_reservations(id),
    seq INTEGER NOT NULL CHECK(seq>0), issued INTEGER NOT NULL,
    ticket INTEGER NOT NULL UNIQUE REFERENCES credit_debts(ticket),
    PRIMARY KEY(reservation,seq)
) STRICT, WITHOUT ROWID;
PRAGMA user_version=9;
