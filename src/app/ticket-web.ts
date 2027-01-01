import { themeControl } from '../theme';
import { setPageTitle } from '../build-profile';
import { validPayments } from './payments';
import { productNameLimit } from './product-label';
import { strToU8, strFromU8, zlibSync, unzlibSync } from 'fflate';
import type { Receipt } from './ticket-pdf';
import { makePdf, pdfUrl, sum, price, receiptCaption } from './ticket-pdf';

// The fragment stays in the buyer's browser. The static server receives no sale data.
export function encodeTicket(receipt: Receipt) {
  const { printedName: _, ...anonymous } = receipt;
  const bytes = zlibSync(strToU8(JSON.stringify(anonymous)));
  if (bytes.length > 1650) throw Error('Este ticket supera el tamaño del QR web. Descarga el PDF.');
  return (
    '#ticket/' +
    btoa(String.fromCharCode(...bytes))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
  );
}
export function decodeTicket(hash: string): Receipt {
  if (!/^#ticket\/[\w-]{1,2200}$/.test(hash)) throw Error();
  const raw = atob(hash.slice(8).replace(/-/g, '+').replace(/_/g, '/'));
  const decoded = unzlibSync(
    Uint8Array.from(raw, (c) => c.charCodeAt(0)),
    { out: new Uint8Array(65536) },
  );
  const r: Receipt = JSON.parse(strFromU8(decoded));
  const integer = (n: number) => Number.isSafeInteger(n) && n >= 0;
  const text = (s: string) => typeof s === 'string' && s.length <= 100;
  if (
    !integer(r.number) ||
    (r.printedName !== undefined && !text(r.printedName)) ||
    (r.ref !== undefined && (typeof r.ref !== 'string' || !/^PT1[A-F0-9]{32}$/.test(r.ref))) ||
    (r.credited !== undefined && !integer(r.credited)) ||
    (r.exchangeOf !== undefined && (!integer(r.exchangeOf) || !integer(r.allowance!))) ||
    !integer(r.received) ||
    typeof r.paid !== 'boolean' ||
    ![r.branch, r.box, r.date, r.method].every(text) ||
    !Array.isArray(r.items) ||
    !r.items.length ||
    r.items.length > 500 ||
    !r.items.every(
      (l) =>
        Array.isArray(l) &&
        (l.length === 3 || (l.length === 4 && (l[3] === 'kg' || l[3] === 'L'))) &&
        typeof l[0] === 'string' &&
        l[0].length <= productNameLimit &&
        integer(l[1]) &&
        l[1] > 0 &&
        integer(l[2]),
    ) ||
    (r.packs!==undefined&&(!Array.isArray(r.packs)||r.packs.length>r.items.length||
      !r.packs.every((p,i)=>integer(p.index)&&p.index<r.items.length&&!r.items[p.index][3]&&
      integer(p.size)&&p.size>=2&&integer(p.count)&&p.count>0&&integer(p.price)&&p.price>=p.size&&p.count*p.size<=r.items[p.index][1]&&r.packs!.findIndex(v=>v.index===p.index)===i)))||
    (r.bottles!==undefined&&(r.method!=='Efectivo'||!integer(r.bottles.deposit)||!integer(r.bottles.paid)||!integer(r.bottles.pending)))||
    !integer(sum(r)) ||
    (r.points !== undefined && !integer(r.points)) ||
    (r.warranties !== undefined &&
      (!Array.isArray(r.warranties) ||
        r.warranties.length > r.items.length ||
        !r.warranties.every(
          (w) =>
            integer(w.index) &&
            w.index < r.items.length &&
            integer(w.qty) &&
            w.qty > 0 &&
            w.qty <= r.items[w.index][1] &&
            integer(w.until) &&
            w.until < 8640000000000000 &&
            (w.date === undefined || (typeof w.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(w.date))) &&
            typeof w.terms === 'string' &&
            w.terms.length <= 160,
        ))) ||
    (r.savings !== undefined && !integer(r.savings)) ||
    ((r.layawayId !== undefined || r.deposit !== undefined) &&
      (!integer(r.layawayId!) ||
        !r.layawayId ||
        !integer(r.deposit!) ||
        !r.deposit ||
        r.deposit >= sum(r))) ||
    (r.payments !== undefined && !validPayments(r.payments, sum(r))) ||
    (r.credit
      ? r.method !== 'Fiado' || !integer(r.credit.outstanding) || !integer(r.credit.waived) ||
        !integer(r.credited) || r.credit.waived + r.credit.outstanding + r.credited > sum(r) ||
        r.received >= sum(r) || !/^\d{4}-\d{2}-\d{2}$/.test(r.credit.due) ||
        r.paid !== (!r.credit.waived && !r.credit.outstanding && r.credited < sum(r)) ||
        !!r.payments || !!r.exchangeOf || !!r.layawayId
      : r.method === 'Fiado' || sum(r) > r.received)
  )
    throw Error();
  delete r.printedName;
  return r;
}
export async function displayReceipt() {
  setPageTitle('Cobrario · Ticket digital');
  const surface = document.createElement('section');
  surface.style.cssText =
    'background:var(--surface);padding:32px 24px;margin:10vh auto;max-width:360px;font:16px/1.55 system-ui;color:var(--ink);text-align:center;border:1px solid var(--border);border-radius:16px';
  document.body.style.background = 'var(--bg)';
  document.body.replaceChildren(themeControl(), surface);
  surface.textContent = 'Preparando tu ticket…';
  try {
    const r = decodeTicket(location.hash);
    const data = await makePdf(r);
    surface.replaceChildren();
    function label(s: string, style = '') {
      const el = document.createElement('div');
      el.textContent = s;
      el.style.cssText = style;
      surface.append(el);
    }
    label('Cobrario', 'color:var(--blue);font-weight:bold;font-size:28px');
    label('Ticket #' + r.number + ' · ' + r.branch, 'margin-top:20px;overflow-wrap:anywhere');
    label(r.date, 'font-size:14px;color:var(--muted)');
    label(price(sum(r)+(r.bottles?.deposit??0)) + ' MXN', 'font-weight:bold;font-size:26px;margin:16px 0');
    if(r.bottles){
      label('Productos '+price(sum(r))+' · Depósito de envases '+price(r.bottles.deposit));
      label(r.bottles.paid+' con depósito y '+r.bottles.pending+' pendientes al vender.');
      label('Recibido '+price(r.received+r.bottles.deposit)+' · Cambio '+price(r.received-sum(r)));
    }
    if (r.points) label('Cobrario Wallet · ' + r.points + ' pts');
    if (r.savings) label('Ahorraste ' + price(r.savings));
    if (r.layawayId && r.deposit)
      label(
        'Apartado A' +
          r.layawayId +
          ' · Abonos ' +
          price(r.deposit) +
          ' · Liquidación ' +
          price(sum(r) - r.deposit),
      );
    if (r.credited && r.credited < sum(r)) label('Devuelto · ' + price(r.credited));
    if (r.credit && r.credited < sum(r)) {
      label('Venta fiada · Saldo del ticket al emitir esta copia ' + price(r.credit.outstanding));
      if (r.credit.outstanding) label('Vence el ' + r.credit.due.split('-').reverse().join('/'));
      if (r.credit.waived) label('Condonado ' + price(r.credit.waived));
    } else if (!r.paid) label('Devuelto');
    const link = document.createElement('a');
    link.href = pdfUrl(data);
    link.download = 'ticket-' + r.number + '.pdf';
    link.textContent = 'Descargar PDF';
    link.style.cssText =
      'display:block;background:#2859eb;color:white;font-weight:600;text-decoration:none;border-radius:12px;padding:14px;margin:20px 0';
    surface.append(link);
    label(receiptCaption, 'color:var(--muted);font-size:13px');
  } catch {
    surface.textContent = 'No se pudo abrir el ticket. Solicita un nuevo QR en la caja.';
  }
}
