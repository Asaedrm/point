import type { Rate, Reconciliation, SettlementResult } from './membership-report';
import { iso } from './membership-report';
import { parsePayments, paymentHeaders } from './payment-csv';

type Draft = Omit<Reconciliation, 'confirmed'>;
export function readSettlement(fields: FormData, today: string, rates: Rate[]): Draft {
  const values = paymentHeaders.map((name) => {
    const value = fields.get(name);
    if (typeof value !== 'string' || /[,;"\r\n]/.test(value))
      throw Error('Completa los datos de un solo pago con importes en pesos y punto decimal.');
    return value.trim();
  });
  const [payment] = parsePayments(paymentHeaders.join(',') + '\n' + values.join(','), today);
  const { day, ...row } = payment;
  const rate = rates
    .filter((r) => r.plan === row.plan && r.effective <= day)
    .sort((a, b) => b.effective.localeCompare(a.effective))[0];
  if (
    !rate ||
    rate.months !== 1 ||
    !Number.isSafeInteger(rate.version) ||
    rate.version < 1 ||
    !Number.isSafeInteger(rate.gross) ||
    rate.gross < 1
  )
    throw Error('Actualiza las tarifas antes de verificar el comprobante.');
  const coupon = String(fields.get('coupon') ?? '').trim().toUpperCase();
  if (coupon && (!/^(BUENFIN|BLACK|NAVIDAD)-[0-9]+$/.test(coupon) || row.plan !== 'Pro' || row.gross >= rate.gross))
    throw Error('Revisa el cupón de campaña y el precio descontado de Pro.');
  if (!coupon && row.gross !== rate.gross)
    throw Error(
      `El importe de ${row.plan} el ${day} era $${(rate.gross / 100).toFixed(2)} MXN. Revisa el comprobante.`,
    );
  return {
    ...row,
    ...(coupon ? { coupon } : {}),
    paidAt: day,
    rateVersion: rate.version,
    currency: 'MXN',
    status: row.refunded ? 'refunded' : 'paid',
  };
}

export function settlementNotice(row: Draft, result: SettlementResult) {
  if (
    result?.status !== row.status ||
    result.plan !== row.plan ||
    result.rateVersion !== row.rateVersion ||
    typeof result.unchanged !== 'boolean' ||
    typeof result.active !== 'boolean'
  )
    throw Error();
  const heading = result.unchanged ? 'Este pago ya estaba conciliado.' : 'Pago conciliado.';
  if (row.status === 'refunded') {
    if (result.active || result.starts !== null || result.until !== null) throw Error();
    return heading + ' La referencia reembolsada no concede vigencia.';
  }
  if (
    !Number.isSafeInteger(result.starts) ||
    !Number.isSafeInteger(result.until) ||
    result.starts! >= result.until!
  )
    throw Error();
  return (
    heading +
    ' ' +
    row.plan +
    ' del ' +
    iso(result.starts!) +
    ' hasta el ' +
    iso(result.until!) +
    ' a las 00:00 UTC. ' +
    (result.active ? 'Vigente.' : 'Fuera de vigencia en este momento.')
  );
}
