import { productNameLimit } from './product-label';

export type Suggestion = { code: string; name: string; category: string };

// This is only an eligibility check. The server validates again and requires
// agreement by independent businesses before it can return a suggestion.
export function commercialCode(code: string) {
  if (!/^(?:[0-9]{8}|[0-9]{12,14})$/.test(code) || /^([0-9])\1+$/.test(code)) return false;
  let sum = 0;
  for (let i = code.length - 1; i >= 0; i--) {
    sum += Number(code[i]) * ((code.length - i) % 2 ? 1 : 3);
  }
  if (sum % 10) return false;
  if (code.length === 8) return !/^(?:0|2|952)/.test(code) && code.slice(0, 3) < '977';
  if (code.length === 14 && code[0] === '9') return false;
  const ean = code.slice(-13).padStart(13, '0');
  return !/^(?:2|02|04|00000|951|952)/.test(ean) && ean.slice(0, 3) < '980';
}

export function mayShare(product: Suggestion & { id?: number; unit?: string }) {
  return !product.id && !product.unit && !!product.name.trim() && commercialCode(product.code.trim());
}

// Use only quantities explicitly stated in the community name. Keep labels
// unchanged when selected. A multipack is not a single bottle of the same size.
export function packSize(name: string) {
  if (/\d\s*[x×*]\s*\d|\d\s*(?:pzas?|piezas?|botellas?|latas?|pack)\b/i.test(name)) return '';
  const measures = new Set<string>();
  for (const [, value, unit] of name.matchAll(
    /(\d+(?:[.,]\d+)?)\s*(mililitros?|ml|cl|litros?|lts?|l|kilogramos?|kilos?|kg|gramos?|grs?|g)\b/gi,
  )) {
    const amount =
      Number(value.replace(',', '.')) * (/^[kl]/i.test(unit) ? 1000 : /^cl$/i.test(unit) ? 10 : 1);
    if (amount <= 0 || !Number.isFinite(amount)) return '';
    const volume = /^[mcl]/i.test(unit);
    const n = Math.round(amount * 1000) / 1000;
    measures.add(n >= 1000 ? n / 1000 + (volume ? ' L' : ' kg') : n + (volume ? ' ml' : ' g'));
  }
  return measures.size === 1 ? [...measures][0] : '';
}

const validText = (s: unknown, limit: number): s is string =>
  typeof s === 'string' && !!s.trim() && s.length <= limit && !/\p{Cc}/u.test(s);

export function communityRows(data: unknown, query: string) {
  if (!Array.isArray(data) || data.length > 80) throw Error('Respuesta de catálogo no válida');
  const exact = /^(?:\d{8}|\d{12,14})$/.test(query);
  const result: (Suggestion & { size: string })[] = [];
  for (const row of data) {
    if (
      !row ||
      typeof row.code !== 'string' ||
      !commercialCode(row.code) ||
      !validText(row.name, productNameLimit) ||
      !validText(row.category, 100)
    )
      continue;
    if (exact && query.padStart(14, '0') !== row.code.padStart(14, '0')) continue;
    result.push({ code: row.code, name: row.name, category: row.category, size: packSize(row.name) });
  }
  return result;
}
