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
CREATE INDEX IF NOT EXISTS support_first_response ON support_messages(case_id,seq,at)
    WHERE sender='support';

-- Keep operator actions separate from the merchant's thread and version.
-- A case created before this extension has no assignment and revision 0.
CREATE TABLE IF NOT EXISTS support_routing (
    case_id TEXT NOT NULL REFERENCES support_cases(id),
    revision INTEGER NOT NULL CHECK(revision>0),
    version INTEGER NOT NULL CHECK(version>0),
    actor_tenant TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    action TEXT NOT NULL CHECK(action IN ('claim','release','escalate')),
    at INTEGER NOT NULL,
    PRIMARY KEY(case_id,revision),
    UNIQUE(actor_tenant,actor_id,request_id)
) STRICT;
CREATE INDEX IF NOT EXISTS support_routing_rate ON support_routing(actor_tenant,actor_id,at);

-- A note, claim or escalation never counts as a reply. Use the original message
-- sequence even after a database migration, a new assignment or a reopening.
CREATE VIEW IF NOT EXISTS support_desk AS
SELECT t.*, b.name AS branch_name,
       t.created + CASE t.priority WHEN 'blocked' THEN 3600000 ELSE 86400000 END AS due,
       (SELECT at FROM support_messages WHERE case_id=t.id AND sender='support'
          ORDER BY seq LIMIT 1) AS first_reply,
       r.actor_tenant, r.actor_id, r.at AS routed, r.action,
       coalesce(r.revision,0) AS revision
FROM support_cases t JOIN branches b ON b.tenant=t.tenant AND b.id=t.branch
LEFT JOIN support_routing r ON r.case_id=t.id AND r.revision=(
    SELECT max(revision) FROM support_routing WHERE case_id=t.id
);
CREATE INDEX IF NOT EXISTS mp_unused_by_branch ON mp_test_orders(tenant,branch) WHERE used=0;
CREATE INDEX IF NOT EXISTS coupon_redemption_time ON trial_activations(code,at DESC,tenant);

-- Existing merchant cases keep their original IDs and history. Only a verified
-- author recorded at creation opens the case to a non-owner on that branch.
CREATE TABLE IF NOT EXISTS support_authors (
    case_id TEXT PRIMARY KEY REFERENCES support_cases(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS support_by_author ON support_authors(user_id,case_id);

-- A Wallet case never needs a tenant, store, branch, purchase or staff identity.
-- Its opaque ID is in a disjoint namespace from merchant UUIDs.
CREATE TABLE IF NOT EXISTS wallet_support_cases (
    id TEXT PRIMARY KEY CHECK(length(id)=33 AND substr(id,1,1)='w'),
    account INTEGER NOT NULL REFERENCES wallet_accounts(id),
    category TEXT NOT NULL,
    subject TEXT NOT NULL,
    priority TEXT NOT NULL CHECK(priority IN ('normal','blocked')),
    state TEXT NOT NULL CHECK(state IN ('open','waiting','resolved')),
    version INTEGER NOT NULL CHECK(version>0),
    created INTEGER NOT NULL,
    updated INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS wallet_support_by_account ON wallet_support_cases(account,updated DESC,id);
CREATE TABLE IF NOT EXISTS wallet_support_messages (
    seq INTEGER PRIMARY KEY,
    case_id TEXT NOT NULL REFERENCES wallet_support_cases(id) ON DELETE CASCADE,
    actor_tenant TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    sender TEXT NOT NULL CHECK(sender IN ('wallet','support','internal')),
    message TEXT NOT NULL,
    state TEXT NOT NULL,
    at INTEGER NOT NULL,
    CHECK((sender='wallet')=(actor_tenant='')),
    UNIQUE(actor_tenant,actor_id,request_id)
) STRICT;
CREATE INDEX IF NOT EXISTS wallet_support_thread ON wallet_support_messages(case_id,seq);
CREATE INDEX IF NOT EXISTS wallet_support_rate ON wallet_support_messages(actor_tenant,actor_id,at);
CREATE INDEX IF NOT EXISTS wallet_support_reply ON wallet_support_messages(case_id,seq,at)
    WHERE sender='support';
CREATE TABLE IF NOT EXISTS wallet_support_routing (
    case_id TEXT NOT NULL REFERENCES wallet_support_cases(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL CHECK(revision>0),
    version INTEGER NOT NULL CHECK(version>0),
    actor_tenant TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    action TEXT NOT NULL CHECK(action IN ('claim','release','escalate')),
    at INTEGER NOT NULL,
    PRIMARY KEY(case_id,revision),
    UNIQUE(actor_tenant,actor_id,request_id)
) STRICT;
CREATE INDEX IF NOT EXISTS wallet_routing_rate ON wallet_support_routing(actor_tenant,actor_id,at);

-- Last public operator response opened by each authorized reader. Neither
-- internal messages nor assignment changes produce a notification.
CREATE TABLE IF NOT EXISTS support_seen (
    case_id TEXT NOT NULL,
    reader TEXT NOT NULL,
    last_reply INTEGER NOT NULL,
    PRIMARY KEY(case_id,reader)
) STRICT;
CREATE TRIGGER IF NOT EXISTS support_forget_seen AFTER DELETE ON support_cases
BEGIN DELETE FROM support_seen WHERE case_id=old.id; END;
CREATE TRIGGER IF NOT EXISTS wallet_forget_seen AFTER DELETE ON wallet_support_cases
BEGIN DELETE FROM support_seen WHERE case_id=old.id; END;

CREATE VIEW IF NOT EXISTS support_inbox AS
SELECT 'merchant' AS channel, t.*, a.user_id AS author, NULL AS account,
       (SELECT max(seq) FROM support_messages WHERE case_id=t.id AND sender='support') AS last_reply
FROM support_desk t LEFT JOIN support_authors a ON a.case_id=t.id
UNION ALL
SELECT 'wallet', t.id, '', '', t.category, t.subject, t.priority, t.state, t.version,
       t.created, t.updated, '',
       t.created + CASE t.priority WHEN 'blocked' THEN 3600000 ELSE 86400000 END,
       (SELECT at FROM wallet_support_messages WHERE case_id=t.id AND sender='support'
        ORDER BY seq LIMIT 1),
       r.actor_tenant, r.actor_id, r.at, r.action, coalesce(r.revision,0),
       NULL, t.account,
       (SELECT max(seq) FROM wallet_support_messages WHERE case_id=t.id AND sender='support')
FROM wallet_support_cases t
LEFT JOIN wallet_support_routing r ON r.case_id=t.id AND r.revision=(
    SELECT max(revision) FROM wallet_support_routing WHERE case_id=t.id
);
