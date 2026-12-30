import { type Branch, type Product, type Till } from './model';
import type { CatalogRow } from './counter-catalog';
import type { CashRequest } from './cash-panel';
import { expense, ledger } from './operations-model';
import { type CashMove } from './counter-model';
import { unitField } from './units';

export type BatchAction = { action: 'import'; rows: CatalogRow[] } | { action: 'undo'; id: number };
export function localBatch(shop: Branch, actor: string, action: BatchAction) {
  const history = (shop.localBatches ??= []);
  const at = Date.now();
  if (action.action === 'import') {
    let id = shop.products.reduce((max, p) => Math.max(max, p.id), 0);
    const rows: Product[] = action.rows.map((p) => ({ ...p, id: ++id, cost: p.cost ?? 0, image: '' }));
    history.unshift({
      id: history.length + 1,
      at,
      actor,
      count: rows.length,
      products: structuredClone(rows),
      undone: false,
    });
    shop.products.unshift(...rows);
    for (const p of rows)
      if (p.stock)
        shop.changes.unshift({
          at,
          name: p.name,
          qty: p.stock,
          ...unitField(p),
          reason: 'Importación de catálogo',
        });
    return rows.length;
  }
  const batch = history.find((b) => b.id === action.id);
  if (!batch || batch.undone) throw Error('Ya se revirtió esta importación.');
  for (const product of batch.products) {
    const id = product.id;
    if (
      JSON.stringify(shop.products.find((p) => p.id === id)) !== JSON.stringify(product) ||
      shop.changes.some(
        (c) => c.name === product.name && c.at >= batch.at && c.reason !== 'Importación de catálogo',
      ) ||
      shop.favorites?.includes(id) ||
      shop.promotions?.some((p) => p.productId === id) ||
      shop.lots?.some((l) => l.productId === id) ||
      [
        ...shop.sales,
        ...(shop.paused ?? []),
        ...(shop.layaways ?? []),
        ...(shop.quotes ?? []),
        ...(shop.operations?.orders ?? []),
      ].some((s) => s.lines.some((l) => l.id === id))
    )
      throw Error('No puedes revertir un lote que ya se modificó o utilizó.');
  }
  for (const p of batch.products) {
    const product = shop.products.find((x) => x.id === p.id)!;
    if (product.stock)
      shop.changes.unshift({
        at,
        name: p.name,
        qty: -p.stock,
        ...unitField(p),
        reason: 'Reversión de importación',
      });
    shop.products.splice(shop.products.indexOf(product), 1);
  }
  batch.undone = true;
  return batch.count;
}
export function localCash(
  shop: Branch,
  till: Till,
  actor: string,
  anchor: number,
  op: Exclude<CashRequest, { action: 'count' }>,
) {
  if (!till.open || !shop.boxes.includes(till)) throw Error('Selecciona una caja abierta.');
  if (op.action !== 'in' && op.amount > till.cash + till.float)
    throw Error('Falta efectivo en la caja.');
  if (op.action === 'expense')
    expense((shop.operations ??= ledger(shop, anchor)), op.category!, op.concept, op.amount);
  const moves = (shop.localMovements ??= []);
  const move: CashMove = {
    at: Date.now(),
    actor,
    id: moves.length + 1,
    kind: op.action,
    amount: op.amount,
    box: till.name,
    shiftId: 'demo',
    category: op.category,
    concept: op.concept,
  };
  moves.unshift(move);
  till.cash += op.action === 'in' ? op.amount : -op.amount;
  return move;
}
