import { production, staging } from '../build-profile';
import { drawerEligible } from './counter-model';
import { type Sale, credited, methods, money, paymentsOf, rewardPoints } from './model';
import { displayQty, lineAmount } from './units';

export type Width = 58 | 80;
export type Printer = { width: Width; address: string; drawer: boolean };
export type ThermalReceipt = {
  store: string;
  branch: string;
  sale?: Sale;
  title?: string;
  lines?: readonly string[];
  copy?: boolean;
};

export const printerKey = (scope: string) =>
  'point.thermal.v1.' +
  (production ? 'prod' : staging ? 'stage' : 'dev') +
  '.' +
  encodeURIComponent(scope);

// No hostnames, discovery or user-specified protocols / ports. Rust validates again.
export function printerAddress(ip: string) {
  const parts = ip.split('.');
  if (parts.length !== 4 || parts.some((n) => !/^(0|[1-9]\d{0,2})$/.test(n) || +n > 255)) return false;
  const [a, b, , d] = parts.map(Number);
  return d > 0 && d < 255 && (a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31));
}

export function printerSettings(raw: string | null): Printer {
  const fallback: Printer = { width: 58, address: '', drawer: false };
  try {
    const p = JSON.parse(raw || 'null');
    if (!p || (p.width !== 58 && p.width !== 80)) return fallback;
    const address = typeof p.address === 'string' && printerAddress(p.address) ? p.address : '';
    return { width: p.width, address, drawer: !!address && p.drawer === true };
  } catch {
    return fallback;
  }
}

export function cashSale(s?: Sale) {
  return !!s && s.id > 0 && drawerEligible(s);
}

// Each document can claim at most one pulse. Consume eligibility before any
// asynchronous work: a timeout, a system print, or a failed send counts too.
export class ThermalAttempt {
  used = false;
  private running = false;
  async run<T>(fn: (first: boolean) => Promise<T>) {
    if (this.running) throw Error('Ya hay una impresión en curso.');
    const first = !this.used;
    this.used = this.running = true;
    try {
      return await fn(first);
    } finally {
      this.running = false;
    }
  }
}

function clean(input: string) {
  return String(input)
    .normalize('NFC')
    .replace(/×/g, 'x')
    .replace(/[−–—]/g, '-')
    .replace(/·/g, ' / ')
    .replace(/[^\x20-\x7eáéíóúÁÉÍÓÚñÑüÜ¡¿]/gu, ' ')
    .replace(/ +/g, ' ')
    .trim();
}

// The receipt is a projection. Never serialize the sale, Wallet data, cost,
// payments reference, customer aliases, private notes or account identifiers.
export function ticketLines(data: ThermalReceipt, width: Width) {
  const size = width === 80 ? 48 : 32;
  const rule = '-'.repeat(size);
  const out: string[] = [];
  function text(value: string, center = false) {
    let rest = clean(value);
    while (rest) {
      let end = size;
      if (rest.length > size && rest.lastIndexOf(' ', size) > 0) end = rest.lastIndexOf(' ', size);
      const line = rest.slice(0, end);
      out.push((center ? ' '.repeat(Math.floor((size - line.length) / 2)) : '') + line);
      rest = rest.slice(end).trimStart();
    }
  }
  function amount(label: string, cents: number) {
    const price = money(cents);
    const left = clean(label);
    if (left.length + price.length >= size) {
      text(left);
      out.push(price.padStart(size));
    } else out.push(left + price.padStart(size - left.length));
  }

  const s = data.sale;
  text(data.store || 'Cobrario', true);
  if (data.branch !== data.store) text(data.branch, true);
  if (data.copy) text('** COPIA **', true);
  if (!s) {
    text(data.title || 'PRUEBA DE IMPRESION', true);
    out.push(rule);
    if (data.lines) for (const line of data.lines) text(line);
    else {
      text('Rollo de ' + width + ' mm');
      text('Piña, café y azúcar');
      amount('1 x $12.50', 1250);
      amount('TOTAL DE PRUEBA', 1250);
      text('Sin venta ni apertura de cajón', true);
    }
    out.push(rule);
    return out;
  }
  const back = credited(s);
  const credit = s.credit;
  text('Ticket #' + s.id + ' / ' + s.box);
  text(
    new Intl.DateTimeFormat('es-MX', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(s.at),
  );
  if (!production) text('DEMOSTRACION', true);
  out.push(rule);
  for (const item of s.lines) {
    text(item.name);
    if(item.pack){
      const {count,size,price}=item.pack;
      amount(count+' paquete(s) de '+size,count*price);
      const loose=item.qty-count*size;
      if(loose)amount(loose+' suelta(s) x '+money(item.price),loose*item.price);
    }else amount(displayQty(item, item.qty) + ' x ' + money(item.price), lineAmount(item));
  }
  out.push(rule);
  if(s.containers?.length){
    amount('Productos',s.total);
    amount('Depósito adicional',s.depositTotal??0);
    for(const row of s.containers){
      text(row.name+': '+row.returned+' entregados, '+row.paid+' con depósito, '+row.pending+' pendientes');
    }
  }
  amount(back ? 'TOTAL ORIGINAL' : 'TOTAL MXN', s.total+(s.depositTotal??0));
  text('Pago / ' + s.method);
  if (credit) {
    amount('Efectivo inicial', s.received);
    amount('Fiado inicial', credit.original ?? s.total - s.received);
  } else {
    if (s.method === 'Mixto') {
      const applied = paymentsOf(s);
      for (const m of methods) if (applied[m]) amount(m, applied[m]);
    }
    if (s.exchangeOf) {
      text('Cambio del ticket #' + s.exchangeOf);
      if (s.allowance) amount('Valor del cambio', s.allowance);
    } else if (s.deposit) amount('Abonos del apartado', s.deposit);
    else if (s.received > s.total||s.containers?.length) {
      amount('Recibido', s.received+(s.depositTotal??0));
      amount('Cambio', s.received - s.total);
    }
  }
  if (back) {
    out.push(rule);
    const exchange = s.refunds?.some((r) => r.replacement);
    text((exchange ? 'Cambio' : 'Devolución') + (back === s.total ? ' total' : ' parcial'));
    amount('Productos devueltos', back);
    for (const refund of s.refunds ?? []) {
      for (const item of refund.lines) text('- ' + displayQty(item, item.qty) + ' ' + item.name);
      if (refund.replacement) text('Cambio por #' + refund.replacement);
    }
    if (credit) {
      const cancelled = s.refunds?.reduce((n, r) => n + (r.waivedReduction ?? 0), 0) ?? 0;
      const applied = (s.refunds?.reduce((n, r) => n + (r.creditReduction ?? 0), 0) ?? 0) - cancelled;
      const paidBack = s.refunds?.reduce((n, r) => n + (r.payments?.['Efectivo'] ?? 0), 0);
      if (applied > 0) amount('Aplicado al saldo', applied);
      if (cancelled) amount('Ajuste cancelado', cancelled);
      if (paidBack) amount('Efectivo devuelto', paidBack);
    }
    amount('TOTAL NETO', s.total - back);
  }
  if (credit) {
    const waived = credit.waived ?? 0;
    out.push(rule);
    if (waived) amount('Ajuste a favor', waived);
    amount('Pago neto con abonos', s.total - back - waived - credit.outstanding);
    amount('SALDO DEL TICKET', credit.outstanding);
    if (credit.outstanding) text('Vence el ' + credit.due.split('-').reverse().join('/'));
    else text('Sin saldo pendiente');
  }
  const points = rewardPoints(s);
  if (points) text('Puntos Wallet / ' + points);
  out.push(rule);
  text('MXN / No es factura fiscal', true);
  return out;
}
