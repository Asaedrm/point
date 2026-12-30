import { normalized } from './model';
import { records, type CatalogError } from './counter-catalog';
import { exceedsPosBytes } from './ticket-limits';

export type ExternalMethod = 'Transferencia' | 'Tarjeta';
export type ExternalRow = { method: ExternalMethod; reference: string; amount: number };
export type ExternalRecord = ExternalRow & {
  id: number;
  ticket: number;
  ref: string;
  box: string;
  at: number;
  matchedAt: number | null;
  refunded: number;
};
export type ExternalDraft = { method: ExternalMethod; reference: string; verified: true };
export type StatementPreview = {
  valid: boolean;
  errors: CatalogError[];
  count: number;
  total: number;
  tickets: number[];
};
export const statementHeaders = ['medio', 'referencia', 'importe'];
export const statementTemplate = '\uFEFF' + statementHeaders.join(',') + '\r\n';
export const validReference = (v: string) => /^[A-Za-z0-9._/-]{3,80}$/.test(v);
export const methodLabel = (method: ExternalMethod) =>
  method === 'Tarjeta' ? 'Terminal externa' : 'Transferencia';

export function parseStatement(text: string) {
  if (text.length > 1024 * 1024 || text.includes('\uFFFD'))
    throw Error('Elige un CSV UTF-8 de hasta 1 MB.');
  const [raw, ...input] = records(text.replace(/^\uFEFF/, ''), 500);
  const header = raw?.map(normalized);
  if (!header || header.length !== 3 || !statementHeaders.every((k) => header.includes(k)))
    throw Error(
      'Usa las tres columnas de la plantilla. Elimina los datos del titular y otras columnas del banco.',
    );
  if (!input.length) throw Error('Este archivo no incluye movimientos.');
  const errors: CatalogError[] = [];
  const seen = new Set<string>();
  const rows: ExternalRow[] = [];
  for (const [index, line] of input.entries()) {
    const [kind, reference, value] = statementHeaders.map((k) => line[header.indexOf(k)] ?? '');
    const name = normalized(kind);
    const method =
      name === 'transferencia'
        ? 'Transferencia'
        : ['tarjeta', 'terminal externa'].includes(name)
          ? 'Tarjeta'
          : null;
    const amount = Math.round(Number(value.replace(',', '.')) * 100);
    const key = reference.toUpperCase();
    let message = '';
    if (line.length !== 3) message = 'La fila debe tener tres columnas.';
    else if (!method) message = 'Usa Transferencia o Tarjeta.';
    else if (!validReference(reference))
      message =
        'Revisa la referencia. Usa letras sin acentos, números, punto, barra, guion o guion bajo.';
    else if (seen.has(key)) message = 'Referencia repetida en el archivo.';
    else if (
      !/^\d+(?:[.,]\d{1,2})?$/.test(value) ||
      !Number.isSafeInteger(amount) ||
      amount < 1 ||
      amount > 99_999_999_999
    )
      message = 'Indica el importe en pesos sin símbolos ni separador de miles.';
    if (message || !method) errors.push({ row: index + 1, message });
    else {
      rows.push({ method, reference, amount });
      seen.add(key);
    }
  }
  if (exceedsPosBytes({ action: 'match', requestId: '0'.repeat(32), rows }))
    throw Error('Divide el archivo en lotes más pequeños.');
  return { rows, errors };
}
export function validStatement(rows: ExternalRow[], preview: StatementPreview) {
  return (
    !!rows.length &&
    preview?.valid === true &&
    preview?.errors?.length === 0 &&
    preview.count === rows.length &&
    preview.total === rows.reduce((sum, line) => sum + line.amount, 0) &&
    Array.isArray(preview.tickets) &&
    preview.tickets.length === rows.length &&
    preview.tickets.every((n) => Number.isSafeInteger(n) && n > 0) &&
    new Set(preview.tickets).size === rows.length
  );
}
