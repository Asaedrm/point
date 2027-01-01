CREATE TABLE IF NOT EXISTS site_metrics (
  day INTEGER NOT NULL, session BLOB NOT NULL, event TEXT NOT NULL,
  hits INTEGER NOT NULL,
  PRIMARY KEY(day,session,event)
) STRICT, WITHOUT ROWID;

DELETE FROM site_metrics WHERE day<=unixepoch()/86400-30;

CREATE TABLE IF NOT EXISTS site_campaigns (
  sandbox INTEGER NOT NULL CHECK(sandbox IN (0,1)),
  code TEXT NOT NULL, title TEXT NOT NULL, discount INTEGER NOT NULL CHECK(discount BETWEEN 1 AND 50),
  starts INTEGER NOT NULL, ends INTEGER NOT NULL, stopped INTEGER,
  PRIMARY KEY(sandbox,code)
) STRICT, WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS site_redemptions (
  sandbox INTEGER NOT NULL DEFAULT 0 CHECK(sandbox=0),
  reference_digest BLOB NOT NULL, code TEXT NOT NULL, tenant TEXT NOT NULL,
  PRIMARY KEY(sandbox,reference_digest), UNIQUE(code,tenant),
  FOREIGN KEY(sandbox,code) REFERENCES site_campaigns(sandbox,code),
  FOREIGN KEY(sandbox,reference_digest) REFERENCES membership_payments(sandbox,reference_digest)
) STRICT, WITHOUT ROWID;
