import { displayQty, lineAmount } from './units';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { Quote } from './quotes-model';
import { money } from './model';
import { savings } from './phase3';

// Letter paper. Reserve the same space on every page so long orders never
// push the totals or the terms past the paper edge.
export async function quotePdf(q: Quote) {
  const doc = await PDFDocument.create();
  doc.setAuthor('Cobrario');
  doc.setTitle('Cotización C' + q.id + ' · ' + q.shop);
  const text = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.095, 0.13, 0.22),
    blue = rgb(0.14, 0.32, 0.88),
    grey = rgb(0.32, 0.38, 0.47),
    line = rgb(0.86, 0.89, 0.93),
    pale = rgb(0.94, 0.96, 1);
  const supported = new Set(text.getCharacterSet());
  const plain = (s: string) =>
    Array.from(s, (c) => (supported.has(c.codePointAt(0)!) ? c : ' '))
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
  const date = (at: number) =>
    new Date(at).toLocaleDateString('es-MX', { day: 'numeric', month: 'long', year: 'numeric' });
  const rows = 13;
  const pages = Math.ceil(q.lines.length / rows);
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage([612, 792]);
    const draw = (
      s: string,
      x: number,
      top: number,
      size = 11,
      strong = false,
      color = ink,
      w = 520,
      right = false,
    ) => {
      const font = strong ? bold : text;
      let label = plain(s);
      if (font.widthOfTextAtSize(label, size) > w) {
        while (label && font.widthOfTextAtSize(label + '…', size) > w) label = label.slice(0, -1);
        label += '…';
      }
      page.drawText(label, {
        font,
        size,
        x: right ? x - font.widthOfTextAtSize(label, size) : x,
        y: 792 - top,
        color,
      });
    };
    const rule = (top: number) =>
      page.drawLine({
        start: { x: 40, y: 792 - top },
        end: { x: 572, y: 792 - top },
        color: line,
        thickness: 0.75,
      });
    page.drawSvgPath(
      'M4 13 20 4l16 9-16 9zM4 19l4-2.25L20 23.5l12-6.75L36 19v3l-16 9-16-9zM4 25l16 9 16-9v5l-16 9-16-9z',
      { x: 37, y: 762, scale: 0.77, color: blue },
    );
    draw('Cobrario', 74, 53, 20, true);
    draw(q.shop, 572, 51, 13, true, ink, 387, true);
    rule(78);
    draw('Cotización', 40, 123, 27, true);
    draw('C' + q.id, 572, 122, 23, true, blue, 200, true);
    draw('Emisión', 40, 154, 10, false, grey);
    draw(date(q.at), 40, 173, 12, true);
    draw('Válida hasta', 326, 154, 10, false, grey);
    draw(date(q.until), 326, 173, 12, true);
    page.drawRectangle({ x: 40, y: 563, width: 532, height: 32, color: pale });
    draw('Producto', 52, 217, 10, true, grey);
    draw('Cant.', 351, 217, 10, true, grey, 60, true);
    draw('Precio unitario', 457, 217, 10, true, grey, 96, true);
    draw('Importe', 560, 217, 10, true, grey, 95, true);
    let y = 229;
    for (const l of q.lines.slice(i * rows, (i + 1) * rows)) {
      const baseline = y + (l.promotion ? 15 : 22);
      draw(l.name, 52, baseline, 11, true, ink, 236);
      if (l.promotion) draw(l.promotion, 52, y + 28, 9, false, blue, 236);
      draw(displayQty(l, l.qty), 351, baseline, 10, false, ink, 58, true);
      draw(money(l.price), 457, baseline, 10, false, ink, 98, true);
      draw(money(lineAmount(l)), 560, baseline, 10, true, ink, 99, true);
      y += 34;
      rule(y);
    }
    if (i === pages - 1) {
      const saved = savings(q.lines);
      if (saved) draw('Ahorro incluido   ' + money(saved), 52, y + 31, 10, true, blue, 228);
      draw('Total MXN', 390, y + 32, 12, true, ink, 92, true);
      draw(money(q.total), 560, y + 34, 17, true, blue, 165, true);
    } else draw('Continúa en la siguiente hoja', 560, y + 28, 10, false, grey, 300, true);
    rule(727);
    draw('Precios y existencias sujetos a confirmación en caja.', 40, 747, 10, true, ink);
    draw('Este documento no reserva mercancía ni acredita un pago.', 40, 762, 10, false, grey);
    draw(i + 1 + ' / ' + pages, 572, 754, 10, false, grey, 87, true);
  }
  return doc.save();
}
