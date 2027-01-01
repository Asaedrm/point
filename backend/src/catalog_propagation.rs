//! Only explicitly linked contributors can receive a published label. The
//! original spelling and presentation stay immutable for future decisions.
use super::{Connection, Result, Scope, commercial, identity, params};
use crate::auth::now_ms;
use rusqlite::OptionalExtension;

#[derive(Default)]
pub(super) struct Counts {
    pub updated: usize,
    pub deferred: usize,
}

// Existing reviews already authorize their corrected public spelling, but
// never a retroactive change to a shop. Keep source_name NULL on upgrade.
pub(crate) fn restore_catalog_targets(c: &Connection) -> rusqlite::Result<()> {
    let mut stmt = c.prepare(
        "SELECT d.gtin,d.category,g.gtin IS NOT NULL FROM global_catalog_decisions d
         LEFT JOIN global_catalog g USING(gtin) WHERE d.action<>'reject'",
    )?;
    let mut rows = stmt.query([])?;
    let mut insert = c.prepare(
        "INSERT INTO global_catalog_propagation(gtin,category_key,published_once) VALUES(?,?,?)",
    )?;
    while let Some(r) = rows.next()? {
        let key = super::tokens(&r.get::<_, String>(1)?).concat();
        insert.execute(params![r.get::<_, String>(0)?, key, r.get::<_, bool>(2)?])?;
    }
    Ok(())
}

struct Linked {
    product: i64,
    tenant: String,
    branch: String,
    code: String,
    original: String,
    category: String,
    current: String,
    version: i64,
    locked: bool,
}

pub(super) struct Correction<'a> {
    pub gtin: &'a str,
    pub target: &'a str,
    pub source: &'a str,
    pub typo: bool,
}

impl Correction<'_> {
    fn matches(&self, row: &Linked) -> bool {
        row.current != self.target
            && commercial(&row.code)
            && format!("{:0>14}", row.code) == self.gtin
            && (identity::equivalent(&row.original, self.target)
                || (self.typo
                    && identity::can_correct(&row.original, self.target)
                    && (identity::equivalent(&row.original, self.source)
                        || identity::equivalent(&row.current, self.source))))
    }

    pub(super) fn preview(&self, c: &Connection) -> Result<Counts> {
        self.visit(c, false, None)
    }

    // Cursor by linked product, never the merchant inventory. Finish each
    // bounded read before changing the rows in the same writer transaction.
    fn visit(&self, c: &Connection, apply: bool, only: Option<i64>) -> Result<Counts> {
        let mut stmt = c.prepare_cached(
            "SELECT v.product,v.tenant,l.branch,l.code,l.name,l.category,p.name,p.version,
                    EXISTS(SELECT 1 FROM pos_lan WHERE tenant=v.tenant AND branch=l.branch AND closed IS NULL)
             FROM global_catalog_votes v
             JOIN global_catalog_labels l ON l.product=v.product AND l.tenant=v.tenant
             JOIN pos_products p ON p.id=v.product AND p.tenant=v.tenant AND p.branch=l.branch
             WHERE v.gtin=?1 AND v.product>?2 AND v.product<=?3 AND p.archived=0 AND p.unit IS NULL
                AND p.code=l.code AND p.name=coalesce(l.applied,l.name) AND p.category=l.category
             ORDER BY v.product LIMIT 64",
        )?;
        let mut cursor = only.map_or(0, |id| id - 1);
        let mut counts = Counts::default();
        loop {
            let linked = stmt
                .query_map(params![self.gtin, cursor, only.unwrap_or(i64::MAX)], |r| {
                    Ok(Linked {
                        product: r.get(0)?,
                        tenant: r.get(1)?,
                        branch: r.get(2)?,
                        code: r.get(3)?,
                        original: r.get(4)?,
                        category: r.get(5)?,
                        current: r.get(6)?,
                        version: r.get(7)?,
                        locked: r.get(8)?,
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            for row in &linked {
                cursor = row.product;
                if !self.matches(row) {
                    continue;
                }
                if row.locked {
                    counts.deferred += 1;
                    if apply {
                        c.prepare_cached("UPDATE global_catalog_labels SET deferred=1 WHERE product=? AND tenant=? AND branch=?")?
                            .execute(params![row.product,row.tenant,row.branch])?;
                    }
                    continue;
                }
                if apply {
                    self.write(c, row)?;
                }
                counts.updated += 1;
            }
            if linked.len() < 64 {
                break;
            }
        }
        Ok(counts)
    }

    fn write(&self, c: &Connection, row: &Linked) -> Result<()> {
        // Mark the exact expected transition first. On mismatch the enclosing
        // savepoint rolls back this marker, the name, the audit and the review.
        super::super::check(
            c.prepare_cached(
                "UPDATE global_catalog_labels SET applied=?,deferred=0
             WHERE product=? AND tenant=? AND branch=? AND coalesce(applied,name)=?",
            )?
            .execute(params![
                self.target,
                row.product,
                row.tenant,
                row.branch,
                row.current
            ])?,
        )?;
        super::super::check(
            c.prepare_cached(
                "UPDATE pos_products SET name=?,version=version+1
             WHERE id=? AND tenant=? AND branch=? AND version=? AND code=? AND name=? AND category=?
               AND archived=0 AND unit IS NULL",
            )?
            .execute(params![
                self.target,
                row.product,
                row.tenant,
                row.branch,
                row.version,
                row.code,
                row.current,
                row.category
            ])?,
        )?;
        c.prepare_cached(
            "INSERT INTO audit_log(tenant,branch,user_id,role,at,action,entity)
            VALUES(?,?,'catalog','system',?,'pos/catalog-name',?)",
        )?
        .execute(params![
            row.tenant,
            row.branch,
            now_ms(),
            row.product.to_string()
        ])?;
        Ok(())
    }
}

// Both final review and arrival of a second vote use the persisted, effective
// decision. A pending or withdrawn decision never supplies a private label.
pub(super) fn publish(c: &Connection, gtin: &str, only: Option<i64>) -> Result<Counts> {
    let rule = c
        .prepare_cached(
            "SELECT d.name,x.source_name,d.action='correct' FROM global_catalog g
         JOIN global_catalog_decisions d USING(gtin) JOIN global_catalog_propagation x USING(gtin)
         WHERE g.gtin=? AND x.source_name IS NOT NULL AND d.action IN ('approve','correct')",
        )?
        .query_row([gtin], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, bool>(2)?,
            ))
        })
        .optional()?;
    let Some((target, source, typo)) = rule else {
        return Ok(Counts::default());
    };
    Correction {
        gtin,
        target: &target,
        source: &source,
        typo,
    }
    .visit(c, true, only)
}

pub(in crate::sales) fn on_lan_close(c: &Connection, s: &Scope) -> Result<()> {
    if super::super::lan::active(c, &s.tenant, &s.branch)? {
        return Ok(());
    }
    let mut cursor = 0;
    // Re-evaluate the decision after the host releases this branch. An
    // intervening rejection, conflict or withdrawal cancels the pending work.
    let mut stmt = c.prepare_cached(
        "SELECT l.product,v.gtin FROM global_catalog_labels l JOIN global_catalog_votes v
         ON v.product=l.product AND v.tenant=l.tenant
         WHERE l.tenant=? AND l.branch=? AND l.deferred=1 AND l.product>? ORDER BY l.product LIMIT 1",
    )?;
    while let Some((id, gtin)) = stmt
        .query_row(params![s.tenant, s.branch, cursor], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
        })
        .optional()?
    {
        c.prepare_cached(
            "UPDATE global_catalog_labels SET deferred=0 WHERE product=? AND tenant=? AND branch=?",
        )?
        .execute(params![id, s.tenant, s.branch])?;
        cursor = id;
        publish(c, &gtin, Some(id))?;
    }
    Ok(())
}
