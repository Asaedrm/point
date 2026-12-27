-- A case belongs to exactly one business and branch. An actor may be a
-- platform operator. Never copy contact data, credentials or receipts here.
CREATE TABLE IF NOT EXISTS support_cases (
    id TEXT PRIMARY KEY,
    tenant TEXT NOT NULL,
    branch TEXT NOT NULL,
    category TEXT NOT NULL,
    subject TEXT NOT NULL,
    priority TEXT NOT NULL CHECK(priority IN ('normal','blocked')),
    state TEXT NOT NULL CHECK(state IN ('open','waiting','resolved')),
    version INTEGER NOT NULL CHECK(version>0),
    created INTEGER NOT NULL,
    updated INTEGER NOT NULL,
    FOREIGN KEY(tenant,branch) REFERENCES branches(tenant,id)
) STRICT;
CREATE INDEX IF NOT EXISTS support_queue ON support_cases(updated DESC,id);
CREATE INDEX IF NOT EXISTS support_by_tenant ON support_cases(tenant,updated DESC,id);
CREATE TABLE IF NOT EXISTS support_messages (
    seq INTEGER PRIMARY KEY,
    case_id TEXT NOT NULL REFERENCES support_cases(id),
    actor_tenant TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    sender TEXT NOT NULL CHECK(sender IN ('merchant','support','internal')),
    message TEXT NOT NULL,
    state TEXT NOT NULL,
    at INTEGER NOT NULL,
    UNIQUE(actor_tenant,actor_id,request_id)
) STRICT;
CREATE INDEX IF NOT EXISTS support_thread ON support_messages(case_id,seq);
CREATE INDEX IF NOT EXISTS support_rate ON support_messages(actor_tenant,actor_id,at);
CREATE INDEX IF NOT EXISTS mp_unused_by_branch ON mp_test_orders(tenant,branch) WHERE used=0;
CREATE INDEX IF NOT EXISTS coupon_redemption_time ON trial_activations(code,at DESC,tenant);
