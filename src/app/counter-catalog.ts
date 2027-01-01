import { normalized, type Product } from './model';
import { toBase, type Measure } from './units';
import { uncategorized } from './inventory-categories';
import { productNameLimit } from './product-label';

export type CatalogRow = {
  name: string;
  code: string;
  category: string;
  unit?: Measure;
  price: number;
  cost?: number;
  stock: number;
  min: number;
};
export type CatalogError = { row: number; message: string };
export type CatalogBatch = { id: number; at: number; count: number; actor: string; undone: boolean };
export type CatalogRequest = { id: number; at: number; code: string; actor: string };
export type CounterList = { requests: CatalogRequest[]; batches: CatalogBatch[] };
export const maxCatalogRows = 500;
const fields = ['codigo', 'nombre', 'categoria', 'precio', 'costo', 'stock', 'minimo', 'unidad'];
export function template(finance: boolean) {
  return '\uFEFF' + fields.filter((k) => finance || k !== 'costo').join(',') + '\r\n';
}

// Keep codes as text. Read quoted fields, escaped quotes and Spanish Excel separators.
export function records(text: string, max = maxCatalogRows) {
  const delimiter = text.split(/\r?\n/, 1)[0].includes(';') ? ';' : ',';
  const out: string[][] = [];
  let row: string[] = [],
    field = '',
    quoted = false,
    closed = false;
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i] ?? '\n';
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (ch === delimiter || ch === '\n' || ch === '\r') {
      row.push(field.trim());
      field = '';
      closed = false;
      if (ch !== delimiter) {
        if (row.some(Boolean) || row.length > 1) out.push(row);
        if (out.length > max + 1)
          throw Error('Divide el archivo en lotes de hasta '+max+' filas.');
        row = [];
        if (ch === '\r' && text[i + 1] === '\n') i++;
      }
    } else if (ch === '"' && !closed && !field) quoted = true;
    else if (ch === '"' || closed)
      throw Error('Revisa las comillas de la fila ' + (out.length + 1) + '.');
    else field += ch;
  }
  if (quoted) throw Error('Faltan comillas de cierre en la fila ' + (out.length + 1) + '.');
  return out;
}

function decimal(s: string, digits: number) {
  if (!/^\d+(?:[.,]\d+)?$/.test(s) || (s.split(/[.,]/)[1]?.length ?? 0) > digits) return NaN;
  return Number(s.replace(',', '.'));
}
const barcodeKey = (code: string) => (/^0[0-9]{12}$/.test(code) ? code.slice(1) : code);
export function parseCatalog(text: string, products: Pick<Product, 'code'>[], finance: boolean) {
  if (text.length > 1024 * 1024 || text.includes('\uFFFD'))
    throw Error('Usa un CSV en UTF-8 de hasta 1 MB.');
  const [raw, ...data] = records(text.replace(/^\uFEFF/, ''));
  const header = raw?.map((k) => normalized(k));
  if (
    !header ||
    new Set(header).size !== header.length ||
    header.some((k) => !fields.includes(k)) ||
    !['codigo', 'nombre', 'precio', 'stock'].every((k) => header.includes(k))
  )
    throw Error('Usa las columnas de la plantilla. Código, nombre, precio y stock son obligatorios.');
  if (!data.length) throw Error('El archivo no contiene productos.');
  const existing = new Set(products.map((p) => barcodeKey(p.code)));
  const seen = new Map<string, number>();
  const errors: CatalogError[] = [];
  const rows: CatalogRow[] = [];
  data.forEach((record, i) => {
    const get = (k: string) => record[header.indexOf(k)] ?? '';
    const error = (message: string) => errors.push({ row: i + 1, message });
    if (record.length !== header.length) error('No coincide la cantidad de columnas.');
    const code = get('codigo'),
      name = get('nombre'),
      category = get('categoria') || uncategorized;
    for (const [label, value, limit] of [
      ['Código', code, 100],
      ['Nombre', name, productNameLimit],
      ['Categoría', category, 100],
    ] as const) {
      if (!value || value.length > limit || /\p{Cc}/u.test(value))
        error(label + ' debe tener entre 1 y ' + limit + ' caracteres sin saltos de línea.');
    }
    if (code) {
      const key = barcodeKey(code);
      if (existing.has(key))
        error('El código ya existe en esta sucursal, incluso entre los archivados.');
      else if (seen.has(key)) error('Código repetido con el producto ' + seen.get(key) + '.');
      else seen.set(key, i + 1);
    }
    const unitName = normalized(get('unidad'));
    const unit = unitName === 'kg' ? 'kg' : unitName === 'l' ? 'L' : undefined;
    if (!unit && !['', 'pieza', 'pza', 'pz'].includes(unitName)) error('Unidad válida: pieza, kg o L.');
    const money = (k: string, min: number) => {
      const cents = Math.round(decimal(get(k) || (min ? '' : '0'), 2) * 100);
      if (!Number.isSafeInteger(cents) || cents < min || cents > 99_999_999_999)
        error('Revisa el ' + k + ' en pesos, con hasta dos decimales.');
      return cents;
    };
    const price = money('precio', 1);
    const cost = finance ? money('costo', 0) : undefined;
    if (!finance && get('costo')) error('Se requiere permiso de finanzas para importar costos.');
    const qty = (k: string) => {
      try {
        return toBase({ unit }, decimal(get(k) || (k === 'minimo' ? '0' : ''), unit ? 3 : 0));
      } catch {
        error('Revisa ' + k + ' en ' + (unit || 'piezas enteras') + '.');
        return 0;
      }
    };
    rows.push({
      code,
      name,
      category,
      price,
      ...(finance ? { cost } : {}),
      stock: qty('stock'),
      min: qty('minimo'),
      ...(unit ? { unit } : {}),
    });
  });
  return { rows, errors };
}
