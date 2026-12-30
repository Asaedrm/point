import { money, type Branch, type Line, type Product } from './model';
import { priced, available } from './phase3';
import { lineAmount, sameBarcode, type PackLine } from './units';

export type Pack = { code: string; name: string; size: number; price: number };
export type Retail = {
  packs: Pack[];
  minMargin?: number;
  wholesaleQty: number;
  wholesalePrice: number;
  deposit: number;
  plu: string;
};
export type Container = { id: number; returned: number; paid: number; deposit: number };
export type ContainerSale = Container & { name: string; qty: number; pending: number };
export type ContainerRecord = ContainerSale & {
  ticket: number;
  ref: string;
  at: number;
  version: number;
};
export type ContainerReport = { liability: number; pending: number; containers: ContainerRecord[] };
export type RetailCommand =
  | { action: 'configure'; id: number; version: number; retail: Retail }
  | {
      action: 'return';
      id: number;
      ref: string;
      version: number;
      paid: number;
      pending: number;
      box: string;
      shiftId: string;
    };
export const emptyRetail = (): Retail => ({
  packs: [],
  minMargin: 0,
  wholesaleQty: 0,
  wholesalePrice: 0,
  deposit: 0,
  plu: '',
});
export const hasRetail = (p: Product) =>
  !!(p.retail?.packs?.length || p.retail?.wholesaleQty || p.retail?.deposit);
export const packContents = (l: Pick<Line, 'pack'>) => (l.pack ? l.pack.count * l.pack.size : 0);
export const packText = (l: Line) =>
  l.pack
    ? l.pack.count +
      ' × ' +
      (l.pack.name || 'Paquete') +
      ' de ' +
      l.pack.size +
      ' · ' +
      money(l.pack.price) +
      ' c/u' +
      (l.qty > packContents(l) ? ' + ' + (l.qty - packContents(l)) + ' sueltas' : '')
    : '';
export function retailPrice(
  b: Branch,
  p: Product,
  qty: number,
  pack?: PackLine,
  discount?: number,
): Line {
  const base = priced(b, p, qty);
  const tier =
    !p.unit && p.retail?.wholesaleQty && qty >= p.retail.wholesaleQty ? p.retail.wholesalePrice : 0;
  const rate = tier && tier < base.price ? tier : 0;
  const line = rate ? { ...base, regularPrice: p.price, price: rate, promotion: 'Mayoreo' } : base;
  if (discount) {
    Object.assign(line, priced(b, p, qty, discount));
    if (rate) {
      line.price = Math.max(1, Math.round((rate * (100 - discount)) / 100));
      line.promotion = 'Mayoreo · Descuento manual ' + discount + ' %';
    }
  }
  if (pack) {
    if (discount) throw Error('Quita el descuento manual antes de agregar un paquete.');
    const option = p.retail?.packs.find((x) => x.code === pack.code);
    if (
      !option ||
      option.size !== pack.size ||
      !Number.isSafeInteger(pack.count) ||
      pack.count < 1 ||
      pack.count * pack.size > qty
    )
      throw Error('Revisa la presentación y la cantidad de piezas.');
    line.pack = { ...option, count: pack.count };
    line.regularPrice = p.price;
  }
  if (pack || tier || p.retail?.deposit) line.retail = true;
  return line;
}

export function marginError(p: Product, l: Line) {
  const minimum = p.retail?.minMargin ?? 0;
  if (!minimum || p.cost == null) return '';
  const whole = packContents(l);
  if (
    (l.qty > whole && l.price * (100 - minimum) < 100 * p.cost) ||
    (l.pack && l.pack.price * (100 - minimum) < 100 * p.cost * l.pack.size)
  )
    return (
      'El precio de ' +
      p.name +
      ' está por debajo del margen mínimo. Revisa la presentación o el descuento.'
    );
  return '';
}

export function checkRetail(shop: Branch, p: Product, r: Retail) {
  const min = r.minMargin ?? 0,
    positive = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 99_999_999_999;
  if (!Number.isInteger(min) || min < 0 || min > 99) throw Error('Indica un margen entero de 0 a 99 %.');
  if (min && p.price * (100 - min) < 100 * p.cost)
    throw Error('El precio actual queda por debajo del margen mínimo.');
  if (
    r.plu &&
    (!p.unit ||
      !/^\d{5}$/.test(r.plu) ||
      shop.products.some((x) => x.id !== p.id && x.retail?.plu === r.plu))
  )
    throw Error('El PLU debe tener cinco dígitos y ser único en la sucursal.');
  if (p.unit && (r.packs.length || r.deposit || r.wholesaleQty || r.wholesalePrice))
    throw Error('Las presentaciones y los envases se configuran por pieza.');
  if (r.deposit !== 0 && !positive(r.deposit)) throw Error('Revisa el depósito por envase.');
  if (r.wholesaleQty || r.wholesalePrice) {
    if (
      !Number.isInteger(r.wholesaleQty) ||
      r.wholesaleQty < 2 ||
      r.wholesaleQty > 999999 ||
      !positive(r.wholesalePrice) ||
      r.wholesalePrice >= p.price
    )
      throw Error('Indica desde cuántas piezas y un precio de mayoreo menor al normal.');
    if (min && r.wholesalePrice * (100 - min) < 100 * p.cost)
      throw Error('El mayoreo queda por debajo del margen mínimo.');
  }
  if (r.packs.length > 12) throw Error('Puedes configurar hasta 12 presentaciones.');
  for (const [i, v] of r.packs.entries()) {
    if (
      !v.name ||
      v.name.length > 40 ||
      !v.code ||
      v.code.length > 80 ||
      !Number.isInteger(v.size) ||
      v.size < 2 ||
      v.size > 999999 ||
      !positive(v.price)
    )
      throw Error('Revisa nombre, código, piezas y precio del paquete ' + (i + 1) + '.');
    if (v.price < v.size) throw Error('Cada pieza debe valer al menos un centavo.');
    if (min && v.price * (100 - min) < 100 * p.cost * v.size)
      throw Error(v.name + ' queda por debajo del margen mínimo.');
    if (
      shop.products.some(
        (x) =>
          sameBarcode(x.code, v.code) ||
          (x.id !== p.id && x.retail?.packs.some((a) => sameBarcode(a.code, v.code))),
      ) ||
      r.packs.slice(0, i).some((a) => sameBarcode(a.code, v.code))
    )
      throw Error('El código ' + v.code + ' ya está en uso.');
  }
  return r;
}
export function labelFor(products: Product[], code: string) {
  if (!/^2[01]\d{11}$/.test(code)) return;
  const p = products.find((x) => x.unit && x.retail?.plu === code.slice(2, 7));
  if (!p) return;
  const digit = code.split('').reduce((n, v, i) => n + Number(v) * (i % 2 === 1 ? 3 : 1), 0);
  if (digit % 10 !== 0) throw Error('Etiqueta de báscula inválida. Verifica el dígito de control.');
  const value = Number(code.slice(7, 12));
  if (value < 1) throw Error('La etiqueta indica cero. Vuelve a pesar el producto.');
  return { p, amount: code.startsWith('21'), value };
}

export const readingExpiry = 10_000;
export type Reading = { grams: number; net: boolean; at: number };
export function scaleReading(raw: string, at = Date.now()): Reading {
  if (raw.length > 64) throw Error('La trama de la báscula es demasiado larga.');
  const frame = raw.trim().match(/^ST,\s*(GS|NT),\s*\+?\s*(\d{1,6}(?:[.,]\d{1,3})?)\s*(kg|g)$/i);
  if (!frame) throw Error('Espera un peso estable en gramos o kilogramos. Revisa la unidad y la trama.');
  frame[2] = frame[2].replace(',', '.');
  const kg = frame[3].toLowerCase() === 'kg';
  const grams = Math.round(Number(frame[2]) * (kg ? 1000 : 1));
  if (grams <= 0 || grams > 999999 || grams / (kg ? 1000 : 1) !== Number(frame[2]))
    throw Error('El peso debe ser de 1 a 999999 gramos enteros.');
  return { grams, net: frame[1].toUpperCase() === 'NT', at };
}
export function netReading(reading: Reading | undefined, tare: number | null, at = Date.now()) {
  if (!reading || at < reading.at || at - reading.at >= readingExpiry)
    throw Error('La lectura caducó. Pesa el producto de nuevo.');
  if (tare == null || !Number.isInteger(tare) || tare < 0 || tare >= reading.grams)
    throw Error('La tara en gramos debe ser menor que el peso bruto.');
  if (reading.net && tare) throw Error('La báscula ya aplicó la tara.');
  return reading.grams - tare;
}

// Evaluate the nearest representable quantity at every promotion threshold.
// Actual integer-g or ml totals must still be priced by the normal sales engine.
export function amountLine(shop: Branch, p: Product, amount: number, discount?: number, prior = 0) {
  if (!p.unit || !Number.isSafeInteger(amount) || amount < 1)
    throw Error('Indica un importe positivo en pesos.');
  const starts = [
    ...new Set([
      prior + 1,
      ...(shop.promotions ?? []).filter((v) => v.productId === p.id && v.min > prior).map((v) => v.min),
    ]),
  ]
    .filter((n) => n <= 999999)
    .sort((a, b) => a - b);
  const target = amount + (prior ? lineAmount(priced(shop, p, prior, discount)) : 0);
  let best: Line | undefined;
  let difference = Infinity;
  for (const [i, start] of starts.entries()) {
    const end = (starts[i + 1] ?? 1_000_000) - 1;
    const rate = priced(shop, p, start, discount).price;
    const estimate = (1000 * target) / rate;
    if (estimate > 999999.5 && end === 999999) continue;
    const qty = Math.min(end, Math.max(start, Math.round(estimate)));
    const line = priced(shop, p, qty, discount);
    const delta = Math.abs(lineAmount(line) - target);
    if (lineAmount(line) > 0 && delta < difference) {
      best = line;
      difference = delta;
    }
  }
  if (!best) throw Error('El importe no corresponde a una cantidad válida.');
  return best;
}
export function checkLabel(shop: Branch, p: Product, value: number, amount: boolean, current?: Line) {
  const prior = current?.qty ?? 0;
  const l = amount
    ? amountLine(shop, p, value, current?.manualDiscount, prior)
    : priced(shop, p, value + prior, current?.manualDiscount);
  if (amount && lineAmount(l) !== value + (current ? lineAmount(current) : 0))
    throw Error(
      'El importe impreso no coincide con el precio vigente al gramo. Revisa el precio y vuelve a pesar.',
    );
  if (l.qty > available(shop, p) || l.qty > 999999 || lineAmount(l) < 1)
    throw Error('Revisa el peso, el precio y las existencias.');
  return l;
}
export function containerTotal(items: Container[]) {
  return items.reduce((n, c) => n + c.deposit * c.paid, 0);
}
