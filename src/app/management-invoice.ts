import { displayQty, lineAmount } from './units';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { type Sale, money, remaining } from './model';
import type { Invoice } from './phase3';
import type { Fiscal } from './management-model';

export async function invoicePdf(b: string, s: Sale, inv: Invoice, f?: Fiscal) {
  const doc = await PDFDocument.create();
  doc.setTitle('Cobrario · Factura DEMO-' + inv.id + ' · Sin validez fiscal');
  doc.setAuthor('Cobrario');
  const body = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.09, 0.13, 0.22),
    blue = rgb(0.15, 0.34, 0.9),
    muted = rgb(0.3, 0.37, 0.47),
    line = rgb(0.89, 0.91, 0.95);
  const when = (at: number) =>
    new Date(at).toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'short' });
  // Reprints keep the net lines as they stood when the demo invoice was issued.
  const ticket = { ...s, returned: undefined, refunds: s.refunds?.filter((r) => r.at <= inv.at) };
  let rows = s.lines.map((l) => ({ ...l, qty: remaining(ticket, l) })).filter((l) => l.qty > 0);
  if (rows.reduce((a, l) => a + lineAmount(l), 0) !== inv.total)
    rows = [{ id: s.id, qty: 1, name: 'Compra del ticket #' + s.id, price: inv.total }];
  const pages = Math.ceil(rows.length / 14);
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage([612, 792]);
    function text(
      value: string,
      x: number,
      y: number,
      size = 11,
      font = body,
      color = ink,
      max = 510,
      right = false,
    ) {
      const v = value.replace(/[^\x20-\x7e\xa0-\xff]/gu, ' ');
      const scale = Math.min(size, max / Math.max(font.widthOfTextAtSize(v, 1), 1));
      page.drawText(v, {
        x: right ? x - font.widthOfTextAtSize(v, scale) : x,
        y: 792 - y,
        font,
        color,
        size: scale,
      });
    }
    function rect(y: number, h: number, color = line) {
      page.drawRectangle({ x: 40, y: 792 - y - h, width: 532, height: h, color });
    }
    rect(32, 3, blue);
    text('Cobrario', 40, 74, 26, bold);
    text('Factura de demostración', 572, 60, 15, bold, ink, 250, true);
    text('DEMO-' + inv.id + '   /   ' + when(inv.at), 572, 79, 10, body, muted, 260, true);
    rect(98, 32, rgb(0.93, 0.95, 1));
    text('Simulación local. Sin validez fiscal. No se emitió un CFDI.', 53, 119, 11, bold, blue);
    text('Sucursal', 40, 156, 10, body, muted);
    text(b, 40, 175, 13, bold, ink, 232);
    text(s.box + '   ·   Ticket #' + s.id, 40, 193, 10, body, muted, 235);
    text(when(s.at) + '   ·   ' + s.method, 40, 211, 10, body, muted, 235);
    text(f ? 'Receptor de prueba' : 'Copia sin datos fiscales', 300, 156, 10, body, muted);
    if (f) {
      text(f.name, 300, 175, 13, bold, ink, 270);
      text(f.rfc + '   ·   CP ' + f.zip, 300, 193, 10, body, muted);
      text('Régimen ' + f.regime + '   ·   Uso ' + f.use, 300, 211, 10, body, muted);
    } else text('Los datos del formulario no se conservan.', 300, 175, 10, body, muted, 267);
    rect(231, 0.8);
    text('Producto', 40, 252, 10, bold, muted);
    text('Cantidad', 355, 252, 10, bold, muted, 68, true);
    text('P. unitario', 458, 252, 10, bold, muted, 92, true);
    text('Importe', 572, 252, 10, bold, muted, 107, true);
    rect(262, 0.8);
    let y = 262;
    for (const l of rows.slice(i * 14, (i + 1) * 14)) {
      text(l.name, 40, y + 18, 11, body, ink, 240);
      text(displayQty(l, l.qty), 355, y + 18, 11, body, muted, 64, true);
      text(money(l.price), 458, y + 18, 11, body, ink, 92, true);
      text(money(lineAmount(l)), 572, y + 18, 11, bold, ink, 107, true);
      y += 27;
      rect(y, 0.7);
    }
    if (i === pages - 1) {
      rect(y + 16, 46, rgb(0.93, 0.95, 1));
      text('Total en MXN', 54, y + 44, 13, bold);
      text(money(inv.total), 558, y + 46, 20, bold, blue, 275, true);
    }
    rect(731, 0.8);
    text('Cobrario   ·   Documento de prueba sin validez fiscal', 40, 751, 10, body, muted);
    text(i + 1 + ' / ' + pages, 572, 751, 10, bold, muted, 64, true);
  }
  return doc.save();
}
