import type { Product } from './model';

// Internal numbers only. The leading 2 avoids the UPC-A / EAN-13 leading zero alias.
// Incrementing on collision also works offline and with a repeated random seed.
export function generateBarcode(products: readonly Product[]): string {
  const taken = new Set(products.map((p) => p.code.trim()));
  const seed = crypto.getRandomValues(new Uint8Array(11)).reduce((n, b) => n * 10 + (b % 10), 0);
  for (let i = 0; i <= taken.size; i++) {
    const body = '2' + String((seed + i) % 100_000_000_000).padStart(11, '0');
    const sum = Array.from(body).reduce((v, digit, j) => v + Number(digit) * (j % 2 ? 3 : 1), 0);
    const code = body + ((10 - (sum % 10)) % 10);
    if (!taken.has(code)) return code;
  }
  throw Error('No se pudo generar un código disponible.');
}
