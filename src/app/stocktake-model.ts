import { change, type Product, type initial } from './model';
import { allowed, available, logEvent, untracked } from './phase3';
import { displayQty, sameBarcode } from './units';

type State = ReturnType<typeof initial>;
export type CountLine = Pick<Product, 'id' | 'code' | 'name'> & {
  expected: number;
  qty: number;
  version?: number;
  stale?: boolean;
};
export type StocktakeFields = { stocktake?: CountLine[] };
export const maxCount = 999999;

export function canManageStock(state: State, page: string) {
  const employee = state.team.find((e) => e.active && e.id === state.operator);
  return !!employee && (page === 'conteo' || page === 'etiquetas') && allowed(employee.role, page, employee.permissions);
}

function active(state: State) {
  if (!canManageStock(state, 'conteo')) throw Error('Se necesita un encargado para contar inventario.');
  return state.branches[state.active];
}

// A reader may supply the UPC-A representation of an EAN-13 with a leading zero.
export function byBarcode(products: Product[], raw: string) {
  const code = raw.trim();
  if (!code) return;
  return products.find((p) => !p.archived && sameBarcode(p.code, code));
}

function valid(qty: number) {
  return Number.isSafeInteger(qty) && qty >= 0 && qty <= maxCount;
}
type CountedProduct = Product & { version?: number };
function changed(p: CountedProduct, line: CountLine) {
  // A new lot or an exchange can change the inventory without changing its total.
  return (
    line.stale === true ||
    p.version !== line.version ||
    p.code !== line.code ||
    p.stock !== line.expected
  );
}
export function setCount(state: State, p: CountedProduct, qty: number, recount = false) {
  const b = active(state);
  if (!b.products.includes(p) || p.archived) throw Error('El producto no está activo en esta sucursal.');
  if (!valid(qty)) throw Error('Indica una cantidad de 0 a ' + displayQty(p, maxCount) + '.');
  const previous = b.stocktake?.find((l) => l.id === p.id);
  if (!previous && p.version !== undefined && (b.stocktake?.length ?? 0) >= 500)
    throw Error('Confirma el conteo de 500 productos antes de iniciar otro.');
  if (previous && !recount && changed(p, previous))
    throw Error('Cambió el inventario. Vuelve a contar ' + p.name + '.');
  const line: CountLine = { id: p.id, name: p.name, code: p.code, expected: p.stock, qty };
  if (p.version !== undefined) line.version = p.version;
  b.stocktake = [line, ...(b.stocktake ?? []).filter((l) => l.id !== p.id)];
  return line;
}

export function forgetCount(state: State, id: number) {
  const b = active(state);
  b.stocktake = b.stocktake?.filter((l) => l.id !== id);
  if (!b.stocktake?.length) delete b.stocktake;
}

function totals() {
  return { pieces: 0, kg: 0, L: 0 };
}
function summary(values: ReturnType<typeof totals>) {
  const parts = [];
  if (values.pieces) parts.push(values.pieces + ' uds.');
  for (const unit of ['kg', 'L'] as const)
    if (values[unit]) parts.push(displayQty({ unit }, values[unit]));
  return parts.join(' · ') || '0';
}

export function reviewCount(state: State) {
  const b = active(state);
  const products = new Map(b.products.map((p) => [p.id, p]));
  const seen = new Set<number>();
  const missing = totals(),
    extra = totals(),
    units = totals();
  let adjustments = 0;
  const rows = (b.stocktake ?? []).map((line) => {
    const p = products.get(line.id);
    const floor = p ? p.stock - untracked(b, p) : 0;
    const difference = line.qty - line.expected;
    const stale = !!p && changed(p, line);
    const issue =
      !p || p.archived
        ? 'Producto inactivo. Quítalo del conteo.'
        : seen.has(line.id)
          ? 'Entrada duplicada. Quita este producto y cuéntalo de nuevo.'
          : stale
            ? 'Cambió el inventario. Vuelve a contar este producto.'
            : !valid(line.qty) || !Number.isSafeInteger(difference)
              ? 'Revisa la cantidad.'
              : line.qty < floor
                ? 'Hay ' +
                  displayQty(p, floor) +
                  (p.unit ? '' : ' unidades') +
                  ' en lotes. Revisa las mermas o corrige el conteo.'
                : difference < 0 && -difference > available(b, p)
                  ? 'Hay existencias reservadas para pedidos. Revisa las entregas antes de ajustar.'
                  : '';
    seen.add(line.id);
    const key = p?.unit ?? 'pieces';
    units[key] += line.qty;
    if (difference > 0) extra[key] += difference;
    if (difference < 0) missing[key] -= difference;
    if (difference !== 0) adjustments++;
    return { line, p, difference, issue, stale, floor };
  });
  return {
    rows,
    missing: missing.pieces,
    extra: extra.pieces,
    units: units.pieces,
    adjustments,
    counted: summary(units),
    differences: adjustments
      ? 'Faltan ' + summary(missing) + ' · Sobran ' + summary(extra)
      : 'Sin diferencias',
    blocked: rows.some((r) => !!r.issue),
  };
}

export function discardCount(state: State) {
  const b = active(state);
  if (!b.stocktake?.length) throw Error('No hay un conteo en curso.');
  logEvent(state, 'Conteo descartado', b.stocktake.length + ' productos sin aplicar');
  delete b.stocktake;
}

export function applyCount(state: State) {
  const b = active(state);
  const { rows, blocked, differences, adjustments } = reviewCount(state);
  if (!rows.length) throw Error('Agrega un producto para confirmar el conteo.');
  if (blocked) throw Error('Corrige los productos marcados antes de confirmar.');
  // All lines must pass before the first movement, even when another item is unchanged.
  const at = Date.now();
  for (const { p, difference } of rows) if (difference) change(b, p!, difference, 'Conteo físico', at);
  logEvent(
    state,
    'Conteo físico',
    rows.length + ' productos · ' + adjustments + ' ajustes · ' + differences,
  );
  delete b.stocktake;
  return adjustments;
}
