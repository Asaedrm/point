import { orderTotal, stages, type RemoteOrder } from './market';

// Same fields and order as the server's idempotency check. No customer data,
// product descriptions, credentials or card information belong in this record.
export type PendingOrder = Pick<RemoteOrder, 'id' | 'channel'> & {
  lines: Pick<RemoteOrder['lines'][number], 'id' | 'qty' | 'price'>[];
};

function validLines(lines: PendingOrder['lines']) {
  return (
    Array.isArray(lines) &&
    lines.length > 0 &&
    lines.length <= 500 &&
    lines.every((line) =>
      [line?.id, line?.qty, line?.price].every((n) => Number.isSafeInteger(n) && n > 0),
    ) &&
    new Set(lines.map((line) => line.id)).size === lines.length &&
    Number.isSafeInteger(orderTotal(lines))
  );
}

export function confirmedOrder(result: RemoteOrder | null, id: string): result is RemoteOrder {
  return (
    result?.id === id &&
    stages.includes(result.status) &&
    validLines(result.lines) &&
    result.lines.every((line) => typeof line.name === 'string')
  );
}

export function readPending(key: string): PendingOrder | undefined {
  const raw = localStorage.getItem(key + '.pending');
  if (raw === null) return;
  const order: PendingOrder = JSON.parse(raw);
  if (
    !/^[a-f0-9]{32}$/.test(order?.id) ||
    !['WhatsApp', 'Tienda en línea'].includes(order.channel) ||
    !validLines(order.lines)
  )
    throw Error('pending');
  return {
    id: order.id,
    channel: order.channel,
    lines: order.lines.map(({ id, qty, price }) => ({ id, qty, price })),
  };
}

// An unsubmitted cart expires after a day. A submitted order must stay
// recoverable until the server confirms it, independently of this timeout.
export function readCart(key: string): PendingOrder['lines'] | undefined {
  const raw = localStorage.getItem(key + '.cart');
  if (raw === null) return;
  try {
    const cart = JSON.parse(raw);
    const age = Date.now() - cart.at;
    if (age >= 0 && age < 86400000 && validLines(cart.lines)) return cart.lines;
  } catch {
    // A partial cart is disposable. Never remove a pending folio here.
  }
  localStorage.removeItem(key + '.cart');
}

export function saveCart(key: string, lastOrder: string | undefined, lines: PendingOrder['lines']) {
  // An old tab cannot put its basket back after another tab submitted it.
  if (localStorage.getItem(key + '.pending') || localStorage.getItem(key) !== (lastOrder ?? null))
    return;
  if (!lines.length) localStorage.removeItem(key + '.cart');
  else {
    const items = lines.map(({ id, qty, price }) => ({ id, qty, price }));
    localStorage.setItem(key + '.cart', JSON.stringify({ at: Date.now(), lines: items }));
  }
}

// Serialize the short check/write across tabs when Web Locks are available.
// Never keep a lock while waiting for the network.
export async function reserveOrder(
  key: string,
  draft: PendingOrder,
  lastOrder: string | undefined,
  retry: boolean,
) {
  const save = () => {
    const pending = readPending(key);
    if (retry) return JSON.stringify(pending) === JSON.stringify(draft);
    if (pending || localStorage.getItem(key) !== (lastOrder ?? null)) return false;
    localStorage.setItem(key + '.pending', JSON.stringify(draft));
    if (readPending(key)?.id !== draft.id) return false;
    localStorage.removeItem(key + '.cart');
    return true;
  };
  return navigator.locks ? navigator.locks.request(key, save) : save();
}

export function releaseOrder(key: string, id: string) {
  if (readPending(key)?.id !== id) return;
  // Covers interruption between saving the pending folio and clearing the cart.
  localStorage.removeItem(key + '.cart');
  localStorage.removeItem(key + '.pending');
}
