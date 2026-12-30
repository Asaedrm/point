import { createHash } from 'node:crypto';

// Live orders never send simulated events. Cardholder data stays on the device.
export const virtualTerminal = 'NEWLAND_N950__SBX0000001';
const provider = 'https://api.mercadopago.com/v1/orders';
const orderPattern = /^ORD[A-Z0-9]{10,48}$/;
type Scope = { tenant: string; branch: string; user: string };
type Draft = {
  attempt: string;
  amount: number;
  lines: { id: number; qty: number; price: number }[];
  order?: string;
};
type Transport = (url: string, init: RequestInit) => Promise<Response>;
type BindOrder = (order: string) => Promise<boolean>;

export function fingerprint(scope: Scope, draft: Draft) {
  if (
    !/^[a-f0-9]{32}$/.test(draft.attempt) ||
    !Number.isSafeInteger(draft.amount) ||
    draft.amount <= 0 ||
    !Array.isArray(draft.lines) ||
    !draft.lines.length
  )
    throw Error('invalid');
  const fields = [
    scope.tenant,
    scope.branch,
    scope.user,
    draft.attempt,
    draft.amount,
    draft.lines.map((l) => [l.id, l.qty, l.price]),
  ];
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0, 32);
}

function cents(value: unknown) {
  if (typeof value !== 'string' && typeof value !== 'number') return NaN;
  const parts = String(value).match(/^(\d+)(?:\.(\d{1,2}))?$/);
  return parts ? Number(parts[1] + (parts[2] ?? '').padEnd(2, '0')) : NaN;
}

function matchesAmount(
  order: { currency?: unknown; total_amount?: unknown; transactions?: { payments?: unknown } },
  expected: number,
) {
  const payments = order.transactions?.payments;
  return (
    (order.currency === undefined || order.currency === 'MXN') &&
    (order.total_amount === undefined || cents(order.total_amount) === expected) &&
    (payments === undefined ||
      (Array.isArray(payments) && payments.length === 1 && cents(payments[0]?.amount) === expected))
  );
}

export type Device = { seller: string; terminal: string };
export function sandbox(token: string, transport: Transport = fetch) {
  return pointOrders(token, undefined, transport);
}
export function pointOrders(token: string, device?: Device, transport: Transport = fetch) {
  if (!/^APP_USR-[\w-]{20,}$/.test(token)) throw Error('Credencial de Point no válida.');
  const terminal = device?.terminal ?? virtualTerminal;
  if (
    device &&
    (!/^\d{1,24}$/.test(device.seller) ||
      !/^[A-Z0-9_]{2,38}__[A-Z0-9-]{3,50}$/.test(terminal) ||
      /__SBX/i.test(terminal))
  )
    throw Error('Terminal inválida');
  const correct = (order: any) =>
    device
      ? order.live_mode !== false &&
        String(order.user_id) === device.seller &&
        order.config?.point?.terminal_id === terminal
      : (order.live_mode == null || order.live_mode === false) &&
        (!order.config?.point?.terminal_id || order.config.point.terminal_id === virtualTerminal);
  async function call(path: string, body?: object, key?: string) {
    const url = path === 'seller' ? 'https://api.mercadopago.com/users/me' : provider + path;
    const res = await transport(url, {
      method: body || key ? 'POST' : 'GET',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(4500),
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
        ...(key ? { 'X-Idempotency-Key': key } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw Error('provider');
    return res.status === 204 ? {} : res.json();
  }
  const charge = async (scope: Scope, draft: Draft, bind?: BindOrder) => {
    const ref = fingerprint(scope, draft);
    const amount = (draft.amount / 100).toFixed(2);
    if (!draft.order) {
      if (device && String((await call('seller')).id) !== device.seller) throw Error('seller');
      const created = await call(
        '',
        {
          type: 'point',
          external_reference: ref,
          expiration_time: 'PT5M',
          transactions: { payments: [{ amount }] },
          config: { point: { terminal_id: terminal } },
        },
        ref,
      );
      if (
        typeof created.id !== 'string' ||
        !orderPattern.test(created.id) ||
        !correct(created) ||
        (created.type !== undefined && created.type !== 'point') ||
        !matchesAmount(created, draft.amount) ||
        created.external_reference !== ref
      )
        throw Error('order');
      // Persist the provider reference before the simulated payment. Only
      // the first committed binding can send an event, even on a retry.
      const first = bind ? await bind(created.id) : true;
      if (!device && first && (created.status === 'created' || created.status === 'at_terminal')) {
        try {
          await call('/' + created.id + '/events', {
            status: 'processed',
            payment_method_type: 'credit_card',
            installments: 1,
            payment_method_id: 'visa',
            status_detail: 'accredited',
          });
        } catch (error) {
          // With a durable reference the POS can poll immediately. A lost
          // event reply says nothing about whether the charge succeeded.
          if (!bind) throw error;
        }
      }
      return { order: created.id, state: 'pending' };
    }
    if (!orderPattern.test(draft.order)) throw Error('order');
    const order = await call('/' + draft.order);
    if (
      order.id !== draft.order ||
      order.external_reference !== ref ||
      order.type !== 'point' ||
      !correct(order)
    )
      throw Error('mismatch');
    if (
      ['created', 'at_terminal', 'action_required', 'processing'].includes(order.status) ||
      !matchesAmount(order, draft.amount)
    )
      return { order: draft.order, state: 'pending' };
    const payments = order.transactions?.payments;
    const payment = payments?.[0];
    const approved =
      order.status === 'processed' &&
      order.status_detail === 'accredited' &&
      Array.isArray(payments) &&
      payments.length === 1 &&
      payment?.status === 'processed' &&
      payment.status_detail === 'accredited' &&
      (!device ||
        (/^PAY[A-Z0-9]+$/.test(payment.id) &&
          ['debit_card', 'credit_card'].includes(payment.payment_method?.type))) &&
      cents(payment.refunded_amount ?? 0) === 0 &&
      cents(payment.paid_amount ?? payment.amount) === draft.amount &&
      cents(order.total_paid_amount ?? payment.amount) === draft.amount;
    if (approved) return { order: draft.order, state: 'approved' };
    // A failed outer status with a credited payment is ambiguous. Do not
    // release the attempt and allow another charge until it is reconciled.
    const rejected =
      ['failed', 'canceled', 'expired', 'refunded'].includes(order.status) &&
      order.status_detail !== 'accredited' &&
      (order.status === 'refunded' || cents(order.total_paid_amount ?? 0) === 0) &&
      (payments == null ||
        (Array.isArray(payments) &&
          payments.every(
            (p) =>
              p &&
              p.status !== 'processed' &&
              p.status_detail !== 'accredited' &&
              (p.status === 'refunded' || cents(p.paid_amount ?? 0) === 0),
          )));
    return { order: draft.order, state: rejected ? 'rejected' : 'pending' };
  };
  const refund = async (scope: Scope, draft: Draft, previous: number, amount: number) => {
    if (
      !draft.order ||
      !orderPattern.test(draft.order) ||
      !Number.isSafeInteger(amount) ||
      amount < 1 ||
      !Number.isSafeInteger(previous) ||
      previous < 0 ||
      previous + amount > draft.amount
    )
      throw Error('refund');
    const path = '/' + draft.order;
    const ref = fingerprint(scope, draft);
    const read = async () => {
      const order = await call(path);
      const p = order.transactions?.payments?.[0];
      if (
        !correct(order) ||
        order.id !== draft.order ||
        order.external_reference !== ref ||
        order.type !== 'point' ||
        !matchesAmount(order, draft.amount) ||
        !p ||
        !/^PAY[A-Z0-9]{5,60}$/.test(p.id) ||
        !['processed', 'refunded', 'partially_refunded'].includes(p.status) ||
        (device && !['debit_card', 'credit_card'].includes(p.payment_method?.type))
      )
        throw Error('refund mismatch');
      return {
        payment: p.id,
        returned: cents(p.refunded_amount ?? 0),
        pending: order.transactions?.refunds?.some((r: any) =>
          ['processing', 'pending', 'action_required'].includes(r.status),
        ),
      };
    };
    const data = await read();
    if (data.pending) return false;
    if (data.returned === previous + amount) return true;
    if (data.returned !== previous) throw Error('refund balance');
    const key = createHash('sha256')
      .update([ref, draft.order, previous, amount].join('/'))
      .digest('hex')
      .slice(0, 32);
    await call(
      path + '/refund',
      amount === draft.amount
        ? undefined
        : { transactions: [{ id: data.payment, amount: (amount / 100).toFixed(2) }] },
      key,
    );
    const result = await read();
    return !result.pending && result.returned === previous + amount;
  };
  // An unknown result must be looked up by order ID, never by sending a
  // second create request after the original idempotency window.
  const lookup = async (scope: Scope, draft: Draft) => {
    if (!draft.order || !orderPattern.test(draft.order)) return false;
    const order = await call('/' + draft.order);
    return (
      order.id === draft.order &&
      order.type === 'point' &&
      correct(order) &&
      order.external_reference === fingerprint(scope, draft) &&
      matchesAmount(order, draft.amount) &&
      (order.total_amount != null || !!order.transactions?.payments?.length)
    );
  };
  return Object.assign(charge, { refund, lookup });
}
