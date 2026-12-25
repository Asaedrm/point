// All amounts are integer MXN cents. Only the applied cash is part of a sale.
export const methods = ['Efectivo', 'Tarjeta', 'Transferencia', 'NFC'];
export type Payments = Record<string, number>;
export const paymentLabel = (p: Payments) => (Object.keys(p).length > 1 ? 'Mixto' : Object.keys(p)[0]);

export function validPayments(p: Payments, total: number) {
  return (
    p &&
    typeof p === 'object' &&
    !Array.isArray(p) &&
    Number.isSafeInteger(total) &&
    total > 0 &&
    Object.entries(p).every(
      ([method, value]) => methods.includes(method) && Number.isSafeInteger(value) && value > 0,
    ) &&
    Object.values(p).reduce((a, b) => a + b, 0) === total
  );
}

export function paymentsOf(s: { method?: string; total: number; payments?: Payments }): Payments {
  return s.payments ?? (s.method ? { [s.method]: s.total } : {});
}

export function netPayments(s: {
  method: string;
  total: number;
  returned?: number;
  payments?: Payments;
  refunds?: { total: number; payments?: Payments }[];
}): Payments {
  const gross = paymentsOf(s);
  const balance: Payments = {};
  for (const m of methods) balance[m] = s.returned ? 0 : (gross[m] ?? 0);
  if (!s.returned)
    for (const event of s.refunds ?? []) {
      for (const [m, value] of Object.entries(event.payments ?? { [s.method]: event.total }))
        balance[m] -= value;
    }
  return balance;
}

// Refund cash first. An exchange reuses the remaining credit and only settles
// the difference, even for several successive partial exchanges.
export function allocate(balance: Payments, amount: number) {
  const p: Payments = {};
  for (const m of methods) {
    const part = Math.min(balance[m] ?? 0, amount);
    if (part > 0) p[m] = part;
    amount -= part;
  }
  if (amount !== 0) throw Error('El reembolso supera el saldo del ticket.');
  return p;
}
export function exchangePayments(credit: Payments, difference: number, method: string): Payments {
  if (method !== 'Mixto')
    return { [method]: Object.values(credit).reduce((a, b) => a + b, 0) + difference };
  const p = { ...credit };
  if (difference > 0) p['Efectivo'] = (p['Efectivo'] ?? 0) + difference;
  if (difference < 0) {
    for (const [m, part] of Object.entries(allocate(credit, -difference))) {
      p[m] -= part;
      if (!p[m]) delete p[m];
    }
  }
  return p;
}
