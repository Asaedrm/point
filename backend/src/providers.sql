-- The ticket and provider ledgers are independent. An accepted service is
-- collected exactly once and never changes SKU revenue, profit or inventory.
CREATE TABLE provider_jobs (
 id INTEGER PRIMARY KEY,
 tenant TEXT NOT NULL, branch TEXT NOT NULL, actor TEXT NOT NULL,
 mode TEXT NOT NULL CHECK(mode IN ('test','socket-test')),
 action TEXT NOT NULL CHECK(action IN ('fund','topup','bill','invoice','installment','refund','cancel')),
 request_key TEXT NOT NULL,
 digest BLOB NOT NULL CHECK(length(digest)=32),
 operation TEXT NOT NULL UNIQUE,
 subject TEXT NOT NULL,
 ticket INTEGER REFERENCES pos_sales(id),
 parent INTEGER REFERENCES provider_jobs(id),
 cancelled_by INTEGER UNIQUE REFERENCES provider_jobs(id),
 at INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('pending','accepted','rejected')),
 amount INTEGER NOT NULL CHECK(amount>0),
 debit INTEGER NOT NULL DEFAULT 0 CHECK(debit>=0),
 fee INTEGER NOT NULL DEFAULT 0 CHECK(fee>=0),
 cash INTEGER NOT NULL DEFAULT 0 CHECK(cash>=0),
 movement INTEGER UNIQUE REFERENCES counter_moves(id),
 label TEXT NOT NULL, folio TEXT,
 scenario TEXT NOT NULL CHECK(scenario IN ('ok','pending','rejected')),
 xml TEXT,
 CHECK((action IN ('invoice','installment','refund','cancel'))=(ticket IS NOT NULL)),
 CHECK((action IN ('installment','refund','cancel'))=(parent IS NOT NULL)),
 CHECK((action IN ('topup','bill'))=(cash>0 AND debit>0)),
 CHECK(movement IS NULL OR (state='accepted' AND cash>0)),
 CHECK((state='accepted')=(folio IS NOT NULL)),
 CHECK(cancelled_by IS NULL OR (state='accepted' AND ticket IS NOT NULL AND action<>'cancel')),
 UNIQUE(tenant,branch,actor,request_key),
 UNIQUE(tenant,mode,folio),
 FOREIGN KEY(tenant,branch) REFERENCES branches(tenant,id)
) STRICT;
CREATE UNIQUE INDEX provider_once ON provider_jobs(tenant,branch,mode,subject)
 WHERE state<>'rejected' AND cancelled_by IS NULL AND action<>'topup';
CREATE INDEX provider_target ON provider_jobs(tenant,mode,subject,at);
CREATE INDEX provider_history ON provider_jobs(tenant,branch,mode,id);
CREATE INDEX provider_ticket ON provider_jobs(ticket,id) WHERE ticket IS NOT NULL;
CREATE TABLE provider_links (
 ticket INTEGER PRIMARY KEY REFERENCES pos_sales(id),
 mode TEXT NOT NULL, actor TEXT NOT NULL,
 request_key TEXT NOT NULL,
 token BLOB NOT NULL UNIQUE CHECK(length(token)=32),
 expires INTEGER NOT NULL,
 job INTEGER UNIQUE REFERENCES provider_jobs(id),
 claimant BLOB CHECK(claimant IS NULL OR length(claimant)=32),
 CHECK((job IS NULL)=(claimant IS NULL))
) STRICT;
