import { money, type Sale } from './model';
import { basket } from './register-recovery';
import { methods } from './payments';

export const denominations = [
  100000, 50000, 20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50, 20, 10, 5,
] as const;
export type Pieces = Record<string, number | null>;
export function countPieces(pieces: Pieces) {
  let amount = 0;
  for (const [value, qty] of Object.entries(pieces)) {
    if (qty == null || qty === 0) continue;
    if (
      !denominations.some((n) => String(n) === value) ||
      !Number.isSafeInteger(qty) ||
      qty < 0 ||
      qty > 999999
    )
      throw Error('Usa cantidades enteras entre 0 y 999999 por denominación.');
    amount += Number(value) * qty;
  }
  if (amount > 99_999_999_999) throw Error('El total contado supera el máximo.');
  return amount;
}
export function cleanPieces(pieces: Pieces) {
  countPieces(pieces);
  return Object.fromEntries(Object.entries(pieces).filter(([, qty]) => qty));
}
export type CashKind = 'in' | 'out' | 'expense';
export const moneyKinds = { in: 'Entrada', out: 'Retiro', expense: 'Gasto de caja' } as const;
export type CashMove = {
  id: number;
  kind: CashKind;
  box: string;
  shiftId: string;
  actor: string;
  amount: number;
  concept: string;
  category?: string;
  at: number;
};
export type CashCut = {
  id: number;
  name: string;
  at: number;
  actor: string;
  expected: number;
  count: number;
  difference: number;
  firstCount?: number;
  shiftId: string;
  pieces?: Pieces;
  firstPieces?: Pieces;
};
export type CashReport = {
  today: string;
  truncated?: boolean;
  partialAttribution?: boolean;
  movements: CashMove[];
  cuts: CashCut[];
  actors: { id: string; name: string }[];
  firstId?: number | null;
  pendingFirst?: boolean;
  summary?: {
    sold: number;
    cash: number;
    collected: number;
    charged: number;
    paid: number;
    overdue: number;
    balance: number;
    difference: number;
    incoming: number;
    outgoing: number;
    expenses: number;
  };
};
export type CounterAction = {
  plan?:import('./supply-model').Budget;
  path: 'supply'|'retail'|'refunds'|'sales' | 'counter' | 'cash' | 'continuity';
  branch: string;
  body: { requestId: string; action?: string; box?: string; [key: string]: any };
};
export type Proof = { title: string; lines: string[] };
const units = (p?: Pieces) =>
  p ? denominations.filter((v) => p[v]).map((v) => money(v) + ' × ' + p[v]) : [];
export function cashProof(store: string, record: CashMove | CashCut): Proof {
  const lines = [
    store,
    new Date(record.at).toLocaleString('es-MX'),
    ('kind' in record ? record.box : record.name) + ' · ' + record.actor,
  ];
  if ('kind' in record)
    return {
      title: moneyKinds[record.kind] + ' #' + record.id,
      lines: [
        ...lines,
        record.concept,
        ...(record.category ? [record.category] : []),
        'Efectivo ' + money(record.amount),
      ],
    };
  return {
    title: 'Corte de caja #' + record.id,
    lines: [
      ...lines,
      ...(record.firstCount != null
        ? ['Primer conteo ' + money(record.firstCount), ...units(record.firstPieces)]
        : []),
      'Contado ' + money(record.count),
      ...units(record.pieces),
      'Esperado ' + money(record.expected),
      'Diferencia ' + money(record.difference),
    ],
  };
}
export function matchesCounter({ path, body }: CounterAction, r: any): boolean {
  if(path==='refunds')return r?.sale?.ref===body['ref']&&r.refund?.box===body.box&&Array.isArray(r.refund?.lines)&&r.refund.lines.length===body['lines'].length&&r.refund.lines.every((x:any,i:number)=>x.id===body['lines'][i].id&&x.qty===body['lines'][i].qty&&x.unit===body['lines'][i].unit);
  if (!Number.isSafeInteger(r?.id) || r.id < 1) return false;
  if(path==='retail')return r.action===body.action&&(r.action==='return'?r.ref===body['ref']&&r.product===body['id']&&r.paid===body['paid']&&r.pending===body['pending']&&r.box===body.box:r.id===body['id']&&r.version===body['version']+1);
  if(path==='supply'){
    if(r.action!==body.action||r.order?.id!==r.id)return false;
    if(body.action==='create')return r.order.supplierId===body['supplierId']&&r.order.lines?.length===body['lines'].length;
    return r.id===body['id']&&r.order.version===body['version']+1&&r.event?.action===body.action&&r.event.paid===(body['paid']??body['amount']??0);
  }
  if(body['containers']&&(!Array.isArray(r.containers)||r.containers.length!==body['containers'].length||r.depositTotal!==body['containers'].reduce((n:number,v:any)=>n+v.paid*v.deposit,0)||!body['containers'].every((v:any)=>r.containers.some((c:any)=>c.id===v.id&&c.returned===v.returned&&c.paid===v.paid&&c.deposit===v.deposit))))return false;
  if (path === 'continuity') {
    if (r.action !== body.action) return false;
    if (body.action === 'match')
      return (
        r.count === body['rows'].length &&
        r.total === body['rows'].reduce((sum: number, row: { amount: number }) => sum + row.amount, 0)
      );
    if (body.action === 'reserve')
      return (
        r.reservation?.id === r.id &&
        r.reservation.account === body['account'] &&
        r.reservation.amount === body['amount'] &&
        r.reservation.due === body['due'] &&
        r.reservation.box === body.box &&
        r.reservation.shiftId === body['shiftId']
      );
    if (body.action === 'release') return r.id === body['id'];
    return Number.isSafeInteger(r.at) && r.at > 0;
  }
  if (path === 'sales')
    return (
      (!body['external'] ||
        (r.external?.verified === true &&
          r.external.reference === body['external'].reference &&
          r.external.method === r.method)) &&
      r.ref === body['ref'] &&
      (!(body['linkedBuyer'] || body['walletToken']) || r.walletLinked === true) &&
      r.box === body.box &&
      r.received === body['received'] &&
      r.paymentRef === body['paymentRef'] &&
      r.total === methods.reduce((total, m) => total + (body['payments'][m] ?? 0), 0) &&
      methods.every((m) => r.payments?.[m] === body['payments'][m]) &&
      Array.isArray(r.lines) &&
      JSON.stringify(basket(r.lines)) === JSON.stringify(basket(body['lines']))
    );
  if (path === 'counter')
    return body.action === 'import'
      ? r.count === body['rows'].length
      : body.action === 'undo'
        ? r.id === body['id'] && Number.isSafeInteger(r.count)
        : false;
  if (body.action === 'count')
    return r.recount === true
      ? !body['firstId']
      : r.open === false &&
          r.shiftId === body['shiftId'] &&
          r.name === body.box &&
          r.count === countPieces(body['pieces']) &&
          Number.isSafeInteger(r.expected) &&
          r.difference === r.count - r.expected;
  return (
    r.kind === body.action &&
    r.box === body.box &&
    r.amount === body['amount'] &&
    r.shiftId === body['shiftId']
  );
}
export function drawerEligible(sale: Sale) {
  return (
    !sale.refunds?.length &&
    !sale.exchangeOf &&
    !sale.returned &&
    !sale.layawayId &&
    (sale.credit
      ? sale.received > 0
      : (sale.payments?.['Efectivo'] ?? (sale.method === 'Efectivo' ? sale.total : 0)) > 0)
  );
}
