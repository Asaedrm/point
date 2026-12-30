// Storage and sync use integers. Prices are always MXN cents per selling unit.
export type Measure = 'kg' | 'L';
export type Measured = { unit?: Measure };
export type PricedQuantity = Measured & { qty: number; price: number };
export const scale = (item: Measured) => (item.unit ? 1000 : 1);
export const fromBase = (item: Measured, qty: number) => qty / scale(item);
export const displayQty = (item: Measured, qty: number) =>
  item.unit ? fromBase(item, qty) + ' ' + item.unit : String(qty);
export const perUnit = (item: Measured) => (item.unit ? '/' + item.unit : '');
export const unitField = ({ unit }: Measured) => (unit ? { unit } : {});

export function toBase(item: Measured, value: number) {
  const qty = Math.round(value * scale(item));
  if (!Number.isFinite(value) || value < 0 || fromBase(item, qty) !== value)
    throw Error(
      item.unit ? 'Usa hasta tres decimales para la cantidad.' : 'Escribe una cantidad entera.',
    );
  if (qty > 999999) throw Error('La cantidad máxima es ' + displayQty(item, 999999) + '.');
  return qty;
}

export function subtotal(item: Measured, qty: number, cents: number) {
  if (!item.unit) return qty * cents;
  // Split large values so qty * cents never loses a half-cent to float precision.
  return Math.floor(cents / 1000) * qty + Math.floor(((cents % 1000) * qty + 500) / 1000);
}
export const lineAmount = (line: PricedQuantity) => subtotal(line, line.qty, line.price);
export const refundValue = (line: PricedQuantity, left: number, qty: number) =>
  subtotal(line, left, line.price) - subtotal(line, left - qty, line.price);

export function sameBarcode(a: string, b: string) {
  const key = (s: string) => (/^0[0-9]{12}$/.test(s) ? s.slice(1) : s);
  return !!a && !!b && key(a) === key(b);
}
