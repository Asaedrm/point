//! A barcode is necessary, never sufficient, for renaming existing stock.
//! These checks only narrow the exact source chosen by a verified reviewer.
//! They are not a fuzzy lookup, and neither the code nor the measure is edited.
#[derive(PartialEq, Eq)]
struct Measure {
    family: &'static str,
    digits: String,
    power: i32,
}

fn unit(s: &str) -> Option<(&'static str, i32)> {
    Some(match s {
        "ml" | "mililitro" | "mililitros" => ("volume", 0),
        "cl" | "centilitro" | "centilitros" => ("volume", 1),
        "l" | "lt" | "lts" | "litro" | "litros" => ("volume", 3),
        "mg" | "miligramo" | "miligramos" => ("weight", 0),
        "g" | "gr" | "grs" | "gramo" | "gramos" => ("weight", 3),
        "kg" | "kilo" | "kilos" | "kilogramo" | "kilogramos" => ("weight", 6),
        "pza" | "pzas" | "pieza" | "piezas" => ("count", 0),
        _ => return None,
    })
}

// Decimal strings avoid tolerance errors and rounding. Require one final,
// standalone quantity. Unknown measures or multipacks stay merchant-controlled.
fn parse(label: &str) -> Option<(Vec<String>, Measure)> {
    let text = label.trim().to_lowercase();
    let quantity = text.trim_end_matches(|c: char| c.is_ascii_alphabetic());
    let (family, scale) = unit(&text[quantity.len()..])?;
    let quantity = quantity.trim_end();
    let base = quantity.trim_end_matches(|c: char| c.is_ascii_digit() || c == ',' || c == '.');
    if !base.ends_with(' ') {
        return None;
    }
    let raw = &quantity[base.len()..];
    let (whole, fraction) = match raw.split_once([',', '.']) {
        Some((_, "")) => return None,
        Some((w, f)) => (w, f),
        None => (raw, ""),
    };
    if whole.is_empty()
        || !fraction.bytes().all(|c| c.is_ascii_digit())
        || !whole.bytes().all(|c| c.is_ascii_digit())
        // 1,000 and 1.000 could mean either one or one thousand. A
        // leading zero as in 0.250 kg is unambiguously fractional.
        || (fraction.len() == 3 && whole.bytes().any(|d| d != b'0'))
        || (family == "count" && !fraction.is_empty())
        || (raw.len() == 1 && label.trim().ends_with(&format!("{raw}G")))
    {
        return None;
    }
    let number = format!("{whole}{fraction}");
    let significant = number.trim_start_matches('0');
    let digits = significant.trim_end_matches('0');
    if digits.is_empty() {
        return None;
    }
    let power = scale + (significant.len() - digits.len()) as i32 - fraction.len() as i32;
    let measure = Measure {
        family,
        digits: digits.into(),
        power,
    };

    let mut words: Vec<String> = Vec::new();
    let mut word = String::new();
    for c in base.chars() {
        match c {
            'a'..='z' | 'ñ' | '0'..='9' => word.push(c),
            'á' => word.push('a'),
            'é' => word.push('e'),
            'í' => word.push('i'),
            'ó' => word.push('o'),
            'ú' | 'ü' => word.push('u'),
            ' ' | '-' | '®' => {
                if !word.is_empty() {
                    words.push(std::mem::take(&mut word));
                }
            }
            _ => return None,
        }
    }
    if words.is_empty() || !base.chars().any(char::is_alphabetic) {
        return None;
    }
    for (index, w) in words.iter().enumerate() {
        let suffix = w.trim_start_matches(|ch: char| ch.is_ascii_digit());
        if matches!(
            w.as_str(),
            "x" | "pack"
                | "packs"
                | "paquete"
                | "paquetes"
                | "multipack"
                | "modelo"
                | "serie"
                | "combo"
        ) || (w != suffix && (unit(suffix).is_some() || suffix.starts_with('x')))
            || (index > 0
                && (unit(w).is_some() || matches!(w.as_str(), "botellas" | "latas"))
                && words[index - 1].ends_with(|c: char| c.is_ascii_digit()))
        {
            return None;
        }
    }
    Some((words, measure))
}

// Permit a single spelling edit within one word, not a product/variant change.
// Short words, digits and flavor/variant qualifiers are particularly unsafe.
fn typo(a: &str, b: &str) -> bool {
    let protected = |word: &str| {
        matches!(
            word,
            "light"
                | "ligera"
                | "ligero"
                | "zero"
                | "cero"
                | "sin"
                | "con"
                | "azucar"
                | "original"
                | "normal"
                | "regular"
                | "extra"
                | "plus"
                | "forte"
                | "entera"
                | "descremada"
                | "limon"
                | "lima"
                | "rosa"
                | "roja"
                | "rojo"
                | "verde"
                | "azul"
                | "negro"
                | "negra"
                | "blanco"
                | "blanca"
        )
    };
    if protected(a) || protected(b) || !a.chars().chain(b.chars()).all(char::is_alphabetic) {
        return false;
    }
    let mut a: Vec<_> = a.chars().collect();
    let mut b: Vec<_> = b.chars().collect();
    if a.len() > b.len() {
        std::mem::swap(&mut a, &mut b);
    }
    if a.len() < 4 || b.len() > a.len() + 1 || a[0] != b[0] {
        return false;
    }
    let i = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    if a.len() != b.len() {
        return a[i..] == b[i + 1..] && (a.len() >= 5 || b[i] == b[i - 1]);
    }
    if i == a.len() {
        return false;
    }
    (a.len() >= 5 && a[i + 1..] == b[i + 1..])
        || (i + 1 < a.len() && a[i] == b[i + 1] && a[i + 1] == b[i] && a[i + 2..] == b[i + 2..])
}

fn matches(old: &str, new: &str, spelling: bool) -> bool {
    let (Some((a, qa)), Some((b, qb))) = (parse(old), parse(new)) else {
        return false;
    };
    if qa != qb {
        return false;
    }
    // An omitted space in a textual brand is harmless, never join model numbers.
    if a.len() != b.len() {
        return a
            .iter()
            .chain(&b)
            .all(|word| word.chars().all(char::is_alphabetic))
            && a.concat() == b.concat();
    }
    let mut differences = a.iter().zip(&b).filter(|(x, y)| x != y);
    let Some((x, y)) = differences.next() else {
        return true;
    };
    spelling && differences.next().is_none() && typo(x, y)
}

pub(super) fn equivalent(old: &str, new: &str) -> bool {
    matches(old, new, false)
}
pub(super) fn can_correct(old: &str, new: &str) -> bool {
    matches(old, new, true)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn safe_catalog_spelling_and_measures() {
        for (a, b) in [
            ("Coca Colla 500ml", "Coca-Cola 0,5 L"),
            ("Refrescco de limón 500 ml", "Refresco de limón 500 ml"),
            ("Café tostaddo 250 g", "Café tostado 250 g"),
            ("Refresco 330ml", "Refersco 33 cl"),
            ("Aguaa 1 litro", "Agua 1000 ml"),
        ] {
            assert!(can_correct(a, b), "{a}");
            assert!(!equivalent(a, b));
        }
        assert!(equivalent("Café 0.250 kg", "CAFE 250 gramos"));
        assert!(equivalent("Papel 12pzas", "Papel 12 piezas"));
        assert!(equivalent("Coca Cola 500ML", "Coca-Cola 50 cl"));
        assert!(equivalent("Cocacola 500 ml", "Coca-Cola 500 ml"));
        assert!(!equivalent("Batería A1 2 piezas", "Batería A 1 2 piezas"));
        assert!(equivalent("Jabón 1 g", "Jabon 1000 mg"));
    }
    #[test]
    fn reject_variant_changes_ambiguous_names_and_unconfirmed_size() {
        for (a, b) in [
            ("Agua 500 ml", "Agua 600 ml"),
            ("Cola 500ml", "Cola 500 g"),
            ("Refresco de limón 500 ml", "Refresco de lima 500 ml"),
            ("Coca Cola Zero 500 ml", "Coca Cola 500 ml"),
            ("Coca Cola 500 ml", "Coca Colas 500 ml"),
            ("Pintura roja 1 L", "Pintura rosa 1 L"),
            ("Leche entera 1 L", "Leche entera 1001 ml"),
            ("Café tostado", "Cafe tostado"),
            ("Café 6 x 250 g", "Cafe 6 x 250 g"),
            ("Café 6x250 g", "Cafe 6x250 g"),
            ("Agua 500 ml + 250 ml", "Agua 750 ml"),
            ("Aceite 0 L", "Aceite 0 ml"),
            ("Pila 5G", "Pila 5 g"),
            ("Pila A12 2 pzas", "Pila A13 2 pzas"),
            ("Serie 1 L", "Serie 1 L"),
            ("Agua 1.2.3 L", "Agua 1230 ml"),
            ("Agua 1,000 ml", "Agua 1 ml"),
            ("Agua 1.000 ml", "Agua 1000 ml"),
            ("Aguaa 1,000 ml", "Agua 1,000 ml"),
            ("Té 0.49999999999 L", "Te 500 ml"),
            ("Café 500 ml", "Café 500 ml extra"),
            ("Té 2.5 pzas", "Te 2.5 pzas"),
        ] {
            assert!(!can_correct(a, b), "{a} -> {b}");
        }
    }
}
