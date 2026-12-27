import { money, type Product } from './model';

// Code 128 module widths for alternating bars/spaces, indexed by the symbol value.
const widths = (
  '212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 ' +
  '231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 ' +
  '223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 ' +
  '111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 ' +
  '132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 ' +
  '311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 ' +
  '121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 ' +
  '413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 ' +
  '421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 ' +
  '113141 114131 311141 411131 211412 211214 211232 2331112'
).split(' ');

export const validCode = (code: string) => /^[\x20-\x7e]{1,40}$/.test(code) && code.trim() === code;
export const maxCopies = 100;
export const maxLabels = 500;

export function barcode(code: string) {
  if (!validCode(code)) throw Error('Usa códigos de 1 a 40 caracteres ASCII imprimibles.');
  // Set C packs a numeric pair per symbol. Set B includes printable ASCII.
  const numeric = /^\d+$/.test(code);
  const symbols = [numeric ? 105 : 104];
  let i = 0;
  if (numeric) {
    for (; i + 1 < code.length; i += 2) symbols.push(Number(code.slice(i, i + 2)));
    if (i < code.length) symbols.push(100);
  }
  for (; i < code.length; i++) symbols.push(code.charCodeAt(i) - 32);
  const check = symbols.reduce((a, n, k) => a + n * k);
  symbols.push(check % 103, 106);
  // Include the required ten-module quiet zone on both sides in every rendering.
  let cursor = 10;
  const bars: { x: number; w: number }[] = [];
  for (const symbol of symbols) {
    const run = widths[symbol];
    for (let j = 0; j < run.length; j++) {
      const w = Number(run[j]);
      if (!(j % 2)) bars.push({ x: cursor, w });
      cursor += w;
    }
  }
  return { symbols, bars, modules: cursor + 10 };
}

export type PrintItem = { p: Product; copies: number };

export function labelPlan(items: PrintItem[]) {
  const count = items.reduce((total, item) => total + item.copies, 0);
  if (
    !count ||
    count > maxLabels ||
    items.some(
      ({ p, copies }) => p.archived || !Number.isInteger(copies) || copies < 1 || copies > maxCopies,
    )
  )
    throw Error('Elige de 1 a 100 copias por producto y hasta 500 etiquetas.');
  const width = items.some(({ p }) => p.code.length > 22 && !/^\d+$/.test(p.code)) ? 190 : 95;
  const perPage = width === 190 ? 8 : 16;
  const labels = items.flatMap(({ p, copies }) => {
    const { bars, modules } = barcode(p.code);
    const unit = Math.min(0.5, (width - 4) / modules);
    const offset = (width - modules * unit) / 2;
    const path = bars.map(({ x, w }) => 'M' + x + ' 0h' + w + 'v1h-' + w + 'z').join('');
    return Array(copies)
      .fill(null)
      .map(() => ({
        name: p.name,
        code: p.code,
        price: money(p.price),
        path,
        unit,
        offset,
        bars,
      }));
  });
  const sheets = Array.from({ length: Math.ceil(count / perPage) }, (_, i) =>
    labels.slice(i * perPage, (i + 1) * perPage),
  );
  return { count, width, sheets, perPage };
}
export type LabelPlan = ReturnType<typeof labelPlan>;

export async function labelsPdf(plan: LabelPlan) {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  doc.setTitle('Etiquetas de productos · Cobrario');
  doc.setAuthor('Cobrario');
  const body = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const guide = rgb(0.73, 0.75, 0.79);
  const ink = rgb(0.07, 0.1, 0.16);
  const mm = 72 / 25.4;
  const w = plan.width * mm;
  const h = 34 * mm;
  for (const sheet of plan.sheets) {
    const page = doc.addPage([210 * mm, 297 * mm]);
    const columns = 190 / plan.width;
    for (const [index, label] of sheet.entries()) {
      const x = 10 * mm + (index % columns) * w;
      const y = 287 * mm - h * (1 + Math.floor(index / columns));
      page.drawRectangle({
        x,
        y,
        width: w,
        height: h,
        borderColor: guide,
        borderWidth: 0.4,
        borderDashArray: [2, 2],
      });
      const priceSize = Math.min(16, (30 * mm) / bold.widthOfTextAtSize(label.price, 1));
      const priceX = x + w - 4 * mm - bold.widthOfTextAtSize(label.price, priceSize);
      page.drawText(label.price, {
        x: priceX,
        y: y + 26.6 * mm,
        size: priceSize,
        font: bold,
        color: ink,
      });
      const name = label.name.replace(/[^\x20-\x7e\xa0-\xff]/gu, ' ').trim() || label.code;
      const room = priceX - x - 7 * mm;
      const nameSize = Math.min(10.8, room / bold.widthOfTextAtSize(name, 1));
      if (nameSize >= 8) {
        page.drawText(name, { x: x + 4 * mm, y: y + 27.2 * mm, size: nameSize, font: bold, color: ink });
      } else {
        let cut = 0;
        while (cut < name.length && bold.widthOfTextAtSize(name.slice(0, cut + 1), 8) <= room) cut++;
        const split = name.lastIndexOf(' ', cut);
        if (split > cut * 0.6) cut = split;
        const remainder = name.slice(cut).trim();
        page.drawText(name.slice(0, cut), {
          x: x + 4 * mm,
          y: y + 29 * mm,
          size: 8,
          font: bold,
          color: ink,
        });
        page.drawText(remainder, {
          x: x + 4 * mm,
          y: y + 25.7 * mm,
          size: Math.min(8, room / bold.widthOfTextAtSize(remainder, 1)),
          font: bold,
          color: ink,
        });
      }
      for (const bar of label.bars) {
        page.drawRectangle({
          x: x + (label.offset + bar.x * label.unit) * mm,
          y: y + 7 * mm,
          width: bar.w * label.unit * mm,
          height: 16.5 * mm,
        });
      }
      const size = Math.min(9.5, (w - 8 * mm) / body.widthOfTextAtSize(label.code, 1));
      page.drawText(label.code, {
        x: x + (w - body.widthOfTextAtSize(label.code, size)) / 2,
        y: y + 2.4 * mm,
        size,
        font: body,
      });
    }
  }
  return doc.save();
}
