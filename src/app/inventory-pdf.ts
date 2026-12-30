import { displayQty, fromBase } from './units';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { money } from './model';
import {
  hourLabel,
  inventoryCatalog,
  inventoryReport,
  periodBounds,
  weekdays,
  type BranchTotals,
  type Filters,
  type InventoryInsights,
} from './inventory-model';

type ReportInput = {
  name: string;
  now: Date;
  days: number;
  totals: BranchTotals;
  info: InventoryInsights;
  filters: Filters;
  catalog: ReturnType<typeof inventoryCatalog>;
  demo: boolean;
};

const number = (n: number) => n.toLocaleString('es-MX');
const date = new Intl.DateTimeFormat('es-MX', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
const two = (n: number) => String(n).padStart(2, '0');

export function inventoryDocument(input: ReportInput) {
  const { info, filters, now, days, totals, catalog } = input;
  if (!info.advanced || !['Pro', 'Plus'].includes(info.plan)) throw Error('Plan no válido');
  // Filter both charts to the same slice as the ranking. Interactive charts
  // deliberately preserve options on their own axis, which is not useful in print.
  const rows = info.rows.filter(
    (row) =>
      (filters.weekday === null || row.weekday === filters.weekday) &&
      (filters.hour === null || row.hour === filters.hour),
  );
  const report = inventoryReport(catalog, { ...info, rows }, { ...filters, order: 'most' });
  const { from, to, offset } = periodBounds(now, days);
  const zone =
    'UTC' +
    (offset < 0 ? '-' : '+') +
    two(Math.floor(Math.abs(offset) / 60)) +
    ':' +
    two(Math.abs(offset) % 60);
  const period = date.format(from + offset * 60000) + ' al ' + date.format(to - 1 + offset * 60000);
  const labels = [
    filters.category || 'Todas las categorías',
    (
      {
        low: 'Stock bajo',
        zero: 'Agotados',
        uncoded: 'Sin código',
        bulk: 'A granel',
        kg: 'Kilogramos',
        L: 'Litros',
        piece: 'Piezas',
      } as Record<string, string>
    )[filters.stock],
    filters.weekday !== null ? weekdays[filters.weekday] : '',
    filters.hour !== null ? hourLabel(filters.hour) + ' a ' + hourLabel(filters.hour + 1) : '',
    filters.query.trim() ? 'Búsqueda “' + filters.query.trim() + '”' : '',
  ].filter(Boolean);
  const low = report.items.filter((item) => item.available <= item.product.min);
  return {
    ...report,
    name: input.name,
    demo: input.demo,
    totals,
    zone,
    period,
    filter: labels.join(' · '),
    time: two(now.getHours()) + ':' + two(now.getMinutes()),
    low,
    inactive: report.items.filter((item) => item.sold === 0).length,
    available: report.mixed
      ? report.items.filter((i) => i.available > 0).length
      : fromBase(
          report,
          report.items.reduce((sum, item) => sum + item.available, 0),
        ),
  };
}

export async function inventoryPdf(input: ReportInput) {
  const r = inventoryDocument(input);
  const metric = r.mixed ? 'Productos con ventas' : r.unit || 'Unidades';
  const doc = await PDFDocument.create();
  doc.setTitle('Ventas e inventario · ' + r.name);
  doc.setAuthor('Cobrario');
  doc.setLanguage('es-MX');
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const supported = new Set(regular.getCharacterSet());
  const ink = rgb(0.075, 0.13, 0.23),
    muted = rgb(0.28, 0.35, 0.46),
    blue = rgb(0.14, 0.32, 0.89),
    pale = rgb(0.93, 0.95, 1),
    light = rgb(0.75, 0.82, 1),
    line = rgb(0.84, 0.88, 0.93),
    warning = rgb(0.65, 0.3, 0.02);
  const perPage = 20;
  const pages = 1 + Math.ceil(r.items.length / perPage);
  for (let index = 0; index < pages; index++) {
    const page = doc.addPage([612, 792]);
    const draw = (
      value: string,
      x: number,
      top: number,
      size = 10,
      strong = false,
      color = ink,
      width = 532,
      align: 'left' | 'right' | 'center' = 'left',
    ) => {
      const font = strong ? bold : regular;
      let label = Array.from(value.normalize('NFC'), (c) => (supported.has(c.codePointAt(0)!) ? c : ' '))
        .join('')
        .replace(/\s+/g, ' ')
        .trim();
      const span = (s: string) => font.widthOfTextAtSize(s, size);
      if (span(label) > width) {
        label = label.slice(0, Math.ceil((width / size) * 5));
        while (label && span(label + '…') > width) label = label.slice(0, -1);
        label += '…';
      }
      const shift = align === 'right' ? span(label) : align === 'center' ? span(label) / 2 : 0;
      page.drawText(label, { x: x - shift, y: 792 - top, size, font, color });
    };
    const rect = (x: number, top: number, width: number, height: number, color = blue) => {
      if (width > 0 && height > 0)
        page.drawRectangle({ x, y: 792 - top - height, width, height, color });
    };
    const rule = (y: number) => rect(40, y, 532, 0.65, line);
    page.drawSvgPath(
      'M4 13 20 4l16 9-16 9zM4 19l4-2.25L20 23.5l12-6.75L36 19v3l-16 9-16-9zM4 25l16 9 16-9v5l-16 9-16-9z',
      { x: 37, y: 768, scale: 0.78, color: blue },
    );
    draw('Cobrario', 74, 46, 20, true);
    draw(r.name, 572, 42, 13, true, ink, 350, 'right');
    draw(r.period, 572, 58, 9, false, muted, 350, 'right');
    rule(72);
    rule(736);
    draw(
      (r.demo ? 'Datos de demostración' : 'Reporte de sucursal') + ' · ' + r.time + ' (' + r.zone + ')',
      40,
      757,
      9,
      false,
      muted,
    );
    draw('Página ' + (index + 1) + ' de ' + pages, 572, 757, 9, true, muted, 120, 'right');

    if (index === 0) {
      draw('Ventas e inventario', 40, 107, 25, true);
      draw('Sucursal completa · ' + input.days + ' días · MXN', 572, 105, 10, true, muted, 235, 'right');
      rect(40, 124, 532, 62, pale);
      const metrics = [
        ['Ventas netas', money(r.totals.total)],
        ['Tickets netos', number(r.totals.count)],
        ['Ticket promedio', money(r.totals.average)],
        ['Devoluciones', money(r.totals.credited)],
      ];
      metrics.forEach(([name, value], i) => {
        const x = 52 + 132 * i;
        draw(name, x, 145, 9, false, muted);
        const size = Math.min(15, (15 * 113) / bold.widthOfTextAtSize(value, 15));
        draw(value, x, 169, size, true, i === 0 ? blue : ink, 113);
      });
      draw(
        'Los importes incluyen toda la sucursal. Los filtros siguientes solo afectan al análisis de productos.',
        40,
        202,
        9,
        false,
        muted,
      );
      draw('Demanda de productos', 40, 237, 17, true);
      draw(
        number(r.units) +
          (r.mixed
            ? ' con ventas netas'
            : r.unit
              ? ' ' + r.unit
              : r.units === 1
                ? ' unidad neta'
                : ' unidades netas'),
        572,
        236,
        12,
        true,
        blue,
        265,
        'right',
      );
      draw(r.filter, 40, 254, 10, false, muted);
      draw(metric + ' por día de la semana', 40, 284, 11, true);
      r.days.forEach((units, i) => {
        const x = 78 + 76 * i,
          height = r.maxDay ? (60 * units) / r.maxDay : 0;
        const peak = !!units && units === r.maxDay;
        rect(x - 22, 371 - height, 44, height, peak ? blue : light);
        draw(number(units), x, 364 - height, 10, true, peak ? blue : ink, 70, 'center');
        draw(weekdays[i], x, 388, 9, peak, peak ? blue : muted, 70, 'center');
      });
      rule(371);
      draw(metric + ' por hora', 40, 421, 11, true);
      draw('Hora local · ' + r.zone, 572, 421, 9, false, muted, 220, 'right');
      r.hours.forEach((units, i) => {
        const x = 40 + Math.floor(i / 6) * 137,
          y = 445 + (i % 6) * 18;
        const peak = !!units && units === r.maxHour;
        draw(hourLabel(i), x, y, 9, peak, peak ? blue : muted);
        rect(x + 33, y - 6.5, 48, 6, pale);
        if (units) rect(x + 33, y - 6.5, (48 * units) / r.maxHour, 6, blue);
        draw(number(units), x + 120, y, 9, true, peak ? blue : ink, 38, 'right');
      });
      rule(554);
      draw('Existencias actuales', 40, 582, 15, true);
      draw(
        number(r.items.length) +
          (r.items.length === 1 ? ' producto activo · ' : ' productos activos · ') +
          number(r.available) +
          (r.mixed
            ? ' con existencias'
            : r.unit
              ? ' ' + r.unit + ' disponibles'
              : r.available === 1
                ? ' unidad disponible'
                : ' unidades disponibles'),
        40,
        602,
        11,
        false,
        muted,
      );
      draw(
        number(r.low.length) +
          ' en el mínimo o por debajo · ' +
          number(r.inactive) +
          ' sin ventas en la selección',
        40,
        620,
        11,
        false,
        muted,
      );
      const refill = r.low.find((item) => item.sold > 0);
      if (refill) {
        draw('Revisar reposición', 40, 651, 11, true, warning);
        draw(refill.product.name, 40, 671, 12, true, ink, 285);
        draw(
          displayQty(refill.product, refill.sold) +
            (refill.sold === 1 ? ' vendida · ' : ' vendidas · ') +
            displayQty(refill.product, refill.available) +
            (refill.available === 1 ? ' disponible' : ' disponibles'),
          572,
          671,
          10,
          true,
          blue,
          235,
          'right',
        );
      } else {
        draw(
          'Ningún producto con ventas en la selección está en el mínimo o por debajo.',
          40,
          662,
          10,
          true,
          ink,
        );
      }
      draw(
        'Se descuentan las devoluciones de la venta original. El stock disponible excluye las unidades vencidas.',
        40,
        700,
        9,
        false,
        muted,
      );
      draw(
        'Un producto sin ventas pudo estar agotado. Revisa su historial antes de dejar de surtirlo.',
        40,
        716,
        9,
        false,
        muted,
      );
    } else {
      draw('Productos por unidades vendidas', 40, 105, 19, true);
      draw(r.filter, 40, 124, 10, false, muted);
      rect(40, 140, 532, 25, pale);
      draw('N.º', 48, 156, 9, true, muted);
      draw('Producto y código', 78, 156, 9, true, muted);
      draw('Categoría', 275, 156, 9, true, muted);
      draw('Vendidas', 435, 156, 9, true, blue, 65, 'right');
      draw('Disponibles', 512, 156, 9, true, muted, 70, 'right');
      draw('Mínimo', 565, 156, 9, true, muted, 48, 'right');
      const start = (index - 1) * perPage;
      r.items.slice(start, start + perPage).forEach(({ product: p, sold, available }, i) => {
        const y = 165 + 27 * i;
        draw(String(start + i + 1), 48, y + 16, 9, false, muted, 26);
        draw(p.name, 78, y + 11, 9.4, true, ink, 188);
        draw(p.code || 'Sin código', 78, y + 22, 8, false, muted, 188);
        draw(p.category, 275, y + 16, 9, false, muted, 91);
        draw(displayQty(p, sold), 435, y + 16, 10, true, blue, 61, 'right');
        draw(
          displayQty(p, available),
          512,
          y + 16,
          10,
          true,
          available <= p.min ? warning : ink,
          70,
          'right',
        );
        draw(displayQty(p, p.min), 565, y + 16, 9, false, muted, 47, 'right');
        rule(y + 27);
      });
      draw(
        'Las existencias resaltadas en naranja están en el mínimo o por debajo.',
        40,
        722,
        9,
        false,
        muted,
      );
    }
  }
  return doc.save();
}
