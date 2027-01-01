// An authenticated community catalog. No external feeds or private store lookups.
use super::{Connection, Error, Result, Scope, Value, id, json, params, product_write, text};

#[path = "catalog_identity.rs"]
mod identity;
#[path = "catalog_moderation.rs"]
pub(super) mod moderation;
#[path = "catalog_propagation.rs"]
pub(super) mod propagation;

fn commercial(code: &str) -> bool {
    if !matches!(code.len(), 8 | 12..=14)
        || !code.bytes().all(|b| b.is_ascii_digit())
        || code.bytes().all(|b| b == code.as_bytes()[0])
    {
        return false;
    }
    let sum: u32 = code
        .bytes()
        .rev()
        .enumerate()
        .map(|(i, b)| u32::from(b - b'0') * if i % 2 == 0 { 1 } else { 3 })
        .sum();
    if !sum.is_multiple_of(10) {
        return false;
    }
    if code.len() == 8 {
        return !code.starts_with(['0', '2']) && !code.starts_with("952") && &code[..3] < "977";
    }
    // Only strip the packaging indicator when checking restricted prefixes.
    let upc;
    let base = match code.len() {
        12 => {
            upc = format!("0{code}");
            &upc
        }
        14 if code.starts_with('9') => return false,
        14 => &code[1..],
        _ => code,
    };
    &base[..3] < "980"
        && !["2", "02", "04", "00000", "951", "952"]
            .iter()
            .any(|p| base.starts_with(p))
}

// Conservative allowlist: no contact details, links, prices, controls, or
// long digit groups, including phone numbers broken up by spaces and dashes.
fn safe_label(value: &str) -> bool {
    if value.trim_start().starts_with(['+', '-', '\'']) {
        return false;
    }
    let mut digits = 0;
    let mut letters = 0;
    let mut dot = false;
    for ch in value.chars() {
        if ch.is_ascii_alphabetic() || "áéíóúüñÁÉÍÓÚÜÑ".contains(ch) {
            if dot {
                return false;
            }
            letters += 1;
            digits = 0;
        } else if ch.is_ascii_digit() {
            digits += 1;
            if digits >= 7 {
                return false;
            }
        } else if !" .,-()&'+/%®°×".contains(ch) {
            return false;
        }
        dot = ch == '.';
    }
    let lower = value.to_lowercase();
    letters >= 2
        && ![
            "http",
            "www.",
            "//",
            "whatsapp",
            "correo electrónico",
            "personalizad",
            "hecho a medida",
            "código interno",
            "codigo interno",
        ]
        .iter()
        .any(|s| lower.contains(s))
}

// Keys for search and agreement must not round near-equal sizes to
// the same value. Keep ambiguous thousands separators distinct.
fn scaled_quantity(token: &str, scale: usize) -> Option<String> {
    let (whole, fraction) = token.split_once('.').unwrap_or((token, ""));
    let whole = whole.trim_start_matches('0');
    if !fraction.bytes().all(|b| b.is_ascii_digit())
        || (fraction.len() == 3 && !whole.is_empty())
        || whole.len() > 6
    {
        return None;
    }
    let mut digits = format!("{whole}{fraction}");
    let split = whole.len() + scale;
    if split > digits.len() {
        digits.push_str(&"0".repeat(split - digits.len()));
    }
    let (integer, decimal) = digits.split_at(split);
    let integer = integer.trim_start_matches('0');
    let integer = if integer.is_empty() { "0" } else { integer };
    let decimal = decimal.trim_end_matches('0');
    Some(if decimal.is_empty() {
        integer.to_string()
    } else {
        format!("{integer}.{decimal}")
    })
}

// Split numbers from letters and preserve decimals. Numeric delimiters prevent
// "500" matching "1500" or "5000", even when a unit touches the number.
fn tokens(input: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut word = String::new();
    let mut chars = input.chars().flat_map(char::to_lowercase).peekable();
    while let Some(ch) = chars.next() {
        let ch = match ch {
            'á' => 'a',
            'é' => 'e',
            'í' => 'i',
            'ó' => 'o',
            'ú' | 'ü' => 'u',
            '×' => 'x',
            '.' | ','
                if word.ends_with(|c: char| c.is_ascii_digit())
                    && chars.peek().is_some_and(char::is_ascii_digit) =>
            {
                word.push('.');
                continue;
            }
            _ => ch,
        };
        let part = ch.is_alphanumeric();
        if !word.is_empty()
            && (!part || word.starts_with(|c: char| c.is_ascii_digit()) != ch.is_ascii_digit())
        {
            parts.push(std::mem::take(&mut word));
        }
        if part {
            word.push(ch);
        } else if "+%/".contains(ch) {
            parts.push(ch.to_string());
        }
    }
    if !word.is_empty() {
        parts.push(word);
    }
    let mut iter = parts.into_iter().peekable();
    let mut result = Vec::new();
    while let Some(token) = iter.next() {
        if !token.starts_with(|c: char| c.is_ascii_digit()) {
            result.push(token);
            continue;
        }
        let unit = match iter.peek().map(String::as_str) {
            Some("ml" | "mililitro" | "mililitros") => Some(("ml", 0)),
            Some("lt" | "l" | "litro" | "litros" | "lts") => Some(("ml", 3)),
            Some("g" | "gr" | "grs" | "gramo" | "gramos") => Some(("g", 0)),
            Some("kg" | "kilo" | "kilos" | "kilogramo" | "kilogramos") => Some(("g", 3)),
            _ => None,
        };
        if let Some((label, scale)) = unit
            && let Some(n) = scaled_quantity(&token, scale)
        {
            iter.next();
            result.push(format!("#{n}#{label}"));
        } else {
            result.push(format!("#{token}#"));
        }
    }
    result
}

// Wrap the direct route only: batch imports also call product_write internally
// and must not be able to opt in on behalf of the operator.
pub(super) fn product_with_consent(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    let saved = product_write(c, s, v)?;
    if v.get("id").is_some()
        || v["shareCatalog"] != true
        || saved["archived"] != false
        || saved.get("unit").is_some()
    {
        return Ok(saved);
    }
    let code = v["code"].as_str().unwrap_or_default();
    let name = v["name"].as_str().unwrap_or_default();
    let category = v["category"].as_str().unwrap_or_default();
    if commercial(code) && safe_label(name) && safe_label(category) {
        let gtin = format!("{code:0>14}");
        let product = id(&saved["id"])?;
        let published = c
            .prepare_cached("SELECT 1 FROM global_catalog WHERE gtin=?")?
            .exists([&gtin])?;
        let added = c
            .prepare_cached(
                "INSERT INTO global_catalog_votes(gtin,tenant,product,name_key,category_key)
        VALUES(?,?,?,?,?) ON CONFLICT(gtin,tenant) DO NOTHING",
            )?
            .execute(params![
                gtin,
                s.tenant,
                product,
                tokens(name).concat(),
                tokens(category).concat()
            ])?;
        if added == 1 && propagation::publish(c, &gtin, published.then_some(product))?.updated > 0 {
            // The second contributor may activate a pending decision. Journal
            // the post-correction name and version for deterministic retries.
            return super::product(c, s, product);
        }
    }
    Ok(saved)
}

pub(super) fn search(c: &Connection, s: &Scope, v: &Value) -> Result<Value> {
    s.require("prices")?;
    let query = text(&v["query"], crate::catalog::PRODUCT_NAME_MAX)?;
    if query.chars().count() < 3 {
        return Err(Error::Invalid);
    }
    let mut sql = String::from(
        "SELECT p.code,coalesce(d.name,p.name),coalesce(d.category,p.category)
          FROM global_catalog g JOIN global_catalog_labels p ON p.product=g.product
          LEFT JOIN global_catalog_decisions d USING(gtin) WHERE ",
    );
    let mut bindings = Vec::<String>::new();
    if query.len() >= 7 && query.bytes().all(|b| b.is_ascii_digit()) {
        if !matches!(query.len(), 8 | 12..=14) {
            return Ok(json!({"products":[]}));
        }
        sql.push_str("g.gtin=?");
        bindings.push(format!("{query:0>14}"));
    } else {
        bindings = tokens(query);
        if !query.chars().any(char::is_alphanumeric) {
            return Err(Error::Invalid);
        }
        if bindings.len() > 20 {
            // A pasted full label may be long. Preserve every token, including
            // "de", and use the name index rather than expanding a large AND.
            bindings = vec![bindings.concat()];
            sql.push_str("g.name_key=?");
        } else {
            bindings.retain(|word| word != "de");
            if bindings.is_empty() {
                return Err(Error::Invalid);
            }
            sql.push_str(&vec!["instr(g.name_key,?)>0"; bindings.len()].join(" AND "));
        }
        sql.push_str(" ORDER BY g.name_key,g.gtin LIMIT 80");
    }
    let products = c
        .prepare_cached(&sql)?
        .query_map(rusqlite::params_from_iter(bindings), |row| {
            Ok(json!({
              "code":row.get::<_,String>(0)?,
              "name":row.get::<_,String>(1)?,
              "category":row.get::<_,String>(2)?
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!({"products":products}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gtin(body: &str) -> String {
        let sum = body
            .bytes()
            .rev()
            .enumerate()
            .map(|(i, b)| u32::from(b - b'0') * if i % 2 == 0 { 3 } else { 1 })
            .sum::<u32>();
        format!("{body}{}", (10 - sum % 10) % 10)
    }

    #[test]
    fn global_catalog_rejects_generated_and_restricted_gtins_even_with_valid_checksums() {
        for code in [
            "75004699",
            "036000291452",
            "0036000291452",
            "00036000291452",
            &gtin("1750000000000"),
        ] {
            assert!(commercial(code), "{code}");
        }
        for code in [
            "",
            "123",
            "0123456A",
            "1111111111111",
            "75004698",
            "036000291453",
            "75004699 ",
        ] {
            assert!(!commercial(code), "{code}");
        }
        for body in [
            "0123456",
            "2123456",
            "9523456",
            "9771234",
            "20123456789",
            "40123456789",
            "00001987654",
            "021234567890",
            "041234567890",
            "201234567890",
            "951234567890",
            "952234567890",
            "980123456789",
            "0201234567890",
            "1201234567890",
            "9750123456789",
        ] {
            assert!(!commercial(&gtin(body)), "{body}");
        }
    }

    #[test]
    fn catalog_keys_never_round_or_guess_thousands() {
        let key = |s| tokens(s).concat();
        assert_eq!(key("0.250 kg"), key("250 g"));
        assert_eq!(key("0,5 L"), key("500ml"));
        assert_eq!(key("1.0015 L"), key("1001.5 ml"));
        assert_eq!(key("0.0001 L"), key("0.1 ml"));
        assert_eq!(key("0002 litros"), key("2000 ml"));
        assert_ne!(key("1,000 ml"), key("1 ml"));
        assert_ne!(key("1.000 ml"), key("1000 ml"));
        assert_ne!(key("0.49999999999999999 L"), key("500 ml"));
    }

    #[test]
    fn global_catalog_excludes_contact_details_and_unsafe_labels() {
        for label in [
            "Café a@b.mx",
            "Marca punto.mx",
            "www.comercio",
            "https://ejemplo",
            "<img>",
            "Tel. 55 01-23-45-67",
            "Té\u{202e}abc",
            "Café\n",
            "Café $10",
            "WhatsApp",
            "+SUM(A1)",
            "Taza personalizada",
            "Código interno 2",
        ] {
            assert!(!safe_label(label), "{label}");
        }
        assert!(safe_label("Café 100% puro 0,5 kg"));
    }
}
