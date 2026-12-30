import type { Branch, Sale, Product } from './model';
import { available, pickLots, restoreLots, type Allocation } from './phase3';
import { expires } from '../../wallet/src/types';

export type RewardRule = { active: boolean; step: number; threshold: number; gift: number };
export type Policy = { productId: number; days: number; terms: string };
export type Claim = {
  id: number;
  at: number;
  ticket: number;
  productId: number;
  name: string;
  reason: string;
  status: 'En revisión' | 'Aceptada' | 'Rechazada' | 'Producto devuelto';
  closed?: number;
};
type Gift = { id: string; at: number; product: string; points: number; productId: number; cost: number };
type Attempt = Gift & { token: string; allocations: Allocation[] };
export type BenefitsFields = {
  rewardRule?: RewardRule;
  gifts?: Gift[];
  pendingGift?: Attempt;
  policies?: Policy[];
  claims?: Claim[];
};

export function rule(b: Branch): RewardRule {
  return (
    b.rewardRule ?? {
      active: true,
      step: 1000,
      threshold: 10,
      gift: b.products.find((p) => !p.archived && !p.unit)?.id ?? 0,
    }
  );
}
export function saveRule(b: Branch, r: RewardRule) {
  if (b.pendingGift) throw Error('Termina el canje en curso antes de modificar las reglas.');
  if (
    !Number.isSafeInteger(r.step) ||
    r.step < 1 ||
    r.step > 99999999 ||
    !Number.isSafeInteger(r.threshold) ||
    r.threshold < 1 ||
    r.threshold > 999999 ||
    (r.active && !b.products.some((p) => !p.archived && !p.unit && p.id === r.gift))
  )
    throw Error('Revisa el importe, los puntos y el producto de regalo.');
  b.rewardRule = { ...r };
}
export function savePolicy(b: Branch, input: Policy) {
  const terms = input.terms.trim();
  if (
    !b.products.some((p) => p.id === input.productId && !p.archived) ||
    !terms ||
    terms.length > 160 ||
    !Number.isSafeInteger(input.days) ||
    input.days < 1 ||
    input.days > 1095
  )
    throw Error('Selecciona el producto, los días de cobertura y las condiciones.');
  b.policies = [
    { ...input, terms },
    ...(b.policies ?? []).filter((p) => p.productId !== input.productId),
  ];
}
// Keep terms and accrual rates at checkout. Later edits only affect new tickets.
export function stamp(b: Branch, s: Sale) {
  const r = rule(b);
  if (r.active) s.rewardStep = r.step;
  for (const l of s.lines) {
    const policy = b.policies?.find((p) => p.productId === l.id);
    if (policy) {
      l.warrantyDays = policy.days;
      l.warrantyTerms = policy.terms;
    }
  }
}
export const reasons = [
  'Falla de funcionamiento',
  'Defecto de fabricación',
  'Accesorio faltante',
  'Producto dañado',
];
export function coverage(s: Sale) {
  return s.lines
    .filter((l) => l.warrantyDays)
    .map((l) => {
      const end = expires(s.at, l.warrantyDays!);
      const qty = s.returned
        ? 0
        : l.qty -
          (s.refunds ?? []).reduce((n, r) => n + (r.lines.find((x) => x.id === l.id)?.qty ?? 0), 0);
      return { line: l, qty, end, status: !qty ? 'Devuelta' : end < Date.now() ? 'Vencida' : 'Vigente' };
    });
}
export function addClaim(b: Branch, s: Sale, productId: number, reason: string) {
  const c = coverage(s).find((c) => c.line.id === productId);
  if (!b.sales.includes(s) || !c || c.status !== 'Vigente' || !reasons.includes(reason))
    throw Error('Selecciona una garantía vigente y el motivo.');
  const list = (b.claims ??= []);
  if (list.some((x) => x.productId === productId && x.ticket === s.id && x.status === 'En revisión'))
    throw Error('Ya hay una solicitud en revisión para este producto.');
  list.unshift({
    id: list.reduce((n, x) => Math.max(n, x.id), 0) + 1,
    at: Date.now(),
    ticket: s.id,
    productId,
    name: c.line.name,
    reason,
    status: 'En revisión',
  });
  return list[0];
}
export function closeClaim(b: Branch, c: Claim, accept: boolean) {
  if (!b.claims?.includes(c) || c.status !== 'En revisión')
    throw Error('Esta solicitud ya fue atendida.');
  const sale = b.sales.find((s) => s.id === c.ticket);
  if (accept && (!sale || !coverage(sale).some((l) => l.line.id === c.productId && l.qty > 0)))
    throw Error('El artículo ya fue devuelto.');
  c.status = accept ? 'Aceptada' : 'Rechazada';
  c.closed = Date.now();
}
function move(b: Branch, p: Product, qty: number, reason: string) {
  p.stock += qty;
  b.changes.unshift({ at: Date.now(), qty, name: p.name, reason });
}
// Reserve locally before requesting the debit. Repeat a lost response with the
// same anonymous receipt key, so no second unit or balance can be deducted.
export function prepareGift(b: Branch, id: string, token: string, points: number) {
  const r = rule(b);
  const p = b.products.find((p) => p.id === r.gift && !p.archived && !p.unit);
  if (
    !p ||
    !r.active ||
    b.pendingGift ||
    !token ||
    b.gifts?.some((g) => g.id === id) ||
    points < r.threshold ||
    available(b, p) < 1
  )
    throw Error('Comprueba la disponibilidad y el saldo de puntos.');
  const allocations = pickLots(b, p, 1);
  move(b, p, -1, 'Canje de puntos');
  b.pendingGift = {
    id,
    token,
    points: r.threshold,
    at: Date.now(),
    productId: p.id,
    product: p.name,
    cost: p.cost,
    allocations,
  };
}
export function finishGift(b: Branch, id: string, ok: boolean) {
  if (!b.pendingGift || b.pendingGift.id !== id) throw Error('Este canje ya fue atendido.');
  const { token, allocations, ...g } = b.pendingGift;
  if (ok) (b.gifts ??= []).unshift(g);
  else {
    const p = b.products.find((p) => p.id === g.productId)!;
    p.archived = false;
    restoreLots(b, { id: p.id, qty: 1, name: g.product, price: p.price, allocations }, 0, 1);
    move(b, p, 1, 'Canje rechazado');
  }
  delete b.pendingGift;
  return g;
}
