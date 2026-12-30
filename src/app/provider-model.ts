export type ProviderItem = {
  id: number;
  state: 'pending' | 'accepted' | 'rejected';
  action: 'fund' | 'bill' | 'topup' | 'invoice' | 'installment' | 'refund' | 'cancel';
  at: number;
  label: string;
  amount: number;
  cash: number;
  movement: number | null;
  cancelledBy: number | null;
  ticket: number | null;
  parent: number | null;
  folio: string | null;
};
export type ProviderSummary = {
  enabled: boolean;
  owner: boolean;
  jobs: ProviderItem[];
  next: number | null;
  account?: {
    funded: number;
    fees: number;
    spent: number;
    available: number;
    reserved: number;
    collected: number;
    toCollect: number;
    margin: number;
    failed: number;
  };
};
export type FiscalTask = {
  action: 'refund' | 'installment';
  event: number;
  label: string;
  amount: number;
  at: number;
  parent: number;
};
export type FiscalDetail = {
  ticket: number;
  amount: number;
  credit: boolean;
  waived: number;
  active: number | null;
  tasks: FiscalTask[];
  review: number[];
  returned: boolean;
  selfService: boolean;
  jobs: ProviderItem[];
};
export const exampleReceiver = () => ({
  rfc: 'AAA010101AAA',
  name: 'PRUEBA TIENDA',
  zip: '01000',
  regime: '601',
  usage: 'G03',
});
export const sampleAmounts = [10, 20, 30, 50, 100, 200, 300, 500];
export function quoteService(
  action: 'fund' | 'bill' | 'topup',
  reference: string,
  amount: number,
  fee: number,
) {
  if (!Number.isSafeInteger(amount) || amount < 1000 || amount > 1_000_000) return;
  reference = reference.trim().toUpperCase();
  if (action === 'fund') {
    if (!/^[A-Z0-9-]{6,50}$/.test(reference) || !Number.isSafeInteger(fee) || fee < 0 || fee > amount)
      return;
    return { action, reference, amount, fee, cash: 0 };
  }
  if (
    action === 'topup'
      ? !/^550000\d{4}$/.test(reference) || !sampleAmounts.includes(amount / 100)
      : !/^PRUEBA-[A-Z0-9-]{3,43}$/.test(reference)
  )
    return;
  return {
    action,
    amount,
    reference,
    cash: amount + (action === 'bill' ? 500 : 0),
    fee: action === 'bill' ? 500 : 0,
  };
}
export function providerState(j: ProviderItem) {
  if (j.cancelledBy) return 'Cancelado';
  if (j.state === 'rejected') return 'Rechazado';
  if (j.state === 'pending') return 'Por confirmar';
  return !j.cash ? 'Aceptado' : j.movement ? 'Efectivo registrado' : 'Falta registrar efectivo';
}
export function receipt(j: ProviderItem) {
  return [
    'Cobrario · Simulación sin valor fiscal',
    j.label,
    'Operación #' + j.id,
    new Date(j.at).toLocaleString('es-MX'),
    j.folio ?? 'Sin folio',
    providerState(j),
    'Importe ' + pesos(j.amount),
    ...(j.cash > j.amount ? ['Comisión ' + pesos(j.cash - j.amount)] : []),
    ...(j.cash ? ['Total ' + pesos(j.cash)] : []),
  ].join('\n');
}
const pesos = (cents: number) => '$' + (cents / 100).toFixed(2);
export function saveXml(xml: string, id: number | string) {
  if (!xml.startsWith('<?xml ') || !xml.includes('valorFiscal="NO"')) throw Error('Documento inválido.');
  const url = URL.createObjectURL(new Blob([xml], { type: 'application/xml;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'Cobrario-prueba-' + id + '.xml';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
