use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

pub(crate) const PRODUCT_NAME_MAX: usize = 150;
const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

pub fn valid_id(value: &str) -> bool {
    value.len() == 32
        && value
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn valid_merchant(value: &str) -> bool {
    value.split_once('-').is_some_and(|(id, branch)| {
        valid_id(id)
            && (1..=6).contains(&branch.len())
            && branch.bytes().all(|b| b.is_ascii_digit())
    })
}

// Only fields in these types can reach the public catalog.
#[derive(Deserialize, Serialize)]
pub struct Store {
    pub(crate) name: String,
    pub(crate) open: bool,
    pub(crate) pickup: String,
    pub(crate) products: Vec<Product>,
}

#[derive(Deserialize, Serialize)]
pub(crate) struct Product {
    pub(crate) id: u64,
    pub(crate) name: String,
    pub(crate) category: String,
    pub(crate) stock: u64,
    pub(crate) price: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) image: Option<String>,
    #[serde(default)]
    pub(crate) offers: Vec<Offer>,
}

#[derive(Deserialize, Serialize)]
pub(crate) struct Offer {
    min: u64,
    percent: u64,
}

#[derive(Deserialize, Serialize)]
pub struct Item {
    id: u64,
    qty: u64,
    price: u64,
}

#[derive(Serialize)]
pub struct Line<'a> {
    id: u64,
    qty: u64,
    price: u64,
    name: &'a str,
}

fn valid_name(name: &str, max: usize) -> bool {
    !name.trim().is_empty() && name.encode_utf16().count() <= max
}

fn public_image(name: &str) -> bool {
    name.strip_suffix(".png").is_some_and(|n| {
        n.bytes().all(|b| b.is_ascii_digit())
            && !n.starts_with('0')
            && matches!(n.parse::<u8>(), Ok(1..=20))
    })
}

impl Store {
    pub fn sanitize(&mut self) -> bool {
        if !valid_name(&self.name, 100)
            || self.pickup.encode_utf16().count() > 200
            || self.products.len() > 500
        {
            return false;
        }
        let mut seen = HashSet::with_capacity(self.products.len());
        for p in &mut self.products {
            if !(1..=MAX_SAFE_INTEGER).contains(&p.id)
                || !seen.insert(p.id)
                || !valid_name(&p.name, PRODUCT_NAME_MAX)
                || p.category.encode_utf16().count() > 100
                || p.stock > MAX_SAFE_INTEGER
                || !(1..=MAX_SAFE_INTEGER).contains(&p.price)
                || p.offers.iter().any(|o| {
                    !(1..=MAX_SAFE_INTEGER).contains(&o.min) || !(1..=99).contains(&o.percent)
                })
            {
                return false;
            }
            p.image = p.image.take().filter(|name| public_image(name));
        }
        true
    }

    pub fn quote(&self, channel: &str, items: &[Item]) -> Option<Vec<Line<'_>>> {
        if !self.open
            || !matches!(channel, "WhatsApp" | "Tienda en línea")
            || items.is_empty()
            || items.len() > self.products.len()
        {
            return None;
        }
        let mut products: HashMap<_, _> = self.products.iter().map(|p| (p.id, p)).collect();
        let mut lines = Vec::with_capacity(items.len());
        let mut total = 0u64;
        for item in items {
            // Removing each product also rejects repeated IDs in the same cart.
            let p = products.remove(&item.id)?;
            if item.qty == 0 || item.qty > p.stock {
                return None;
            }
            let discount = p
                .offers
                .iter()
                .filter(|o| item.qty >= o.min)
                .map(|o| o.percent)
                .max()
                .unwrap_or(0);
            let price = ((p.price * (100 - discount) + 50) / 100).max(1);
            total = total.checked_add(price.checked_mul(item.qty)?)?;
            if price != item.price || total > MAX_SAFE_INTEGER {
                return None;
            }
            lines.push(Line {
                id: p.id,
                qty: item.qty,
                price,
                name: &p.name,
            });
        }
        Some(lines)
    }
}
