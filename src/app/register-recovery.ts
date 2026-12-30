import {retailPrice} from './retail-model';
import { installationId, type initial, type Line, type Branch } from './model';
import { permits } from './permissions';
import { priced, operator } from './phase3';
import { unitField } from './units';
import { isPendingTerminal, type PendingTerminal } from './payment-draft';

type SavedCart = { branch: string; box: string; lines: PendingTerminal['lines'] };
export type TerminalIntent = PendingTerminal & { branch: string; box: string; shiftId?: string };
type Recovery = {
  revision: string;
  carts: SavedCart[];
  terminal?: TerminalIntent;
};
export type RegisterState = ReturnType<typeof initial> & { recovery?: Recovery };
type Carts = Record<string, Line[]>;
export const cartKey = (register: string) => 'point.carts.1/' + register;
const branchId = (b: Branch) => (b as Branch & { remoteId?: string }).remoteId ?? b.name;
export const basket = (lines: PendingTerminal['lines']) =>
  lines.map(({ id, qty, price, unit, manualDiscount,retail,pack }) => ({ id, qty, price, ...unitField({ unit }), ...(manualDiscount ? {manualDiscount} : {}),...(retail?{retail:true}:{}),...(pack?{pack:{code:pack.code,count:pack.count,size:pack.size,price:pack.price}}:{}) }));

export function captureCarts(state: RegisterState, carts: Carts, replacement?: Line[]) {
  const saved: SavedCart[] = [];
  for (const [key, cart] of Object.entries(carts)) {
    const lines = replacement && key === state.active + '-' + state.till ? replacement : cart;
    if (!lines.length) continue;
    const [i, j] = key.split('-').map(Number);
    const b = state.branches[i];
    saved.push({ branch: branchId(b), box: b.boxes[j].name, lines: basket(lines) });
  }
  return saved;
}

// A scan only writes the small cart list. The register transaction (sale, hold,
// quote, etc.) checkpoints the NEXT carts and rotates the revision in the same
// write as the outbox. A crash before removing the old scan cannot revive it.
export function saveScan(storage: Storage, register: string, state: RegisterState, carts: Carts) {
  storage.setItem(
    cartKey(register),
    JSON.stringify({
      revision: state.recovery?.revision ?? state.anchor,
      carts: captureCarts(state, carts),
    }),
  );
}

export function checkpoint(
  state: RegisterState,
  carts: Carts,
  terminal?: TerminalIntent,
  next?: Line[],
): Recovery {
  return { revision: installationId(), carts: captureCarts(state, carts, next), terminal };
}

export function savedCarts(storage: Storage, register: string, state: RegisterState): SavedCart[] {
  const raw = storage.getItem(cartKey(register));
  const scans = raw && JSON.parse(raw);
  return scans && scans.revision === (state.recovery?.revision ?? state.anchor)
    ? scans.carts
    : (state.recovery?.carts ?? []);
}

export function restoreCarts(storage: Storage, register: string, state: RegisterState) {
  const carts: Carts = {};
  let changed = false;
  const saved = savedCarts(storage, register, state);
  if (!Array.isArray(saved)) throw Error('Respaldo de caja incompleto.');
  for (const cart of saved) {
    const i = state.branches.findIndex((b) => branchId(b) === cart.branch);
    const b = state.branches[i];
    const j = b?.boxes.findIndex((box) => box.name === cart.box);
    const key = i + '-' + j;
    if (!b || j < 0 || carts[key] || !Array.isArray(cart.lines) || !cart.lines.length)
      throw Error('Revisa la sucursal y la caja del ticket recuperado.');
    const products = new Map(b.products.map((p) => [p.id, p]));
    carts[key] = cart.lines.map(({ id, qty, unit, price, manualDiscount,pack }) => {
      const p = products.get(id);
      if (!p || p.archived || p.unit !== unit || !Number.isSafeInteger(qty) || qty < 1)
        throw Error('Revisa los productos del ticket recuperado.');
      products.delete(id);
      const option=pack&&p.retail?.packs.find(x=>x.code===pack.code&&x.size===pack.size);
      const line = retailPrice(b, p, qty,option?pack:undefined, manualDiscount && permits(operator(state), 'discounts') ? manualDiscount : undefined);
      if(pack&&(!option||option.price!==pack.price))changed=true;
      if (line.price !== price) changed = true;
      return line;
    });
  }
  const terminal = state.recovery?.terminal;
  if (
    terminal &&
    (!isPendingTerminal(terminal) ||
      !state.branches.some(
        (b) => branchId(b) === terminal.branch && b.boxes.some((t) => t.name === terminal.box),
      ))
  )
    throw Error('No se pudo verificar el cobro pendiente.');
  return { carts, changed, terminal };
}
