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

export type LabelOptions = {
  format: 'sheet' | 'wide' | 'thermal';
  header: string;
  name: boolean;
  price: boolean;
  guides: boolean;
};
export const defaultLabelOptions: LabelOptions = {
  format: 'sheet',
  header: '',
  name: true,
  price: true,
  guides: true,
};

// SVG and PDF share all coordinates and line breaks, in mm from the top left.
export type TextRun = {
  text: string;
  x: number;
  y: number;
  size: number;
  width: number;
  bold: boolean;
  align: 'start' | 'middle' | 'end';
};

function typography(
  name: string,
  price: string,
  code: string,
  header: string,
  width: number,
  height: number,
) {
  const text: TextRun[] = [];
  const thermal = width === 58;
  const edge = thermal ? 2.5 : 4;
  const room = width - edge * 2;
  let top = 2;
  if (header) {
    text.push({
      text: header,
      x: width / 2,
      y: top + 2.7,
      size: 2.9,
      width: room,
      bold: false,
      align: 'middle',
    });
    top += 4;
  }
  // On a narrow reel give the price its own row so per-kg pricing stays legible.
  const priceWidth = price && !thermal && name ? 32 : 0;
  if (name) {
    const space = room - (priceWidth ? priceWidth + 2 : 0);
    const size = thermal ? 3.1 : 3.6;
    const length = Math.floor(space / (size * 0.57));
    let split = name.lastIndexOf(' ', length);
    if (split < length * 0.6) split = length;
    const lines = name.length <= length ? [name] : [name.slice(0, split), name.slice(split).trim()];
    for (const [i, value] of lines.entries()) {
      const printed = value.length > length + 4 ? value.slice(0, length + 1).trim() + '...' : value;
      text.push({
        text: printed,
        x: priceWidth ? edge : width / 2,
        y: top + (lines.length === 1 ? 4.7 : 2.9 + i * 3.9),
        width: space,
        size,
        bold: true,
        align: priceWidth ? 'start' : 'middle',
      });
    }
    if (thermal || !price) top += lines.length === 1 ? 6 : 8;
  }
  if (price) {
    text.push({
      text: price,
      x: priceWidth ? width - edge : width / 2,
      y: top + 5.5,
      size: 5.5,
      width: priceWidth || room,
      bold: true,
      align: priceWidth ? 'end' : 'middle',
    });
    top += 8;
  }
  text.push({
    text: code,
    x: width / 2,
    y: height - 2.1,
    size: 3.25,
    width: room,
    bold: false,
    align: 'middle',
  });
  const barY = Math.max(6, top + 0.8);
  return { text, barY, barHeight: height - barY - 7 };
}

export function labelPlan(items: PrintItem[], overrides: Partial<LabelOptions> = {}) {
  const options = { ...defaultLabelOptions, ...overrides };
  const count = items.reduce((total, item) => total + item.copies, 0);
  if (
    !count ||
    count > maxLabels ||
    items.some(
      ({ p, copies }) => p.archived || !Number.isInteger(copies) || copies < 1 || copies > maxCopies,
    )
  )
    throw Error('Elige de 1 a 100 copias por producto y hasta 500 etiquetas.');
  if (items.some(({ p }) => !validCode(p.code)))
    throw Error('Asigna un código compatible en Inventario antes de imprimir.');
  const header = options.header.trim();
  if (!/^[\x20-\x7e\xa0-\xff]{0,32}$/.test(header))
    throw Error('Usa hasta 32 letras, números o signos sin emojis en el encabezado.');
  const thermal = options.format === 'thermal';
  const wide =
    options.format === 'wide' || items.some(({ p }) => p.code.length > 22 && !/^\d+$/.test(p.code));
  const width = thermal ? 58 : wide ? 190 : 95;
  const height = thermal ? 40 : 34;
  const columns = width === 95 ? 2 : 1;
  const perPage = thermal ? 1 : columns * 8;
  const labels = items.flatMap(({ p, copies }) => {
    const { bars, modules } = barcode(p.code);
    // At 203 dpi thermal heads use a whole number of dots per module, minimum two.
    const dot = 25.4 / 203;
    const fit = Math.min(0.5, (width - 4) / modules);
    const unit = thermal ? Math.floor(fit / dot) * dot : fit;
    if (thermal && unit < 2 * dot)
      throw Error('El código de ' + p.name + ' es demasiado largo para el rollo. Elige una hoja A4.');
    const offset = (width - modules * unit) / 2;
    const path = bars.map(({ x, w }) => 'M' + x + ' 0h' + w + 'v1h-' + w + 'z').join('');
    const name = options.name ? p.name.replace(/[^\x20-\x7e\xa0-\xff]/gu, ' ').trim() : '';
    const price = options.price ? money(p.price) + (p.unit ? ' / ' + p.unit : '') : '';
    const label = {
      name,
      code: p.code,
      price,
      path,
      unit,
      offset,
      bars,
      ...typography(name, price, p.code, header, width, height),
    };
    return Array<typeof label>(copies).fill(label);
  });
  const sheets = Array.from({ length: Math.ceil(count / perPage) }, (_, i) =>
    labels.slice(i * perPage, (i + 1) * perPage),
  );
  return { count, width, height, columns, sheets, perPage, thermal, guides: !thermal && options.guides };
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
  const mm = 72 / 25.4;
  const w = plan.width * mm;
  const h = plan.height * mm;
  const margin = plan.thermal ? 0 : 10 * mm;
  for (const sheet of plan.sheets) {
    const page = doc.addPage(plan.thermal ? [w, h] : [210 * mm, 297 * mm]);
    for (const [index, label] of sheet.entries()) {
      const x = margin + (index % plan.columns) * w;
      const top = page.getHeight() - margin - h * Math.floor(index / plan.columns);
      if (plan.guides)
        page.drawRectangle({
          x,
          y: top - h,
          width: w,
          height: h,
          borderColor: guide,
          borderWidth: 0.4,
          borderDashArray: [2, 2],
        });
      for (const run of label.text) {
        const font = run.bold ? bold : body;
        const size = Math.min(run.size * mm, (run.width * mm) / font.widthOfTextAtSize(run.text, 1));
        const factor = run.align === 'end' ? 1 : run.align === 'middle' ? 0.5 : 0;
        page.drawText(run.text, {
          x: x + run.x * mm - factor * font.widthOfTextAtSize(run.text, size),
          y: top - run.y * mm,
          size,
          font,
        });
      }
      for (const bar of label.bars) {
        page.drawRectangle({
          x: x + (label.offset + bar.x * label.unit) * mm,
          y: top - (label.barY + label.barHeight) * mm,
          width: bar.w * label.unit * mm,
          height: label.barHeight * mm,
        });
      }
    }
  }
  return doc.save();
}
