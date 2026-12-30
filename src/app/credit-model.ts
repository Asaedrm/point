import { installationId, money, type Sale } from './model';
import { basket } from './register-recovery';
import { lineAmount } from './units';

export type CreditAccount = {
  id: number;
  name: string;
  limit: number;
  blocked: boolean;
  version: number;
  lastPayment?: number | null;
  consent?: boolean;
  lastNotice?: number | null;
  disputed?: boolean;
  reserved?: number;
  invitePending?: boolean;
  balance: number;
  overdue: number;
  nextDue: string | null;
  linked: boolean;
};
export type CreditBook = {
  enabled: boolean;
  today: string;
  accounts: CreditAccount[];
  aging?: { current: number; week: number; month: number; older: number };
  breakdown?: { actor: string; charged: number; paid: number }[];
  balance?: number;
  overdue?: number;
  chargedToday?: number;
  paidToday?: number;
};
export type CreditEvent = {
  id: number;
  kind: string;
  amount: number;
  at: number;
  balance: number;
  box: string;
  actor: string;
  ticket: number | null;
  note: string;
};
export type CreditDebt = { ticket: number; due: string; original: number; outstanding: number };
export type CreditCase = {
  id: number;
  ticket: number;
  at: number;
  question: string;
  visibleInWallet?: boolean;
  answer: string | null;
  closedAt: number | null;
};
export type CreditDetail = {
  cases?: CreditCase[];
  canRemind?: boolean;
  reminderReason?: string;
  startHour?: number;
  endHour?: number;
  today?: string;
  enabled?: boolean;
  account: CreditAccount;
  debts: CreditDebt[];
  events: CreditEvent[];
  next?: number | null;
  reversible?: number | null;
};
export function reversiblePayment(detail: Pick<CreditDetail, 'events' | 'reversible'>) {
  // The server can expose a previous part of a split payment after a reversal.
  // Older responses omitted this field. An explicit null always disables reversal.
  const id =
    detail.reversible === undefined
      ? detail.events.reduce((max, e) => Math.max(max, e.id), 0)
      : detail.reversible;
  return detail.events.find((e) => e.id === id && e.kind === 'Abono');
}
export type CreditPurchase = { id: number; version: number; due: string; cash: number };
export type CreditTill = { box: string; shiftId: string };
export type CreditPayment = { id: number; version: number } & (
  { action: 'pay'; amount: number; ticket?: number } | { action: 'reverse'; event: number; note: string }
);
export type CreditIntent = {
  branch: string;
  path: 'sales' | 'refunds' | 'credit';
  body: CreditTill & { requestId: string; [key: string]: any };
};

export function creditSale(
  branch: string,
  till: CreditTill,
  lines: Parameters<typeof basket>[0],
  { id, version, due, cash }: CreditPurchase,
): CreditIntent {
  return {
    branch,
    path: 'sales',
    body: {
      ...till,
      requestId: installationId(),
      ref: 'PT1' + installationId().toUpperCase(),
      lines: basket(lines),
      credit: { id, version, due },
      received: cash,
      payments: { Efectivo: cash },
    },
  };
}

export function creditBlocked(account: CreditAccount, charge: number) {
  if (account.blocked) return 'Cuenta bloqueada para compras nuevas.';
  if (account.overdue > 0) return 'Primero hay que cubrir el saldo vencido.';
  if (charge > account.limit - account.balance - (account.reserved ?? 0))
    return (
      'El fiado supera el límite por ' +
      money(charge + account.balance + (account.reserved ?? 0) - account.limit) +
      '.'
    );
  return '';
}

export function creditDate(date: string, days: number) {
  return new Date(Date.parse(date + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);
}

export function creditAmount(pesos: number | null) {
  if (pesos === null || pesos < 0 || !Number.isFinite(pesos)) return -1;
  const cents = Math.round(pesos * 100);
  return cents <= 99_999_999_999 && cents / 100 === pesos ? cents : -1;
}

// No names, invitations or free-text adjustment reasons are written to the register.
export function durableIntent(intent: CreditIntent): CreditIntent {
  const safe = structuredClone(intent);
  if (safe.path === 'credit') delete safe.body['note'];
  return safe;
}

export function matchesCredit(intent: CreditIntent, result: any): boolean {
  const { body, path } = intent;
  if (path === 'sales') {
    const total = body['lines'].reduce((n: number, l: Sale['lines'][number]) => n + lineAmount(l), 0);
    return (
      result?.ref === body['ref'] &&
      result.box === body.box &&
      result.total === total &&
      result.method === 'Fiado' &&
      result.received === body['received'] &&
      result.payments?.Efectivo === body['received'] &&
      Object.keys(result.payments).length === 1 &&
      Number.isSafeInteger(result.id) &&
      result.id > 0 &&
      result.credit?.id === body['credit'].id &&
      result.credit.due === body['credit'].due &&
      result.credit.original === total - body['received'] &&
      result.credit.outstanding === result.credit.original &&
      Array.isArray(result.lines) &&
      JSON.stringify(basket(result.lines)) === JSON.stringify(body['lines'])
    );
  }
  if (path === 'refunds') {
    const items = result?.refund?.lines;
    return (
      result?.sale?.ref === body['ref'] &&
      result?.refund?.box === body.box &&
      Array.isArray(items) &&
      items.length === body['lines'].length &&
      items.every(
        (item, i) =>
          item.id === body['lines'][i].id &&
          item.qty === body['lines'][i].qty &&
          item.unit === body['lines'][i].unit,
      )
    );
  }
  const rows = result?.events as CreditEvent[];
  if (result?.account?.id !== body['id'] || !Array.isArray(rows) || !rows.length) return false;
  if (body['action'] === 'reverse')
    return (
      rows.length === 1 && rows[0].kind === 'Reverso' && rows[0].amount > 0 && rows[0].box === body.box
    );
  return (
    rows.every(
      (r) =>
        r.kind === 'Abono' &&
        r.amount < 0 &&
        r.box === body.box &&
        (!body['ticket'] || r.ticket === body['ticket']),
    ) && rows.reduce((total, row) => total - row.amount, 0) === body['amount']
  );
}

export const creditSource = (ticket: number | null) =>
  ticket && ticket < 0 ? 'Saldo inicial' : ticket ? 'Ticket #' + ticket : 'Cuenta';

export function creditOpening(
  enabled: boolean,
  confirmed: boolean,
  amount: number,
  limit: number,
  due: string,
  today: string,
  reason: string,
) {
  if (!enabled) return undefined;
  const note = reason.trim();
  if (
    !confirmed ||
    !Number.isSafeInteger(amount) ||
    amount < 1 ||
    amount > limit ||
    !/^\d{4}-\d{2}-\d{2}$/.test(due) ||
    due < today ||
    due > creditDate(today, 365) ||
    !note ||
    note.length > 200
  )
    return null;
  try {
    if (creditDate(due, 0) !== due) return null;
  } catch {
    return null;
  }
  return { amount, due, note };
}

export function creditProof(branch: string, rows: CreditEvent[], balance: number) {
  const sorted = [...rows].sort((a, b) => a.id - b.id);
  const event = sorted[0];
  return [
    'Cobrario · ' + branch,
    event.kind +
      ' en efectivo · ' +
      money(Math.abs(rows.reduce((s, row) => s + row.amount, 0))) +
      ' MXN',
    new Date(event.at).toLocaleString('es-MX') + ' · ' + event.box,
    ...sorted.map(
      (r) => 'Folio ' + r.id + ' · ' + creditSource(r.ticket) + ' · ' + money(Math.abs(r.amount)),
    ),
    'Saldo de la cuenta tras el movimiento · ' + money(balance),
    'Comprobante sin validez fiscal',
  ].join('\n');
}

export function creditCsv(accounts: CreditAccount[]) {
  const cell = (raw: string | number) => {
    const value = String(raw);
    return '"' + (/^[\s]*[=+@-]/.test(value) ? "'" : '') + value.replaceAll('"', '""') + '"';
  };
  return (
    '\uFEFF' +
    [
      [
        'Cuenta',
        'Nombre',
        'Límite MXN',
        'Saldo MXN',
        'Vencido MXN',
        'Próximo vencimiento',
        'Último abono',
        'Bloqueada',
        'Cupo reservado MXN',
        'Aclaración abierta',
      ],
      ...accounts.map((a) => [
        a.id,
        a.name,
        (a.limit / 100).toFixed(2),
        (a.balance / 100).toFixed(2),
        (a.overdue / 100).toFixed(2),
        a.nextDue ?? '',
        a.lastPayment ? new Date(a.lastPayment).toLocaleString('es-MX') : '',
        a.blocked ? 'Sí' : 'No',
        ((a.reserved ?? 0) / 100).toFixed(2),
        a.disputed ? 'Sí' : 'No',
      ]),
    ]
      .map((row) => row.map(cell).join(','))
      .join('\r\n')
  );
}
