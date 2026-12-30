import { amount, change, installationId, money, type Branch, type Line, type Till } from './model';
import { available, pickLots, priced } from './phase3';
import { basket } from './register-recovery';
import { checkTicketLines, exceedsPosBytes } from './ticket-limits';
import { displayQty, lineAmount } from './units';
import { type CreditIntent, matchesCredit } from './credit-model';

export type Reservation = {
  id: number;
  account: number;
  box: string;
  shiftId: string;
  amount: number;
  remaining: number;
  expires: number;
  next: number;
  due: string;
  mine?: boolean;
};
export type LocalReserve = Reservation & {
  branch: string;
  serverAt: number;
  deviceAt: number;
  latest: number;
};
export type ContinuityAction =
  | {
      action: 'reserve';
      account: number;
      version: number;
      box: string;
      shiftId: string;
      amount: number;
      due: string;
    }
  | { action: 'release'; id: number; next: number }
  | {
      action: 'consent';
      account: number;
      version: number;
      enabled: boolean;
      startHour: number;
      endHour: number;
    }
  | { action: 'remind'; account: number; version: number; message: string }
  | { action: 'dispute'; account: number; version: number; ticket: number; question: string }
  | { action: 'resolve'; account: number; version: number; id: number; answer: string };

export function reserveDevice(store: Storage, key: string, branch: string, create = false) {
  const field = 'point.reserve.device.1/' + key + '/' + branch;
  let device = store.getItem(field);
  if (!device && create) {
    const fresh = installationId() + installationId();
    store.setItem(field, fresh);
    device = store.getItem(field);
    if (device !== fresh) throw Error('No se pudo preparar el dispositivo.');
  }
  if (!device || !/^[A-Za-z0-9_-]{32,100}$/.test(device))
    throw Error('Usa el equipo que reservó el cupo. Conserva sus datos hasta conciliar.');
  return device;
}

// Only identifiers and control amounts belong in the offline copy. Never persist
// the customer alias, the staff name or the device credential in a receipt or queue.
export function localReserve(
  branch: string,
  r: Reservation,
  serverAt: number,
  at = Date.now(),
): LocalReserve {
  if (
    ![r.id, r.account, r.amount, r.next, r.expires, serverAt, at].every(
      (v) => Number.isSafeInteger(v) && v > 0,
    ) ||
    !Number.isSafeInteger(r.remaining) ||
    r.remaining < 0 ||
    r.remaining > r.amount ||
    !r.box ||
    !r.shiftId ||
    !/^\d{4}-\d\d-\d\d$/.test(r.due)
  )
    throw Error('No se pudo verificar el cupo.');
  return {
    branch,
    id: r.id,
    account: r.account,
    box: r.box,
    shiftId: r.shiftId,
    amount: r.amount,
    remaining: r.remaining,
    next: r.next,
    due: r.due,
    expires: r.expires,
    serverAt,
    deviceAt: at,
    latest: at,
  };
}
export function reserveBlock(r: LocalReserve, box: Till, total: number, time = Date.now()) {
  if (!box.open || r.box !== box.name || !box.shiftId || r.shiftId !== box.shiftId)
    return 'Corresponde a otra caja o turno.';
  if (time < r.latest || time < r.deviceAt) return 'El reloj del equipo cambió. Conecta y actualiza.';
  if (time - r.deviceAt + r.serverAt >= r.expires)
    return 'El cupo venció. Sincroniza antes de liberarlo.';
  if (r.remaining < total || !r.remaining) return 'Cupo insuficiente para este ticket.';
  return '';
}
export const reserveFolio = (id: number, seq: number) => 'R' + id + '-' + seq;
export const visibleExpiry = (r: LocalReserve) => r.deviceAt + r.expires - r.serverAt;

export function provisionalReceipt(branch: string, r: LocalReserve, lines: Line[], time: number) {
  return [
    branch,
    'Fiado provisional · ' + reserveFolio(r.id, r.next),
    new Date(time).toLocaleString('es-MX') + ' · ' + r.box,
    ...lines.map((l) => displayQty(l, l.qty) + ' × ' + l.name + ' · ' + money(lineAmount(l))),
    'Total fiado ' + money(amount(lines)),
    'Vence el ' + r.due,
    'Pendiente de sincronizar. Conserva este folio.',
    'Sin validez fiscal',
  ].join('\n');
}

// Called on an isolated clone. The caller commits stock, quota, queue and cart in one write.
export function prepareReservation(
  shop: Branch,
  till: Till,
  lines: Line[],
  r: LocalReserve,
  time = Date.now(),
) {
  const total = amount(lines);
  const blocked = reserveBlock(r, till, total, time);
  if (blocked) throw Error(blocked);
  checkTicketLines(lines);
  if (
    !shop.boxes.includes(till) ||
    shop.lanActive ||
    !Number.isSafeInteger(total) ||
    total < 1 ||
    new Set(lines.map((l) => l.id)).size !== lines.length
  )
    throw Error('Revisa el ticket y el turno.');
  const items = lines.map((l) => {
    const p = shop.products.find((x) => x.id === l.id && !x.archived);
    if (
      l.manualDiscount ||
      !p ||
      p.unit !== l.unit ||
      !Number.isSafeInteger(l.qty) ||
      l.qty < 1 ||
      lineAmount(l) < 1 ||
      priced(shop, p, l.qty).price !== l.price ||
      available(shop, p) < l.qty
    )
      throw Error('Revisa precios y existencias. El cupo no admite descuentos manuales.');
    return p as typeof p & { version?: number };
  });
  const op: CreditIntent = {
    branch: r.branch,
    path: 'sales',
    body: {
      ref: 'PT1' + installationId().toUpperCase(),
      requestId: installationId(),
      box: r.box,
      shiftId: r.shiftId,
      lines: basket(lines),
      payments: { Efectivo: 0 },
      received: 0,
      credit: {
        id: r.account,
        due: r.due,
        reservation: r.id,
        seq: r.next,
        createdAt: r.serverAt + time - r.deviceAt,
      },
    },
  };
  if (exceedsPosBytes({ ...op.body, credit: { ...op.body['credit'], device: '0'.repeat(100) } }))
    throw Error('Divide el ticket antes de fiar.');
  const folio = reserveFolio(r.id, r.next);
  for (const [i, p] of items.entries()) {
    const qty = lines[i].qty;
    pickLots(shop, p, qty);
    change(shop, p, -qty, 'Fiado provisional ' + folio, time);
    p.version = (p.version ?? 1) + 1;
  }
  return {
    op,
    receipt: provisionalReceipt(shop.name, r, lines, time),
    reservation: { ...r, remaining: r.remaining - total, next: r.next + 1, latest: time },
  };
}
export function matchesReservation(op: CreditIntent, sale: any) {
  const credit = op.body['credit'];
  return (
    matchesCredit(op, sale) && sale.credit.provisional === reserveFolio(credit.reservation, credit.seq)
  );
}
