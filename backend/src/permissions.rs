//! The API accepts a complete allow-list, never an arbitrary role or an
//! expression. Company administration stays outside the employee grant set.
use super::{Error, Scope};
use rusqlite::{Connection, params};

const ALL: &[&str] = &[
    "sell",
    "orders",
    "branchSales",
    "discounts",
    "refunds",
    "prices",
    "inventory",
    "finance",
    "tills",
    "export",
    "store",
    "promotions",
    "favorites",
    "credit",
];

fn default_grant(role: &str, key: &str) -> bool {
    match role {
        "owner" => true,
        "manager" => !matches!(key, "discounts" | "credit"),
        "cashier" => matches!(key, "sell" | "orders"),
        _ => false,
    }
}

pub(super) fn effective(role: &str, raw: Option<&str>) -> Result<Vec<String>, Error> {
    let specified = raw.map(serde_json::from_str::<Vec<String>>).transpose()?;
    canonical(role, specified.as_deref())
}

pub(super) fn canonical(role: &str, grants: Option<&[String]>) -> Result<Vec<String>, Error> {
    if !matches!(role, "owner" | "manager" | "cashier") {
        return Err(Error::Forbidden);
    }
    if let Some(keys) = grants {
        if keys.len() > ALL.len()
            || keys
                .iter()
                .enumerate()
                .any(|(i, key)| !ALL.contains(&key.as_str()) || keys[..i].contains(key))
        {
            return Err(Error::Invalid);
        }
        if role == "cashier" && keys.iter().any(|key| key == "branchSales") {
            return Err(Error::Forbidden);
        }
    }
    Ok(ALL
        .iter()
        .copied()
        .filter(|key| {
            role == "owner"
                || grants.map_or_else(
                    || default_grant(role, key),
                    |list| list.iter().any(|item| item == key),
                )
        })
        .map(str::to_owned)
        .collect())
}

impl Scope {
    pub fn can(&self, key: &str) -> bool {
        ALL.contains(&key)
            && match self.role.as_str() {
                "owner" => true,
                "cashier" if key == "branchSales" => false,
                "manager" | "cashier" => self.permissions.as_ref().map_or_else(
                    || default_grant(&self.role, key),
                    |keys| keys.iter().any(|v| v == key),
                ),
                _ => false,
            }
    }

    pub fn require(&self, key: &str) -> Result<(), Error> {
        self.can(key).then_some(()).ok_or(Error::Forbidden)
    }

    pub fn require_reports(&self) -> Result<(), Error> {
        self.require("branchSales")?;
        self.require("finance")
    }

    // Retain the original idempotency key material for default accounts so
    // existing offline queues can retrieve confirmed operations after upgrade.
    pub fn scope_digest(&self) -> String {
        if ALL
            .iter()
            .all(|key| self.can(key) == default_grant(&self.role, key))
        {
            return self.role.clone();
        }
        let keys: Vec<_> = ALL.iter().copied().filter(|key| self.can(key)).collect();
        format!("{}:{}", self.role, keys.join(","))
    }

    pub(super) fn load_permissions(&mut self, conn: &Connection) -> Result<(), Error> {
        let raw: Option<String> = conn.prepare_cached(
            "SELECT permissions FROM staff WHERE tenant=? AND id=? AND role=? AND branch=? AND active=1"
        )?.query_row(params![self.tenant,self.user,self.role,self.branch], |row| row.get(0))?;
        self.permissions = Some(effective(&self.role, raw.as_deref())?);
        Ok(())
    }
}
