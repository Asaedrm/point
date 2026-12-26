CREATE TABLE branches (
    tenant TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL COLLATE NOCASE,
    merchant TEXT NOT NULL UNIQUE DEFAULT (lower(hex(randomblob(16))) || '-0'),
    version INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (tenant,id),
    UNIQUE(tenant,name)
) STRICT;

CREATE TABLE staff (
    tenant TEXT NOT NULL,
    id TEXT NOT NULL,
    branch TEXT NOT NULL,
    login TEXT NOT NULL COLLATE NOCASE,
    name TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('owner','manager','cashier')),
    active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
    hash TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    attempts INTEGER NOT NULL DEFAULT 0,
    window_start INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (tenant,id),
    UNIQUE (tenant,login),
    FOREIGN KEY (tenant,branch) REFERENCES branches(tenant,id)
) STRICT;

CREATE TABLE staff_sessions (
    digest BLOB PRIMARY KEY,
    tenant TEXT NOT NULL,
    user_id TEXT NOT NULL,
    expires INTEGER NOT NULL,
    FOREIGN KEY (tenant,user_id) REFERENCES staff(tenant,id)
) STRICT;
CREATE INDEX staff_sessions_expiry ON staff_sessions(expires);
CREATE INDEX staff_sessions_user ON staff_sessions(tenant,user_id,expires DESC);

CREATE TABLE audit_log (
    seq INTEGER PRIMARY KEY,
    tenant TEXT NOT NULL,
    branch TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL,
    at INTEGER NOT NULL,
    action TEXT NOT NULL,
    entity TEXT NOT NULL
) STRICT;
CREATE INDEX audit_branch ON audit_log(tenant,branch,seq);
CREATE INDEX audit_tenant ON audit_log(tenant,seq);

CREATE TABLE branch_settings (
    tenant TEXT NOT NULL,
    branch TEXT NOT NULL,
    version INTEGER NOT NULL,
    settings TEXT NOT NULL CHECK(json_valid(settings)),
    PRIMARY KEY(tenant,branch),
    FOREIGN KEY(tenant,branch) REFERENCES branches(tenant,id)
) STRICT;

-- Public storefront codes never grant access to staff endpoints.
CREATE TABLE branch_publications (
    code TEXT PRIMARY KEY REFERENCES stores(code),
    tenant TEXT NOT NULL,
    branch TEXT NOT NULL,
    UNIQUE(tenant,branch),
    FOREIGN KEY(tenant,branch) REFERENCES branches(tenant,id)
) STRICT;
CREATE TRIGGER order_received AFTER INSERT ON orders
BEGIN
    INSERT INTO audit_log(tenant,branch,user_id,role,at,action,entity)
    SELECT tenant,branch,'shopper','shopper',json_extract(NEW.body,'$.at'),'order.receive',NEW.id
    FROM branch_publications WHERE code=NEW.code;
END;
