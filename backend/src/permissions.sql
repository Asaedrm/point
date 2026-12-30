-- NULL selects the role defaults. An explicit [] removes all optional grants.
ALTER TABLE staff ADD COLUMN permissions TEXT
    CHECK(permissions IS NULL OR (json_valid(permissions) AND json_type(permissions)='array'));
ALTER TABLE pos_sales ADD COLUMN seller TEXT;
ALTER TABLE pos_paused ADD COLUMN seller TEXT;

-- Only a "hold" operation returns both the timestamp and register.
WITH held AS (
    SELECT t.id,min(r.actor) AS seller FROM pos_requests r JOIN pos_paused t
        ON t.id=r.result->>'$.id' AND t.tenant=r.tenant AND t.branch=r.branch
        AND t.at=r.result->>'$.at' AND t.box=r.result->>'$.box'
    WHERE r.action='/paused' AND json_type(r.result,'$.box')='text'
        AND json_type(r.result,'$.at')='integer'
    GROUP BY t.id HAVING min(r.actor)=max(r.actor)
)
UPDATE pos_paused SET seller=h.seller FROM held h WHERE pos_paused.id=h.id;

-- Only committed, server-generated events identify a historical seller.
-- A refund's actor owns the replacement, never the original sale. The final
-- installment is the only layaway command whose response contains a ticket.
-- Never infer ownership from the till, the current employee or a timestamp.
WITH sources(tenant,branch,ticket,actor) AS (
    SELECT tenant,branch,entity,user_id FROM audit_log
        WHERE action IN ('pos/sales','pos/lan/sale')
    UNION ALL
    SELECT tenant,branch,CASE action
        WHEN '/refunds' THEN result->>'$.replacement.id'
        WHEN 'layaways' THEN result->>'$.ticket'
        ELSE result->>'$.id' END,actor FROM pos_requests
        WHERE action IN ('/sales','/lan/sale','/refunds','layaways')
),
attributed AS (
    SELECT t.id, min(r.actor) AS seller
    FROM sources r JOIN pos_sales t
        ON t.id=r.ticket AND t.tenant=r.tenant AND t.branch=r.branch
    WHERE r.ticket IS NOT NULL
    GROUP BY t.id HAVING min(r.actor)=max(r.actor)
)
UPDATE pos_sales SET seller=a.seller FROM attributed a WHERE pos_sales.id=a.id;
CREATE INDEX pos_sales_seller ON pos_sales(tenant,branch,seller,id);
CREATE INDEX pos_sales_seller_order ON pos_sales(tenant,branch,seller,json_extract(body,'$.orderId'))
    WHERE json_extract(body,'$.orderId') IS NOT NULL;
-- Invalidate pre-migration cursors, even in branches that have no recent sales.
INSERT INTO audit_log(tenant,branch,user_id,role,at,action,entity)
    SELECT tenant,id,'system','system',unixepoch()*1000,'permissions.upgrade',id FROM branches;
PRAGMA user_version=4;
