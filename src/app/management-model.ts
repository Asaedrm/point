import { effectivePermissions } from './permissions';
import { type Sale, credited, day, initial, normalized, overview, sampleSales } from './model';
import { localDate, ledger } from './operations-model';
import { type Employee, type Invoice, type Role, available, logEvent, operator } from './phase3';

export type Register = ReturnType<typeof initial>;
export const roles: Role[] = ['Propietario', 'Encargado', 'Cajero'];
export const expirationLimit = () => localDate(new Date(day(7)));

export function saveEmployee(state: Register, input: Employee) {
  if (operator(state).role !== 'Propietario') throw Error('Solo el propietario administra el equipo.');
  const name = input.name.trim().replace(/\s+/g, ' ');
  if (!name || name.length > 60 || !roles.includes(input.role))
    throw Error('Revisa el nombre y el rol.');
  if (state.team.some((e) => e.id !== input.id && normalized(e.name) === normalized(name)))
    throw Error('Ya existe una persona con ese nombre. Agrega el apellido para distinguirla.');
  const previous = state.team.find((e) => e.id === input.id);
  if (input.id && !previous) throw Error('La cuenta ya no existe.');
  if (input.id === state.operator && (!input.active || input.role !== 'Propietario'))
    throw Error('Cambia de cuenta antes de modificar tu propio acceso.');
  const entry: Employee = {
    id: input.id || Math.max(0, ...state.team.map((e) => e.id)) + 1,
    name,
    role: input.role,
    permissions: effectivePermissions(input),
    active: input.active,
  };
  const action = !previous
    ? 'Alta de empleado'
    : previous.active === input.active
      ? 'Edición de empleado'
      : input.active
        ? 'Acceso reactivado'
        : 'Acceso desactivado';
  if (previous) Object.assign(previous, entry);
  else state.team.push(entry);
  logEvent(state, action, name + ' · ' + entry.role);
}

export const fiscalExample = () => ({
  name: 'Público general',
  rfc: 'XAXX010101000',
  zip: '06000',
  use: 'S01',
  regime: '616',
});
export type Fiscal = ReturnType<typeof fiscalExample>;
export function checkFiscal(f: Fiscal) {
  const rfc = f.rfc.trim().toUpperCase(),
    name = f.name.trim();
  if (
    !name ||
    name.length > 90 ||
    !/^[A-Z&Ñ]{3,4}\d{6}[0-9A-Z]{3}$/.test(rfc) ||
    !/^\d{5}$/.test(f.zip) ||
    !['S01', 'G03', 'G01'].includes(f.use) ||
    !['616', '601', '612', '626'].includes(f.regime)
  )
    throw Error('Revisa el nombre, RFC y código postal de prueba.');
  return { ...f, rfc, name };
}

// Only these four values go into the local ledger. The form is ephemeral.
export function issueInvoice(state: Register, s: Sale, history: Sale[]): Invoice {
  const b = state.branches[state.active];
  if (!history.includes(s)) throw Error('Selecciona una venta de la sucursal actual.');
  if (b.invoices?.some((i) => i.ticket === s.id)) throw Error('Este ticket ya tiene una factura demo.');
  const total = s.total - credited(s);
  if (total <= 0 || !Number.isSafeInteger(total)) throw Error('No queda un saldo facturable.');
  const invoice = {
    id: (b.invoices ?? []).reduce((n, x) => Math.max(n, x.id), 0) + 1,
    ticket: s.id,
    total,
    at: Date.now(),
  };
  (b.invoices ??= []).unshift(invoice);
  logEvent(state, 'Factura demo', 'Folio DEMO-' + invoice.id + ' · Ticket #' + s.id);
  return invoice;
}

export function ownerOverview(state: Register, history: Sale[]) {
  const branches = state.branches
    .map((b, i) => {
      const sales = state.active === i ? history : [...b.sales, ...sampleSales(b, state.anchor)];
      const { stats, count, total } = overview(sales, b.products, 7);
      const products = b.products.filter((p) => !p.archived);
      const lots = (b.lots ?? []).filter((l) => l.qty > 0);
      const today = localDate(),
        limit = expirationLimit();
      return {
        name: b.name,
        open: b.boxes.filter((box) => box.open).length,
        count,
        total,
        week: stats[1].value,
        month: stats[2].value,
        low: products.filter((p) => available(b, p) <= p.min).length,
        expired: lots.filter((l) => l.expiry < today).length,
        expiring: lots.filter((l) => l.expiry >= today && l.expiry <= limit).length,
        pending: ledger(b, state.anchor).orders.filter((o) => o.status === 'Pendiente').length,
        due: b.layaways?.filter((r) => r.status === 'Activo' && r.due <= today).length ?? 0,
      };
    })
    .sort((a, b) => b.total - a.total);
  const sum = (k: 'total' | 'week' | 'month' | 'count' | 'open') =>
    branches.reduce((acc, b) => acc + b[k], 0);
  return {
    branches,
    total: sum('total'),
    week: sum('week'),
    month: sum('month'),
    count: sum('count'),
    open: sum('open'),
  };
}
