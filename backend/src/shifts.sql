-- One immutable identity per opening. A delayed command cannot target a
-- different opening, even if its operator, name and float are identical.
CREATE TABLE pos_shifts (
    tenant TEXT NOT NULL, branch TEXT NOT NULL, name TEXT NOT NULL,
    shift_id TEXT NOT NULL CHECK(length(shift_id) BETWEEN 8 AND 100),
    cut_id INTEGER UNIQUE REFERENCES pos_cuts(id),
    PRIMARY KEY (tenant,branch,shift_id),
    FOREIGN KEY (tenant,branch,name) REFERENCES pos_tills(tenant,branch,name)
) STRICT, WITHOUT ROWID;
CREATE UNIQUE INDEX pos_shift_open ON pos_shifts(tenant,branch,name) WHERE cut_id IS NULL;

-- Legacy till balances are authoritative. Never infer which old offline
-- commands belong to this opening from a name or device timestamp.
INSERT INTO pos_shifts(tenant,branch,name,shift_id)
    SELECT tenant,branch,name,lower(hex(randomblob(16))) FROM pos_tills WHERE open=1;
INSERT INTO audit_log(tenant,branch,user_id,role,at,action,entity)
    SELECT tenant,id,'system','system',unixepoch()*1000,'shifts.upgrade',id FROM branches;
PRAGMA user_version=5;
