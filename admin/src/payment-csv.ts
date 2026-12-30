export type Payment = {
  reference: string;
  tenant: string;
  day: string;
  plan: 'Pro' | 'Plus';
  gross: number;
  refunded: number;
};

export const paymentHeaders: string[] = [
  'referencia',
  'negocio',
  'fecha_utc',
  'plan',
  'cobrado_mxn',
  'reembolsado_mxn',
];

// Ninguna columna admite separadores, comillas internas ni saltos de línea en su valor.
function fields(row: string, separator: string, line: number) {
  const cells = row.split(separator, paymentHeaders.length + 1);
  if (cells.length !== paymentHeaders.length)
    throw Error(
      `Línea ${line}. Usa seis columnas separadas por comas o por punto y coma en todo el archivo.`,
    );
  return cells.map((cell) => {
    if (!cell.includes('"')) return cell;
    if (!/^"[^"]*"$/.test(cell)) throw Error(`Línea ${line}. Revisa las comillas de cada campo.`);
    return cell.slice(1, -1);
  });
}

function validDay(day: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < '1970-01-01') return false;
  const date = new Date(day + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day;
}

// Convertir cada parte por separado evita redondear fracciones de centavo.
function cents(value: string, column: string, line: number) {
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(value))
    throw Error(`Línea ${line}. En ${column} usa pesos sin separador de miles, por ejemplo 149.00.`);
  const [pesos, fraction = ''] = value.split('.');
  return Number(pesos) * 100 + Number(fraction.padEnd(2, '0'));
}

export function parsePayments(text: string, today: string): Payment[] {
  if (!validDay(today)) throw Error('No se pudo verificar la fecha de corte en UTC.');
  // Encabezado, hasta 250 pagos, un salto final opcional y una línea para detectar exceso.
  const [header, ...rows] = text.replace(/^\uFEFF/, '').split(/\r?\n/, 253);
  const separator = header.includes(';') ? ';' : ',';
  const names = fields(header, separator, 1);
  if (names.some((name, i) => name !== paymentHeaders[i]))
    throw Error(`Línea 1. Usa este encabezado en el orden indicado. ${paymentHeaders.join(separator)}`);
  if (rows.at(-1) === '') rows.pop();
  if (!rows.length || rows.length > 250) throw Error('Incluye de 1 a 250 pagos por archivo.');
  const references = new Set<string>();
  return rows.map((row, i) => {
    const line = i + 2;
    const [reference, tenant, day, plan, paid, returned] = fields(row, separator, line);
    if (!/^[A-Za-z0-9._:/-]{1,128}$/.test(reference))
      throw Error(`Línea ${line}. Usa de 1 a 128 caracteres en la referencia (A-Z, a-z, 0-9 o ._-:/).`);
    if (references.has(reference)) throw Error(`Línea ${line}. La referencia se repite en el archivo.`);
    references.add(reference);
    if (!/^[A-Za-z0-9._@-]{1,64}$/.test(tenant))
      throw Error(
        `Línea ${line}. Usa de 1 a 64 caracteres en el identificador del negocio (A-Z, a-z, 0-9 o ._-@).`,
      );
    if (!validDay(day) || day > today)
      throw Error(`Línea ${line}. Usa una fecha UTC válida entre 1970-01-01 y ${today} (AAAA-MM-DD).`);
    if (plan !== 'Pro' && plan !== 'Plus') throw Error(`Línea ${line}. El plan debe ser Pro o Plus.`);
    const gross = cents(paid, 'cobrado_mxn', line);
    const refunded = cents(returned, 'reembolsado_mxn', line);
    if (gross < 1 || gross > 100000000)
      throw Error(`Línea ${line}. El cobro debe estar entre 0.01 y 1000000.00 MXN.`);
    if (refunded > gross) throw Error(`Línea ${line}. El reembolso supera el importe cobrado.`);
    return { reference, tenant, day, plan, gross, refunded };
  });
}
