export type Suggestion = { code: string; name: string; brand: string; category: string; pack: string };
export const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

const compact = (s: string) => fold(s).replace(/[^a-z0-9]/g, '');
const words = (s: string) =>
  fold(s)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const quantity =
  /(\d+(?:[.,]\d+)?)\s*(mililitros?|ml|cl|litros?|lts?|l|kilogramos?|kilos?|kg|gramos?|grs?|g)\b/gi;
const frequent = ['500 ml', '600 ml', '1 L', '355 ml', '1.5 L', '2 L', '500 g', '1 kg'];
const number = (s: string) => Number(s.replace(',', '.'));

function measure(n: string, unit: string) {
  const u = unit.toLowerCase();
  const large = /^[kl]/.test(u);
  const volume = /^[mcl]/.test(u);
  const amount = Math.round(number(n) * (large ? 1000 : u === 'cl' ? 10 : 1) * 1000) / 1000;
  const label =
    amount >= 1000 ? amount / 1000 + (volume ? ' L' : ' kg') : amount + (volume ? ' ml' : ' g');
  return { amount, label };
}

// A manufacturer can include the brand plus corporate or variant words.
// Avoid appending the whole manufacturer when its brand phrase is already visible.
function sharesBrandPhrase(name: string, brand: string) {
  const tokens = words(brand).split(' ');
  if (tokens.length < 2) return false;
  const title = ' ' + words(name) + ' ';
  return tokens.slice(1).some((token, i) => {
    const pair = tokens[i] + ' ' + token;
    return pair.length >= 6 && title.includes(' ' + pair + ' ');
  });
}

function presentation(p: Suggestion) {
  const pack = /[$€£]|\b(?:mxn|usd|pesos?)\b/i.test(p.pack) ? '' : p.pack.trim();
  const matches = [...pack.matchAll(quantity), ...p.name.matchAll(quantity)].map((m) =>
    measure(m[1], m[2]),
  );
  const first = matches[0];
  const conflict = matches.some((m) => m.label !== first.label);
  const multi = [pack, p.name].some((s) =>
    /\d\s*[x×*]\s*\d|\d\s*(?:pzas?|piezas?|botellas?|latas?|pack)\b/i.test(s),
  );
  // Keep the context of multipacks. Never match them as individual bottles.
  const size = !multi && !conflict && first?.amount ? first : undefined;
  const name = size
    ? p.name
        .replace(quantity, '')
        .replace(/\(\s*\)|\s+/g, ' ')
        .trim()
        .replace(/(?:\s+de|[,\-–/])$/i, '')
        .trim() || p.name
    : p.name;
  const brand = p.brand.trim();
  const nameKey = compact(name);
  const brandKey = compact(brand);
  const extra = !conflict && !compact(name).includes(compact(pack)) ? pack : '';
  const labelPack = size?.label ?? extra;
  const suffix = labelPack && labelPack.length < 45 ? ' ' + labelPack : '';
  const max = 65 - suffix.length;
  let title = name;
  if (
    brandKey &&
    (nameKey === brandKey ||
      nameKey === brandKey + brandKey ||
      (nameKey.length >= 4 && words(brand).startsWith(words(name) + ' ')))
  )
    title = brand;
  else if (
    brandKey &&
    !nameKey.includes(brandKey) &&
    (name + ' ' + brand).length <= max &&
    !sharesBrandPhrase(name, brand)
  )
    title += ' ' + brand;
  const label = (title.length > max ? title.slice(0, max - 1).trimEnd() + '…' : title) + suffix;
  return { label, size, conflict, nameKey, brandKey, pack };
}

export function productLabel(p: Suggestion) {
  return presentation(p).label;
}

export function indexProduct(p: Suggestion) {
  const meta = presentation(p);
  const name = words(p.name);
  return {
    ...p,
    ...meta,
    nameWords: name,
    search: name + ' ' + words(p.brand) + ' ' + words(meta.pack),
  };
}
export type Entry = ReturnType<typeof indexProduct>;

function queryParts(q: string) {
  const unit = q.matchAll(quantity).next().value;
  const bare = unit ? null : /(?:^|\s)(\d+(?:[.,]\d+)?)(?=\s|$)/.exec(q);
  const requested = unit ? measure(unit[1], unit[2]) : undefined;
  const amount = bare ? number(bare[1]) : undefined;
  const part = unit || bare;
  const text = words(part ? q.replace(part[0], ' ').replace(/\bde\b/g, ' ') : q);
  const tokens = text.split(' ').filter(Boolean);
  return { requested, amount, text, tokens, key: compact(text) };
}

// Keep the barcode outside the text index. A size must never match GTIN digits.
export function findProducts(rows: readonly Entry[], value: string) {
  const q = fold(value);
  if (q.length < 3) return [];
  if (/^\d{7,}$/.test(q)) {
    if (/^(?:\d{8}|\d{12,14})$/.test(q)) {
      const code = q.padStart(14, '0');
      return rows.filter((p) => p.code.padStart(14, '0') === code);
    }
    return rows.filter((p) => p.code.startsWith(q));
  }

  const { requested, amount, text, tokens, key } = queryParts(q);
  if (!key && !requested && amount === undefined) return [];
  const exactSizes: Entry[][] = frequent.map(() => []);
  const byName: Entry[][] = [[], [], [], []];
  const byBrand: Entry[] = [];
  let named = false;
  for (const p of rows) {
    const exact =
      !!key && (p.nameKey === key || (p.nameKey === p.brandKey && p.nameKey.startsWith(key)));
    const inName = p.nameKey.includes(key) || tokens.every((t) => p.nameWords.includes(t));
    if (exact) named = true;
    if (!inName && !p.brandKey.includes(key) && !tokens.every((t) => p.search.includes(t))) continue;
    if (requested && p.size?.label !== requested.label) continue;
    if (amount !== undefined && p.size?.amount !== amount && !p.size?.label.startsWith(amount + ' '))
      continue;
    if (!inName) byBrand.push(p);
    else if (!p.size) byName[3].push(p);
    else if (exact) {
      const rank = frequent.indexOf(p.size.label);
      const matches = rank < 0 ? byName[0] : exactSizes[rank];
      if (p.nameKey === p.brandKey && p.nameKey !== key) matches.unshift(p);
      else matches.push(p);
    } else if (text && p.nameWords.startsWith(text)) byName[1].push(p);
    else byName[2].push(p);
  }
  // If a product family is named explicitly, don't substitute unrelated
  // beverages (or other products) from its manufacturer, even for a missing size.
  return [...exactSizes.flat(), ...byName.flat(), ...(named ? [] : byBrand)];
}

export function availableSizes(rows: readonly Entry[]) {
  const sizes = new Set<string>();
  for (const p of rows) if (p.size) sizes.add(p.size.label);
  return [...frequent.filter((s) => sizes.delete(s)), ...sizes];
}

export function lookup(rows: readonly Suggestion[], value: string) {
  // Also accept the original (not indexed) suggestions passed by older callers.
  return findProducts(
    rows.map((p) => ('nameKey' in p ? (p as Entry) : indexProduct(p))),
    value,
  ).slice(0, 12);
}
