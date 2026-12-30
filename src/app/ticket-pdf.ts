import { production } from '../build-profile';
import { type Measure, displayQty, fromBase, subtotal } from './units';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { rewardPoints, type Sale } from './model';
import { savings } from './phase3';
import { warrantyCalendar, warrantyPeriod } from '../../wallet/src/types';

export const receiptCaption = production ? 'Ticket de venta · No es factura' : 'Comprobante de demostración';

// Include only the information printed on the customer's copy.
export function receipt(s: Sale, branch: string) {
  const saved = savings(s.lines);
  const warranties = s.lines.flatMap((l, index) => {
    if (!l.warrantyDays || !l.warrantyTerms) return [];
    const qty = s.returned
      ? 0
      : l.qty -
        (s.refunds ?? []).reduce((n, r) => n + (r.lines.find((x) => x.id === l.id)?.qty ?? 0), 0);
    if (!qty) return [];
    return [
      {
        index,
        qty,
        until: warrantyPeriod(s.at, l).end,
        terms: l.warrantyTerms,
        ...(l.warrantyDate && { date: l.warrantyDate }),
      },
    ];
  });
  const points = rewardPoints(s);
  const packs=s.lines.flatMap((l,index)=>l.pack?[{index,count:l.pack.count,size:l.pack.size,price:l.pack.price}]:[]);
  const bottles=s.containers?.reduce((t,c)=>({paid:t.paid+c.paid,pending:t.pending+c.pending,deposit:t.deposit+c.paid*c.deposit}),{paid:0,pending:0,deposit:0});
  return {
    number: s.id,
    ...(packs.length?{packs}:{}),
    ...(bottles?{bottles}:{}),
    // A printed copy never exposes the account ID, alias or balance on other tickets.
    ...(s.credit ? {credit: { due: s.credit.due, outstanding: s.credit.outstanding, waived: s.credit.waived ?? 0 }} : {}),
    ...(points ? { points } : {}),
    ...(warranties.length ? { warranties } : {}),
    ...(saved ? { savings: saved } : {}),
    ...(s.layawayId && s.deposit ? { layawayId: s.layawayId, deposit: s.deposit } : {}),
    exchangeOf: s.exchangeOf,
    allowance: s.allowance,
    ref: s.ref,
    credited: s.returned ? s.total : (s.refunds?.reduce((n, r) => n + r.total, 0) ?? 0),
    branch,
    box: s.box,
    paid: !s.returned && !s.credit?.outstanding && !s.credit?.waived,
    date: new Intl.DateTimeFormat('es-MX', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(s.at),
    method: s.method,
    ...(s.method === 'Mixto' && s.payments ? { payments: s.payments } : {}),
    received: s.received,
    items: s.lines.map((l): readonly [string, number, number, Measure?] =>
      l.unit ? [l.name, l.qty, l.price, l.unit] : [l.name, l.qty, l.price],
    ),
  };
}
export type Receipt = ReturnType<typeof receipt> & { printedName?: string };
const mxn = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
export const price = (cents: number) => mxn.format(cents / 100);
function itemTotal(r:Receipt,index:number){
  const [,qty,price,unit]=r.items[index];
  const pack=r.packs?.find(p=>p.index===index);
  return pack?pack.count*pack.price+(qty-pack.count*pack.size)*price:subtotal({unit},qty,price);
}
export const sum = (r: Receipt) =>
  r.items.reduce((n, _,i) => n + itemTotal(r,i), 0);
export async function makePdf(r: Receipt) {
  const doc = await PDFDocument.create();
  doc.setTitle('Cobrario · Ticket #' + r.number);
  doc.setAuthor('Cobrario');
  const normal = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const hex = (c: number) => rgb((c >> 16) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255);
  const navy = hex(0x14223c),
    muted = hex(0x53647c),
    blue = hex(0x2354de),
    border = hex(0xdce4f1);
  const clean = (s: string) => s.replace(/[^\x20-\x7e\xa0-\xff]/gu, ' ');
  const total = sum(r);
  const parts = Object.entries(r.payments ?? {});
  if(r.bottles)parts.push(['Productos',total],['Depósito de envases · '+r.bottles.paid+' con depósito, '+r.bottles.pending+' pendientes',r.bottles.deposit]);
  if (r.points) parts.push(['Cobrario Wallet', r.points]);
  if (r.savings) parts.push(['Ahorro en promociones', r.savings]);
  if (r.layawayId && r.deposit)
    parts.push(['Apartado A' + r.layawayId + '   ·   Abonos previos', r.deposit]);
  const returned = r.credited ?? (!r.paid && !r.credit ? total : 0);
  if (r.credit) {
    parts.push(['Efectivo al entregar', r.received]);
    parts.push(['Efectivo neto con abonos', total - returned - r.credit.waived - r.credit.outstanding]);
    if (r.credit.waived) parts.push(['Condonado', r.credit.waived]);
    parts.push(['Saldo del ticket al emitir esta copia', r.credit.outstanding]);
  }
  const refunded = returned === total;
  const status = refunded ? 'Devuelto' : r.credit?.outstanding ? 'Por cobrar'
    : r.credit?.waived ? 'Con ajuste' : returned ? 'Parcial' : 'Pagado';
  const tint = refunded ? 0x59657b : returned || !r.paid ? 0xa05211 : 0x08785c;
  const bg = refunded ? 0xeef1f6 : returned || !r.paid ? 0xffefd9 : 0xe5f7ef;
  const qr = r.ref
    ? await doc.embedPng(
        await (
          await import('qrcode')
        ).default.toDataURL(r.ref, { width: 480, margin: 4, errorCorrectionLevel: 'M' }),
      )
    : null;
  function wrap(value: string, max: number) {
    let line = '';
    const parts: string[] = [];
    for (const word of clean(value).split(' ')) {
      if (line && bold.widthOfTextAtSize(line + ' ' + word, 11) > max) {
        parts.push(line);
        line = '';
      }
      if (line) line += ' ';
      for (const ch of word) {
        if (bold.widthOfTextAtSize(line + ch, 11) > max) {
          parts.push(line);
          line = '';
        }
        line += ch;
      }
    }
    return [...parts, line];
  }
  type Row = {
    label: string[];
    amount:number;pack:boolean;
    qty: number;
    unit: number;
    measure?: Measure;
    height: number;
    notes: string[];
  };
  const pages: { rows: Row[]; height: number }[] = [{ rows: [], height: 0 }];
  for (const [idx, [name, qty, unit, measure]] of r.items.entries()) {
    const label = wrap(name + (measure ? ' · ' + measure : ''), 155);
    const w = r.warranties?.find((g) => g.index === idx);
    const notes = w
      ? [
          'Garantía · ' +
            displayQty({ unit: measure }, w.qty) +
            (measure ? '' : w.qty === 1 ? ' ud.' : ' uds.') +
            ' hasta el ' +
            new Date(warrantyCalendar(w.until, w.date)).toLocaleDateString('es-MX', {
              day: 'numeric',
              month: 'long',
              year: 'numeric',
            }),
          ...wrap(w.terms, 365),
        ]
      : [];
    const pack=r.packs?.find(p=>p.index===idx);
    if(pack){
      const loose=qty-pack.size*pack.count;
      notes.push(...wrap(pack.count+' paquete(s) de '+pack.size+' × '+price(pack.price)+(loose?' + '+loose+' suelta(s) × '+price(unit):''),365));
    }
    const height = 18 + label.length * 13 + notes.length * 12;
    if (pages.at(-1)!.height + height > 300) pages.push({ rows: [], height: 0 });
    pages.at(-1)!.rows.push({ label, qty, unit, measure, height, notes,amount:itemTotal(r,idx),pack:!!pack });
    pages.at(-1)!.height += height;
  }
  for (const [index, group] of pages.entries()) {
    const last = index === pages.length - 1;
    const offset = r.printedName ? 19 : 0;
    const height =
      156 +
      offset +
      group.height +
      (last ? 118 + parts.length * 17 + (returned ? 24 : 0) + (qr ? 118 : 0) : 42) +
      40;
    const page = doc.addPage([420, height]);
    function text(
      s: string,
      x: number,
      y: number,
      size = 11,
      font = normal,
      color = navy,
      right = false,
      max = 380,
    ) {
      const value = clean(s);
      const scale = Math.min(size, max / Math.max(font.widthOfTextAtSize(value, 1), 1));
      page.drawText(value, {
        x: x - (right ? font.widthOfTextAtSize(value, scale) : 0),
        y: height - y,
        size: scale,
        font,
        color,
      });
    }
    function rect(x: number, y: number, width: number, h: number, color = border) {
      page.drawRectangle({ x, y: height - y - h, width, height: h, color });
    }
    function rule(y: number) {
      rect(26, y, 368, 0.65);
    }
    rect(0, 0, 420, 5, blue);
    for (let i = 2; i >= 0; i--) {
      page.drawSvgPath('M 0 0 L 15 -7 L 30 0 L 15 7 Z', {
        x: 26,
        y: height - 29 - i * 6,
        color: [blue, hex(0x698cff), hex(0xb5cbff)][i],
      });
    }
    text('Cobrario', 63, 43, 23, bold);
    text('TICKET DE COMPRA', 394, 28, 8, bold, muted, true);
    text('#' + r.number, 394, 46, 16, bold, navy, true);
    text(r.branch, 26, 76, 14, bold, navy, false, 275);
    text(r.date + '   ·   ' + r.box, 26, 93, 10, normal, muted, false, 281);
    rect(318, 65, 76, 24, hex(bg));
    page.drawCircle({ x: 329, y: height - 77, size: 2.7, color: hex(tint) });
    text(status, 337, 80.5, 10, bold, hex(tint));
    if (r.printedName) text('Cliente · ' + r.printedName, 26, 112, 10.5, bold, navy, false, 368);
    rule(109 + offset);
    text('PRODUCTO', 26, 132 + offset, 8.5, bold, muted);
    text('CANT.', 219, 132 + offset, 8.5, bold, muted, true);
    text('P. UNITARIO', 301, 132 + offset, 8.5, bold, muted, true);
    text('IMPORTE', 394, 132 + offset, 8.5, bold, muted, true);
    rule(143 + offset);
    let y = 143 + offset;
    for (const row of group.rows) {
      row.label.forEach((l, i) => text(l, 26, y + 19 + i * 13, 11, bold));
      row.notes.forEach((l, i) =>
        text(
          l,
          26,
          y + 19 + row.label.length * 13 + i * 12,
          9,
          i === 0 ? bold : normal,
          i === 0 ? blue : muted,
          false,
          365,
        ),
      );
      text(String(fromBase({ unit: row.measure }, row.qty)), 219, y + 19, 10.5, normal, muted, true, 33);
      text(row.pack?'—':price(row.unit), 301, y + 19, 10.5, normal, muted, true, 77);
      text(
        price(row.amount),
        394,
        y + 19,
        11,
        bold,
        navy,
        true,
        88,
      );
      y += row.height;
      rule(y);
    }
    y += 14;
    if (last) {
      rect(26, y, 368, 48, hex(0xedf3ff));
      text('Total', 39, y + 29, 15, bold);
      text('MXN', 84, y + 29, 9, bold, muted);
      text(price(total+(r.bottles?.deposit??0)), 380, y + 31, 22, bold, blue, true, 239);
      y += 69;
      text('Forma de pago', 26, y, 10, normal, muted);
      text(r.method, 394, y, 11, bold, navy, true);
      for (const [method, value] of parts) {
        y += 17;
        text(method, 26, y, 10, normal, muted);
        text(
          method === 'Cobrario Wallet' ? '+' + value + ' pts' : price(value),
          394,
          y,
          10,
          bold,
          navy,
          true,
        );
      }
      if (r.credit?.outstanding) {
        text('Vence el ' + r.credit.due.split('-').reverse().join('/'), 26, y + 19, 10, bold, navy);
      } else if (r.exchangeOf && r.allowance !== undefined) {
        const delta = total - r.allowance;
        text(
          'Cambio de #' + r.exchangeOf + '   ·   ' + price(r.allowance),
          26,
          y + 19,
          10,
          normal,
          muted,
          false,
          180,
        );
        text(
          delta === 0
            ? 'Sin diferencia'
            : (delta > 0 ? 'Cobrado   ' : 'Reembolsado   ') + price(Math.abs(delta)),
          394,
          y + 19,
          10,
          bold,
          blue,
          true,
          182,
        );
      } else if (r.layawayId && r.deposit) {
        text('Liquidación al entregar', 26, y + 19, 10, bold, navy);
        text(price(total - r.deposit), 394, y + 19, 11, bold, blue, true);
      } else if (r.method === 'Efectivo' || (r.payments && r.received > total)) {
        text('Recibido   ' + price(r.received+(r.bottles?.deposit??0)), 26, y + 19, 10, normal, muted);
        text('Cambio   ' + price(r.received - total), 394, y + 19, 10, normal, muted, true);
      }
      if (returned) {
        y += 24;
        text('Importe devuelto', 26, y + 19, 10, bold, muted);
        text(price(returned), 394, y + 19, 11, bold, navy, true);
      }
      y += 36;
      if (qr) {
        for (let i = 0; i < 46; i++) rect(26 + i * 8, y, 4, 0.8);
        page.drawImage(qr, { x: 24, y: height - y - 111, width: 100, height: 100 });
        text(
          r.credit ? 'Consulta del ticket' : r.warranties?.length ? 'Garantías, cambios y devoluciones' : 'Cambios y devoluciones',
          138,
          y + 39,
          14,
          bold,
          navy,
          false,
          250,
        );
        text('Muestra este QR en la tienda para localizar', 138, y + 57, 10, normal, muted);
        text(
          r.credit ? 'tu compra y revisar el saldo actual.' : r.warranties?.length
            ? 'tu compra y revisar tu cobertura.'
            : 'tu compra y cambiar o devolver productos.',
          138,
          y + 71,
          10,
          normal,
          muted,
        );
        text('Gracias por tu compra', 138, y + 91, 10, bold, blue);
      }
    } else {
      text('Continúa en la siguiente página', 26, y + 13, 10, normal, muted);
    }
    rule(height - 37);
    text(receiptCaption + '  ·  MXN', 26, height - 18, 9, normal, muted);
    text(index + 1 + ' / ' + pages.length, 394, height - 18, 9, bold, muted, true);
  }
  return doc.save();
}
export function pdfUrl(bytes: Uint8Array) {
  return URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }));
}
