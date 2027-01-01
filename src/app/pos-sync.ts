import {localReserve,reserveDevice,prepareReservation,matchesReservation,type LocalReserve} from './reserved-credit';
import type { Line, Product } from './model';
import { matchesCounter, type CounterAction } from './counter-model';
import { posProfileHeaders, production } from '../build-profile';
import { watchChanges } from '../live';
import { posApi as api, release } from '../connection';
import { isTauri } from '@tauri-apps/api/core';
import { durableIntent, matchesCredit, type CreditIntent } from './credit-model';
import { installationId, type Branch, type Sale } from './model';
import { basket, savedCarts, type RegisterState as State } from './register-recovery';
import { isPendingTerminal, terminalReply } from './payment-draft';
import { methods } from './payments';
import { canReconcileLargeSale, canReviewOpening, otherOpening, preparePos, usesShift, type PosCommand } from './pos-commands';
import { exceedsPosBytes } from './ticket-limits';
import { effectivePermissions, permits, permissionForCommand, visibleSale, type Permission } from './permissions';
import type { Role, Employee } from './phase3';
import { rustPointOrigins } from '../wallet-origins';

type Scope = { permissions?: Permission[]; tenant: string; branch: string; role: string; user: string };
type Identity = { expires: number; scope: Scope; binding: string };
type RemoteBranch = Branch & { remoteId: string };
type Snapshot = {
  cursor: number;
  branch: RemoteBranch;
  requests: (Omit<State['requests'][number], 'actorId'> & { actorId: string })[];
  audit: State['audit'];
  truncated: string[];
};
type Operation = PosCommand & { key: string };
type Replica = {
  reserves?: LocalReserve[];
  counterPending?: CounterAction;
  creditPending?: CreditIntent;
  access?: string;
  refreshingAccess?: boolean;
  state: State;
  queue: Operation[];
  ids: Record<string, number>;
  cursors: Record<string, number>;
  partial: Record<string, string[]>;
  dirty: boolean;
  conflict?: string;
  conflictStatus?: number;
  sameOpening?: boolean;
  sandbox?: boolean;
};
export type Staff = Employee & { remoteId?: string; login?: string; branch?: string; version?: number };
export const roleNames: Record<string, Role> = {
  owner: 'Propietario',
  manager: 'Encargado',
  cashier: 'Cajero',
};
const subject = (scope: Scope) => ({role: roleNames[scope.role], permissions: scope.permissions});
const accessKey = (scope: Scope) => 'v1/' + effectivePermissions(subject(scope)).join(',');

// An older server or an out-of-date cache may still include sales from the entire branch.
function restrictHistory(branch: Branch, scope: Scope) {
  const employee = subject(scope);
  if (permits(employee, 'branchSales')) return;
  if (branch.paused) branch.paused = branch.paused.filter((t) => t.sellerId === scope.user);
  branch.sales = branch.sales.filter((sale) => visibleSale(employee, scope.user, sale));
  const ids = new Set(branch.sales.map((sale) => sale.id));
  for (const map of [branch.returns, branch.refunds, branch.references]) {
    if (map) for (const id of Object.keys(map)) if (!ids.has(+id)) delete map[+id];
  }
  if (branch.invoices) branch.invoices = branch.invoices.filter((invoice) => ids.has(invoice.ticket));
  if (branch.claims) branch.claims = branch.claims.filter((claim) => ids.has(claim.ticket));
}
const sessionKey = production ? 'point.pos.production.session.1' : 'point.pos.session.1';
const native =
  isTauri() &&
  !location.origin.startsWith('http://localhost:') &&
  !location.origin.startsWith('http://127.0.0.1:');
const hostedLocally = rustPointOrigins.includes(location.origin);
const unkeyed = new Set(['orders', 'orders/reprice', 'order-status']);
export const rustRegister =
  release || ((native || hostedLocally) && new URLSearchParams(location.search).get('demo') !== '1');
export const remoteId = (b: Branch) => (b as RemoteBranch).remoteId;
const idKey = (branch: string, kind: string, id: number) => branch + '/' + kind + '/' + id;
const errorFor = (status: number) =>
  (
    ({
      400: 'Revisa los datos.',
      401: 'Sesión no válida. Vuelve a iniciar sesión.',
      403: 'Tu cuenta no tiene permiso.',
      404: 'No se encontró el registro.',
      409: 'Los datos cambiaron. Revisa existencias, precios y versiones.',
      412: 'Esta versión de Caja pertenece a otro entorno. Conserva los pendientes y actualiza la aplicación.',
      413: 'La operación supera el límite de tamaño.',
      422: 'Faltan datos o tienen un formato incorrecto.',
      429: 'Demasiados intentos. Espera un minuto.',
    }) as Record<number, string>
  )[status] ?? 'Servidor no disponible.';

export class HttpFailure extends Error {
  constructor(readonly status: number) {
    super(errorFor(status));
  }
}

class Unconfirmed extends Error {}

// A 2xx with a truncated or unrelated receipt is not an acknowledgement.
// Keep the original requestId in the outbox until the receipt matches.
function checkReceipt(path: string, body: PosCommand['body'], reply: any) {
  if (path === 'tills' && body['shiftId'] &&
      (reply?.shiftId !== body['shiftId'] || reply?.name !== body['box'] ||
       reply?.open !== (body['action'] === 'open')))
    throw new Unconfirmed('La respuesta no confirma este turno. Revisa la caja antes de continuar.');
  if (path === 'sales') {
    const total = methods.reduce((sum, m) => sum + (body['payments'][m] ?? 0), 0);
    if (
      reply?.ref !== body['ref'] ||
      reply?.box !== body['box'] ||
      reply?.total !== total ||
      reply?.paymentRef !== body['paymentRef'] ||
      reply?.received !== body['received'] ||
      !methods.every((m) => reply?.payments?.[m] === body['payments'][m]) ||
      !Array.isArray(reply?.lines) ||
      JSON.stringify(basket(reply.lines)) !== JSON.stringify(basket(body['lines']))
    )
      throw new Unconfirmed(
        'El ticket recibido no coincide. Conservamos la venta. Sincroniza sin volver a cobrar.',
      );
  }
  if (path === 'refunds') {
    const lines = reply?.refund?.lines;
    if (
      reply?.sale?.ref !== body['ref'] ||
      reply?.refund?.box !== body['box'] ||
      reply?.replacement?.ref !== body['replacementRef'] ||
      !Array.isArray(lines) ||
      lines.length !== body['lines'].length ||
      !lines.every((line, i) => {
        const sent = body['lines'][i];
        return line?.id === sent.id && line?.qty === sent.qty && line?.unit === sent.unit;
      })
    )
      throw new Unconfirmed('Falta confirmar la devolución. Sincroniza sin repetir el movimiento.');
  }
}

// Resolve only documented foreign keys. Numeric IDs overlap between entity kinds,
// tenants and branches. Never replace an arbitrary number inside a queued body.
export function resolveCommand(op: PosCommand, ids: Record<string, number>) {
  const { branch, path } = op;
  const body = structuredClone(op.body);
  const lookup = (kind: string, id: number) => ids[idKey(branch, kind, id)] ?? id;
  if (typeof body['id'] === 'number') {
    const kind = ['stock', 'counts', 'transfers'].includes(path) ? 'products' : path;
    body['id'] = lookup(kind, body['id']);
  }
  for (const [field, kind] of Object.entries({
    productId: 'products',
    gift: 'products',
    supplierId: 'suppliers',
    lotId: 'lots',
    ticket: 'sales',
  })) {
    if (typeof body[field] === 'number') body[field] = lookup(kind, body[field]);
  }
  for (const key of ['lines', 'replacement']) {
    for (const line of body[key] ?? []) line.id = lookup('products', line.id);
  }
  for (const key of ['hidden', 'visible']) {
    if (body[key]) body[key] = body[key].map((id: number) => lookup('products', id));
  }
  return body;
}

export function rememberId(op: PosCommand, reply: any, ids: Record<string, number>) {
  if (!op.creates) return;
  const { local, kind } = op.creates;
  const transfer = op.path === 'transfers';
  const branch = transfer ? op.body['destination'] : op.branch;
  const result = transfer
    ? reply.productId
    : op.path === 'refunds'
      ? reply.replacement?.id
      : op.path === 'layaways' && kind === 'sales'
        ? reply.ticket
        : reply.id;
  if (!Number.isSafeInteger(result) || result < 1) throw Error('Falta el identificador del servidor.');
  ids[idKey(branch, kind, local)] = result;
}

export class RegisterSync {
  private identity?: Identity;
  private token = ''; // Native WebViews only. Browser sessions use an HttpOnly cookie.
  private replica?: Replica;
  private key = '';
  private saved: string | null = null;
  private unlock?: () => void;
  private running?: Promise<void>;
  private stopLive?: () => void;
  private epoch = 0;
  private installedSnapshots = 0;
  get snapshotRevision() {
    return this.installedSnapshots;
  }
  private revision = 0;
  private retryAt = 0;
  private backoff = 1000;
  cardBranches: string[] = [];
  card: 'demo' | 'sandbox' | 'disabled' = 'disabled';
  online = navigator.onLine;
  busy = false;
  loginError = '';
  issue = '';
  cacheIssue = '';
  get registerKey() {
    return this.key;
  }
  get pendingReview() {
    return !!this.replica?.dirty;
  }
  get pendingGift() {
    return this.replica?.state.branches.some((b) => b.pendingGift);
  }
  hasMore(branch: Branch, kind: string) {
    return this.replica?.partial[remoteId(branch)]?.includes(kind) ?? false;
  }
  confirmedSale(branch: Branch, sale: Sale): Sale {
    const id = this.replica?.ids[idKey(remoteId(branch), 'sales', sale.id)];
    return id ? { ...sale, id } : sale;
  }
  productId(branch: Branch, id: number) {
    return this.replica?.ids[idKey(remoteId(branch), 'products', id)] ?? id;
  }
  constructor(
    private notify: () => void,
    private receive: (s: State) => void,
    private safeToRefresh: () => boolean,
    private resumed: (id: number, token: string) => void,
  ) {}
  get connected() {
    return !!this.identity && !!this.replica;
  }
  get scope() {
    return this.identity?.scope;
  }
  permits(permission: Permission) {
    return !!this.scope && permits(subject(this.scope), permission);
  }
  get conflict() {
    return this.replica?.conflict;
  }
  get queue(): readonly Operation[] {
    return this.replica?.queue ?? [];
  }
  exportPending() {
    const data = JSON.stringify(
      { tenant: this.scope?.tenant, commands: this.queue },
      (key, value) => (['token', 'walletToken', 'device'].includes(key) ? undefined : value),
      2,
    );
    const a = document.createElement('a');
    a.download = 'point-pendientes.json';
    a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  get partial() {
    return Object.values(this.replica?.partial ?? {}).some((items) => items.length);
  }
  get isCurrent() {
    try {
      return (
        !!this.identity &&
        this.identity.expires > Date.now() &&
        !!this.replica &&
        !this.conflict &&
        !this.replica.refreshingAccess &&
        this.saved === localStorage.getItem(this.key)
      );
    } catch {
      return false;
    }
  }
  get label() {
    const count = this.queue.length;
    if (this.conflict) return 'Revisar cambios';
    if (this.issue) return 'Revisar conexión';
    return (
      (this.online ? (count ? 'Sincronizando' : 'Al día') : 'Sin conexión') +
      (count ? ' · ' + count + ' pendiente' + (count === 1 ? '' : 's') : '')
    );
  }

  async call(path: string, body?: object, branch?: string) {
    const identity = this.identity;
    if (!identity) throw new HttpFailure(401);
    const headers: Record<string, string> = { 'Content-Type': 'application/json', ...posProfileHeaders };
    if (native) {
      if (this.token) headers['X-Point-Session'] = this.token;
    } else headers['X-Point-Binding'] = identity.binding;
    if (branch) headers['X-Point-Branch'] = branch;
    const response = await fetch(api + path, {
      method: body ? 'POST' : 'GET',
      headers,
      credentials: native ? 'omit' : 'include',
      redirect: 'error',
      cache: 'no-store',
      body: body ? JSON.stringify(body) : undefined,
      // Creating an order and requesting its simulation are two provider requests.
      signal: AbortSignal.timeout(path === 'terminal' ? 16000 : 6500),
    });
    // logout clears identity immediately. Finish the HTTP response before leaving the page.
    if (path === 'logout' && response.ok) {
      await response.text();
      return;
    }
    if (identity !== this.identity) throw Error('La cuenta cambió.');
    if (!response.ok) throw new HttpFailure(response.status);
    const result = await response.json();
    if (identity !== this.identity) throw Error('La cuenta cambió.');
    return result;
  }

  restored = false;
  async restore() {
    try {
      const raw = sessionStorage.getItem(sessionKey);
      if (!raw || native) return;
      const identity: Identity = JSON.parse(raw);
      if (identity.expires <= Date.now()) throw new HttpFailure(401);
      this.restored = true;
      await this.attach(identity);
    } catch (err) {
      this.clear(this.localError(err));
    }
  }
  async login(data: object, create: boolean) {
    if (this.busy) return;
    this.busy = true;
    this.loginError = '';
    this.identity = { binding: installationId(), scope: {} as Scope, expires: 0 };
    try {
      const { session, expires, scope, twoFactorRequired } = await this.call(
        create ? 'register' : 'login',
        data,
      );
      if (twoFactorRequired && !create) {
        this.clear();
        return 'otp' as const;
      }
      if (native) this.token = session;
      await this.attach({ binding: this.identity.binding, expires, scope });
    } catch (err) {
      this.clear(
        err instanceof HttpFailure && err.status === 401
          ? create || 'request' in data
            ? 'Revisa los datos y códigos de acceso. Si vencieron, solicita otros.'
            : 'otp' in data
              ? 'Comprueba la contraseña y usa un código nuevo de tu autenticador.'
              : 'Verifica el negocio, usuario y contraseña.'
          : err instanceof HttpFailure && err.status === 409
            ? 'Ese negocio o cuenta ya existe. Revisa los datos o inicia sesión.'
            : err instanceof TypeError
              ? 'No se pudo conectar con Cobrario. Comprueba la red.'
              : this.localError(err),
      );
    } finally {
      this.busy = false;
      this.notify();
    }
  }
  private async attach(identity: Identity) {
    const { tenant, user, role, branch } = identity.scope;
    // A production build must never consume work queued against the old pilot domain.
    const prefix = production
      ? 'point.pos.production.v1'
      : release
        ? 'point.pos.release.v1'
        : 'point.pos.v1';
    this.key = [prefix, tenant, user, role, branch].join('/');
    if (navigator.locks) {
      const acquired = await new Promise<boolean>((resolve, reject) => {
        void navigator.locks
          .request(this.key, { ifAvailable: true }, (lock) => {
            if (!lock) return resolve(false);
            return new Promise<void>((release) => {
              this.unlock = release;
              resolve(true);
            });
          })
          .catch(reject);
      });
      if (!acquired)
        throw Error('Esta cuenta ya está abierta en otra pestaña. Ciérrala antes de continuar.');
    }
    this.identity = identity;
    this.saved = localStorage.getItem(this.key);
    if (this.saved) {
      this.replica = JSON.parse(this.saved);
      if (!this.replica || !Array.isArray(this.replica.queue) || !this.replica.state?.branches?.length)
        throw new SyntaxError();
      if (this.replica.access !== accessKey(identity.scope)) {
        // Never paint the previous permission set. Reload first, keeping request IDs and carts.
        await this.pull(true, false, true);
      } else {
        if (this.replica.sandbox) this.card = 'sandbox';
        for (const b of this.replica.state.branches) restrictHistory(b, identity.scope);
        this.receive(structuredClone(this.replica.state));
      }
    } else await this.pull(true);
    if (!native) sessionStorage.setItem(sessionKey, JSON.stringify(identity));
    this.stopLive = watchChanges(
      native ? { kind: 'pos', session: this.token } : { kind: 'pos', binding: identity.binding },
      () => {
        void (this.running ?? Promise.resolve()).then(() => {
          if (this.identity === identity) void this.sync();
        });
      },
      () => {
        if (this.identity === identity) this.clear('Sesión vencida o revocada. Vuelve a ingresar.');
      },
    );
    this.notify();
    void this.sync(!this.conflict);
  }

  private clear(message = '') {
    this.stopLive?.();
    this.epoch++;
    this.unlock?.();
    this.unlock = undefined;
    this.identity = undefined;
    this.cardBranches = [];
    this.card = 'disabled';
    this.replica = undefined;
    this.running = undefined;
    this.saved = null;
    this.token = '';
    this.retryAt = 0;
    this.backoff = 1000;
    this.issue = '';
    this.restored = false;
    this.loginError = message;
    try {
      sessionStorage.removeItem(sessionKey);
    } catch {
      this.loginError = 'Habilita el almacenamiento de este sitio para usar Caja.';
    }
    this.notify();
  }

  private localError(err: unknown) {
    if (err instanceof SyntaxError)
      return 'No pudimos leer los datos de Caja. Consérvalos y contacta a soporte antes de continuar.';
    if (err instanceof DOMException && ['SecurityError', 'QuotaExceededError'].includes(err.name))
      return 'Caja necesita almacenamiento local. Revisa permisos y espacio libre sin borrar datos de este sitio.';
    if (err instanceof TypeError || (err instanceof DOMException && err.name === 'TimeoutError'))
      return 'No se pudo conectar con Cobrario. Comprueba la red.';
    return (err as Error).message;
  }

  async logout(reason: 'manual' | 'revoked' = 'manual') {
    if (!this.identity) return;
    const request = reason === 'manual' ? this.call('logout', {}).catch(() => {}) : undefined;
    try {
      if (
        this.replica &&
        !this.queue.length &&
        !this.pendingGift &&
        !this.creditPending &&
        !this.counterPending &&
        !this.reserves.length &&
        !this.replica.state.recovery?.terminal &&
        !savedCarts(localStorage, this.key, this.replica.state).length &&
        this.saved === localStorage.getItem(this.key)
      )
        localStorage.removeItem(this.key);
    } catch {
      // Keep the replica if we cannot prove there is no work left.
    }
    this.clear();
    await request;
  }

  // One durable write includes both the local projection and every operation it
  // represents. Never acknowledge a save on quota failure or stale-tab writes.
  private persist(replica: Replica) {
    if (localStorage.getItem(this.key) !== this.saved) throw Error('La caja cambió en otra pestaña.');
    replica.access = accessKey(this.identity!.scope);
    replica.sandbox = this.card === 'sandbox' || undefined;
    const value = JSON.stringify(replica);
    localStorage.setItem(this.key, value);
    this.saved = value;
    this.replica = replica;
    this.revision++;
  }

  get reserves(): readonly LocalReserve[] {
    return this.replica?.reserves ?? [];
  }
  get hasProvisional() {
    return this.queue.some((op) => op.body['credit']?.reservation);
  }
  // A provisional charge is never a paid local sale. Persist the next sequence,
  // locally consumed inventory, and the emptied cart as one outbox transaction.
  recordReserved(id: number, lines: Line[], recovery: State['recovery']) {
    const current = this.replica;
    if (
      !this.isCurrent ||
      !current ||
      !recovery ||
      this.creditPending ||
      this.counterPending ||
      this.pendingGift ||
      this.scope?.role !== 'owner' ||
      !this.permits('sell') ||
      !this.permits('credit') ||
      current.state.recovery?.terminal ||
      (navigator.onLine && this.online)
    )
      throw Error('Revisa la sesión y la conexión de este turno.');
    const state = structuredClone(current.state);
    const shop = state.branches[state.active];
    const till = shop.boxes[state.till];
    const reserve = this.reserves.find((r) => r.branch === remoteId(shop) && r.id === id);
    if (!shop.continuity || !reserve || !till) throw Error('Selecciona un cupo de esta sucursal.');
    reserveDevice(localStorage, this.key, reserve.branch);
    const { op, reservation, receipt } = prepareReservation(shop, till, lines, reserve);
    state.recovery = recovery;
    this.persist({
      ...current,
      state,
      dirty: true,
      reserves: this.reserves.map((r) => (r === reserve ? reservation : r)),
      queue: [...current.queue, { ...op, key: op.body.requestId }],
    });
    this.receive(structuredClone(state));
    this.notify();
    return receipt;
  }
  async refreshReservations(branch: string) {
    const source = this.replica;
    if (
      !source ||
      this.scope?.role !== 'owner' ||
      !this.isCurrent ||
      !navigator.onLine ||
      this.queue.length ||
      this.creditPending ||
      this.counterPending
    )
      return;
    const device = reserveDevice(localStorage, this.key, branch);
    const result = await this.call('continuity-list', { device }, branch);
    if (this.replica !== source || !this.isCurrent || !Array.isArray(result?.reservations)) return;
    const own: LocalReserve[] = result.reservations
      .filter((r: { mine: boolean }) => r.mine === true)
      .map((r: LocalReserve) => localReserve(branch, r, result.now));
    const changing = this.reserves.filter((r) => r.branch === branch);
    if (
      changing.some(
        (r) => !own.some((o) => o.id === r.id && o.next >= r.next && o.remaining <= r.remaining),
      )
    )
      throw Error('El cupo en el servidor no coincide. Revisa los folios antes de continuar.');
    this.persist({ ...source, reserves: [...this.reserves.filter((r) => r.branch !== branch), ...own] });
    this.notify();
  }

  async refreshCatalog() {
    if (
      !this.isCurrent ||
      !this.replica ||
      this.creditPending ||
      this.counterPending ||
      this.queue.length ||
      this.pendingGift ||
      this.pendingReview ||
      !navigator.onLine
    )
      throw Error('Sincroniza los movimientos pendientes.');
    await this.pull(true, false, true);
  }
  get counterPending() {
    return this.replica?.counterPending;
  }

  // Online, atomic operations cannot go through the optimistic sales queue.
  // Keep their original request id until both the receipt and snapshot are known.
  async settleCounter(intent?: CounterAction) {
    const pending = this.counterPending;
    const op = pending ?? intent;
    if (
      !op ||
      (pending && intent) ||
      !this.isCurrent ||
      !this.replica ||
      this.creditPending ||
      this.pendingGift ||
      this.queue.length ||
      !navigator.onLine ||
      (!pending && this.pendingReview && op.path !== 'sales') ||
      !this.replica.state.branches.some((b) => remoteId(b) === op.branch && !b.lanActive) ||
      !['counter','supply','retail','refunds', 'cash', 'sales', 'continuity'].includes(op.path) ||
      exceedsPosBytes(op.body)
    )
      throw Error('Sincroniza y revisa la sucursal y el tamaño de los datos.');
    const reservation =
      op.path === 'continuity' && ['reserve', 'release'].includes(op.body.action ?? '');
    if (!pending && reservation)
      reserveDevice(localStorage, this.key, op.branch, op.body.action === 'reserve');
    if (!pending) {
      const safe = structuredClone(op);
      if (safe.body['walletToken']) safe.body['linkedBuyer'] = true;
      for (const field of ['walletToken', 'device', 'answer', 'message', 'question'])
        delete safe.body[field];
      this.persist({ ...this.replica, counterPending: safe });
    }
    const source = this.replica;
    const current = () => this.replica === source && this.isCurrent;
    let result: any;
    if (pending) {
      const status = await this.call(
        op.path==='supply'?'supply-list':op.path==='retail'||op.path==='refunds'||op.body['containers']||op.body['linkedBuyer']&&!op.body['external']||op.body['lines']?.some((l:Line)=>l.retail)?'retail-list':
        op.path === 'continuity' || op.body['external']
          ? 'continuity-list'
          : op.path === 'cash'
            ? 'cash-list'
            : 'counter-list',
        { attempt: op.body.requestId },
        op.branch,
      );
      if (!current() || typeof status?.found !== 'boolean')
        throw Error('No se pudo consultar el intento.');
      if (status.found) result = status.result;
      else if (
        op.path === 'continuity' &&
        ['resolve', 'remind', 'dispute'].includes(op.body.action ?? '')
      ) {
        // These texts never survive a restart. A retry cannot recreate or share them.
        this.persist({ ...source, counterPending: undefined });
        throw Error('No encontramos el movimiento. Revisa la cuenta antes de preparar otro.');
      } else if (op.path === 'sales' && ((!op.body['external']&&!op.body['containers']&&!op.body['lines']?.some((l:Line)=>l.retail)) || op.body['linkedBuyer'])) {
        // Never reconstruct a buyer token or revalidate a discount automatically.
        this.persist({ ...source, counterPending: undefined });
        throw Error(
          'No encontramos una venta confirmada. Conservamos el ticket. Revisa el historial antes de cobrar.',
        );
      }
      if (status.found && !matchesCounter(op, result))
        throw Error('El comprobante no corresponde al intento.');
    }
    if (!result) {
      try {
        const body = reservation
          ? { ...op.body, device: reserveDevice(localStorage, this.key, op.branch) }
          : op.body;
        result = await this.call(op.path, body, op.branch);
      } catch (e) {
        if (current() && e instanceof HttpFailure && [400, 403, 404, 409, 413, 422].includes(e.status))
          this.persist({ ...source, counterPending: undefined });
        throw e;
      }
    }
    if (!current() || !matchesCounter(op, result))
      throw Error('Falta confirmar el comprobante. Consulta el mismo intento.');
    // A recovered receipt has the time of the original authorization, not
    // today's server time. A restart must not give the grant four more hours.
    if (pending && reservation && op.body.action === 'reserve') {
      const device = reserveDevice(localStorage, this.key, op.branch);
      const confirmed = await this.call('continuity-list', { device }, op.branch);
      const grant = confirmed?.reservations?.find((r: LocalReserve) => r.mine && r.id === result.id);
      if (!current() || !grant || confirmed.now < result.now)
        throw Error('No se pudo confirmar la vigencia del cupo.');
      result = { ...result, now: confirmed.now, reservation: grant };
    }
    const reserves = reservation
      ? [
          ...this.reserves.filter((r) => r.branch !== op.branch || r.id !== result.id),
          ...(op.body.action === 'reserve'
            ? [localReserve(op.branch, result.reservation, result.now)]
            : []),
        ]
      : undefined;
    await this.pull(true, false, false, op.path === 'sales' ? 'sold' : 'settled', reserves);
    if (this.counterPending || !this.connected) throw Error('Vuelve a consultar el movimiento.');
    return { op, result };
  }
  get creditPending() {
    return this.replica?.creditPending;
  }

  // Only the server can grant credit or settle it. Pin the operation before
  // sending money, and retire it with the refreshed stock and till in ONE write.
  // A retry after losing the response never gets a new idempotency key.
  async settleCredit(intent?: CreditIntent) {
    const pending = this.creditPending;
    const op = pending ?? intent;
    if (
      !op ||
      this.counterPending ||
      !navigator.onLine ||
      !this.connected ||
      !this.replica ||
      !this.isCurrent ||
      this.queue.length ||
      this.replica.state.recovery?.terminal ||
      this.pendingGift ||
      (!pending &&
        ((this.pendingReview && op.path !== 'sales') ||
          !this.permits('sell') ||
          !this.permits('credit'))) ||
      (intent && pending)
    )
      throw Error('Revisa la sesión y sincroniza la caja antes de continuar.');
    if (
      !['credit', 'sales', 'refunds'].includes(op.path) ||
      (op.path === 'credit' && !['pay', 'reverse'].includes(op.body['action'])) ||
      !this.replica.state.branches.some((b) => remoteId(b) === op.branch && !b.lanActive) ||
      exceedsPosBytes(op.body)
    )
      throw Error('Revisa la sucursal, el turno y el tamaño del ticket.');
    if (!pending) this.persist({ ...this.replica, creditPending: durableIntent(op) });
    const source = this.replica;
    const current = () => source === this.replica && this.isCurrent;
    let result: any;
    if (pending) {
      const lookup = await this.call('credit-list', { attempt: op.body.requestId }, op.branch);
      if (!current() || typeof lookup?.found !== 'boolean')
        throw Error('No se pudo verificar el movimiento.');
      if (lookup.found) {
        result = lookup.result;
        if (!matchesCredit(op, result))
          throw Error('El comprobante no coincide. Revisa la cuenta con soporte.');
      } else if (op.body['action'] === 'reverse') {
        // The free-text reason was deliberately not persisted. A new reversal
        // still requires the same last event and account version on the server.
        await this.pull(true, false, false, 'rejected');
        throw Error('Revisa el último abono y vuelve a confirmar la corrección si corresponde.');
      }
    }
    if (!result) {
      try {
        result = await this.call(op.path, op.body, op.branch);
      } catch (err) {
        if (
          err instanceof HttpFailure &&
          [400, 403, 404, 409, 413, 422].includes(err.status) &&
          current()
        ) {
          // A definitive rejection retains the cart. Nothing has been projected locally.
          this.persist({ ...source, creditPending: undefined });
          this.notify();
        }
        throw err;
      }
    }
    if (!current() || !matchesCredit(op, result))
      throw Error('La respuesta no confirma este movimiento. Revisa el mismo intento.');
    await this.pull(true, false, false, op.path === 'sales' ? 'sold' : 'settled');
    if (this.creditPending || !this.connected) throw Error('Vuelve a consultar el movimiento.');
    return { op, result };
  }

  commit(state: State, contribution?: Product) {
    if (this.counterPending) throw Error('Revisa la operación pendiente.');
    if (this.creditPending) throw Error('Revisa el movimiento de fiado pendiente.');
    if (!this.isCurrent || !this.replica) throw Error('Revisa la sesión o los cambios pendientes.');
    const previous = this.replica;
    const commands = preparePos(previous.state, state, contribution);
    const scope = this.scope!;
    for (const command of commands) {
      if (!permissionForCommand(subject(scope), command)) throw new HttpFailure(403);
      if (command.path === 'products' && !this.permits('finance')) delete command.body['cost'];
      if (command.creates?.kind === 'sales') {
        const sale = state.branches
          .find((b) => remoteId(b) === command.branch)
          ?.sales.find((s) => s.id === command.creates!.local);
        if (sale) sale.sellerId = scope.user;
      }
    }
    if (
      commands.some((op) =>
        previous.state.branches.some(
          (b) => b.lanActive && (remoteId(b) === op.branch || remoteId(b) === op.body['destination']),
        ),
      )
    )
      throw Error('La sucursal tiene un turno local. Actualiza cuando termine.');
    const queue = previous.queue.slice();
    for (const command of commands) {
      const key = installationId();
      if (!unkeyed.has(command.path)) command.body['requestId'] = key;
      if (exceedsPosBytes(command.body)) throw new HttpFailure(413);
      queue.push({ ...structuredClone(command), key });
    }
    this.persist({
      ...previous,
      state: structuredClone(state),
      queue,
      dirty: previous.dirty || !!commands.length,
    });
    if (queue.length) void this.sync();
  }

  reconnect() {
    this.retryAt = 0;
    return this.sync();
  }

  get cardConflict() {
    const first = this.queue[0];
    return !!this.conflict && first?.path === 'sales' && first.body['paymentRef']?.startsWith('MP-ORD');
  }

  // An approval can expire while a sale is waiting offline. An explicit
  // sync may refresh an existing approval, never create an order or change its ID.
  private async verifyApproval(branch: string, body: PosCommand['body']) {
    const pending = await this.call('terminal/pending', undefined, branch);
    if (pending === null) return; // May already be settled. Replay only the original sale ID.
    if (
      !isPendingTerminal(pending) ||
      pending.state !== 'approved' ||
      !pending.order ||
      'MP-' + pending.order !== body['paymentRef'] ||
      (pending.card ?? pending.amount) !== body['payments'].Tarjeta ||
      pending.amount !== body['payments'].Tarjeta + (body['payments'].Efectivo ?? 0) ||
      (pending.card != null && (pending.box !== body['box'] || pending.shiftId !== body['shiftId'])) ||
      JSON.stringify(basket(pending.lines)) !== JSON.stringify(basket(body['lines']))
    )
      throw new Unconfirmed(
        'La orden no coincide. Revisa los tickets con soporte. No repitas el cobro.',
      );
    const { attempt, order, amount, lines, card, box, shiftId } = pending;
    const reply = terminalReply(
      await this.call('terminal', { attempt, order, amount, lines, ...(card==null?{}:{card,box,shiftId}) }, branch),
      order,
    );
    if (reply.state !== 'approved')
      throw new Unconfirmed('Falta confirmar la orden. No repitas el cobro.');
  }

  sync(force = false) {
    if (this.creditPending || this.counterPending) return Promise.resolve();
    if (this.running) return this.running;
    if (!this.connected || !this.identity) return Promise.resolve();
    if (this.identity.expires <= Date.now()) {
      this.clear('La sesión venció. Entra de nuevo con tu cuenta para continuar.');
      return Promise.resolve();
    }
    if (!navigator.onLine) {
      this.online = false;
      this.notify();
      return Promise.resolve();
    }
    if (!force && (this.conflict || Date.now() < this.retryAt)) return Promise.resolve();
    const epoch = this.epoch;
    this.running = this.run(force).finally(() => {
      if (epoch !== this.epoch) return;
      this.running = undefined;
      this.notify();
      if (this.queue.length && !this.conflict && !this.issue && this.online) void this.sync();
    });
    return this.running;
  }
  private async run(force: boolean) {
    this.issue = '';
    const identity = this.identity;
    let sending = '';
    try {
      while (this.replica?.queue.length) {
        const op = this.replica.queue[0];
        sending = op.key;
        const body = resolveCommand(op, this.replica.ids);
        if (exceedsPosBytes(body)) throw new HttpFailure(413);
        if (force && this.cardConflict) await this.verifyApproval(op.branch, body);
        let reply: any;
        if (op.path === 'sales' && body['credit']?.reservation) {
          const lookup = await this.call('continuity-list', { attempt: op.key }, op.branch);
          if (this.identity !== identity || this.queue[0]?.key !== op.key) return;
          if (typeof lookup?.found !== 'boolean')
            throw new Unconfirmed('No se pudo verificar el folio provisional.');
          const credit = { ...body['credit'], device: reserveDevice(localStorage, this.key, op.branch) };
          const request = {
            ...body,
            credit,
            requestId: op.key,
            box: body['box'],
            shiftId: body['shiftId'],
          };
          reply = lookup.found ? lookup.result : await this.call('sales', request, op.branch);
          if (!matchesReservation({ branch: op.branch, path: 'sales', body: request }, reply))
            throw new Unconfirmed(
              'El comprobante no coincide con el folio provisional. No repitas la venta.',
            );
        } else {
          reply = await this.call(op.path, body, op.branch);
          checkReceipt(op.path, body, reply);
        }
        // More operations can be queued while the request is in flight.
        const current: Replica = this.replica;
        if (current.queue[0]?.key !== op.key) return;
        const ids = { ...current.ids };
        rememberId(op, reply, ids);
        this.persist({
          ...current,
          ids,
          queue: current.queue.slice(1),
          conflict: undefined,
          conflictStatus: undefined,
          dirty: true,
        });
        sending = '';
        if (op.path === 'paused' && reply.walletToken) this.resumed(op.body['id'], reply.walletToken);
      }
      if (this.replica?.refreshingAccess) await this.pull(true, false, true);
      else if (!this.pendingGift && this.safeToRefresh()) await this.pull(force);
      else {
        await this.profile();
        // The operator can close the refund dialog while this profile call is
        // running. Finish refreshing in that case instead of waiting for a poll.
        if (this.pendingReview && !this.queue.length && !this.pendingGift && this.safeToRefresh())
          await this.pull(force);
      }
      this.online = true;
      this.backoff = 1000;
      this.retryAt = 0;
    } catch (err) {
      if (!this.replica || identity !== this.identity) return;
      if (err instanceof HttpFailure && err.status === 401) {
        this.clear('La sesión venció o fue revocada. Los pendientes se conservan para tu cuenta.');
        return;
      }
      if (
        err instanceof HttpFailure &&
        sending === this.queue[0]?.key &&
        [400, 403, 404, 409, 413, 422].includes(err.status)
      ) {
        try {
          const first = this.queue[0];
          let sameOpening = false;
          if (
            err.status === 409 &&
            first.body['shiftId'] &&
            canReviewOpening(this.queue) &&
            !canReconcileLargeSale(this.queue)
          ) {
            const registers = await this.call('registers', {}, first.branch).catch(() => null);
            if (!this.replica || identity !== this.identity || sending !== this.queue[0]?.key) return;
            sameOpening =
              Array.isArray(registers?.boxes) &&
              registers.boxes.some(
                (box: Branch['boxes'][number]) =>
                  box.name === first.body['box'] &&
                  box.open === true &&
                  box.shiftId === first.body['shiftId'],
              );
          }
          const conflict =
            [400, 409, 413].includes(err.status) && canReconcileLargeSale(this.queue)
              ? 'El ticket supera el límite. Verifica el cobro antes de conciliarlo.'
              : err.status === 409 && first.path === 'reviews'
                ? 'La conciliación no se guardó. Revisa los importes actualizados antes de volver a comparar.'
                : err.status === 409 && usesShift(first.path, first.body)
                  ? 'El turno o los datos cambiaron. Revisa caja, precios y existencias sin repetir el cobro.'
                  : err.message;
          this.persist({ ...this.replica, conflict, conflictStatus: err.status, sameOpening });
        } catch (failure) {
          // Never spin the queue on a rejected write if storage is full or another tab owns it.
          this.replica.conflict = err.message;
          this.issue = this.localError(failure);
        }
      } else {
        if (
          err instanceof Unconfirmed ||
          (err instanceof HttpFailure && err.status < 500) ||
          (err instanceof DOMException && err.name === 'QuotaExceededError')
        )
          this.issue = this.localError(err);
        this.online = false;
        this.retryAt = Date.now() + this.backoff;
        this.backoff = Math.min(30000, this.backoff * 2);
      }
    }
  }

  // A historical receipt is a baseline read. Add it to both projections so a
  // later refund can never be mistaken for a sale on this device.
  async olderSales(branch: Branch, ref?: string) {
    const source = this.replica;
    if (!source || source.dirty || source.queue.length)
      throw Error('Sincroniza las operaciones pendientes antes de consultar el historial remoto.');
    const id = remoteId(branch);
    const previous = source.state.branches.find((b) => remoteId(b) === id);
    if (!previous) throw Error('Sucursal no disponible.');
    const before = previous.sales[Math.min(500, previous.sales.length) - 1]?.id;
    const result = await this.call(
      'history',
      ref ? { ref } : { before: (previous as Branch & { before?: number }).before ?? before },
      id,
    );
    if (source !== this.replica || !this.isCurrent) throw Error('La caja cambió. Vuelve a intentarlo.');
    const rows: Sale[] = ref ? [result] : result.sales;
    const scope = this.scope!;
    if (rows.some((sale) => !visibleSale(subject(scope), scope.user, sale))) throw new HttpFailure(403);
    const state = structuredClone(source.state);
    const target = state.branches.find((b) => remoteId(b) === id)! as Branch & { before?: number };
    const known = new Set(target.sales.map((s) => s.id));
    for (const sale of rows)
      if (!known.has(sale.id)) {
        target.sales.push(sale);
        if (sale.ref) (target.references ??= {})[sale.id] = sale.ref;
        if (sale.refunds) (target.refunds ??= {})[sale.id] = sale.refunds;
        if (sale.returned) target.returns[sale.id] = sale.returned;
      }
    const partial = { ...source.partial };
    if (!ref) {
      target.before = result.before;
      if (!rows.length) partial[id] = partial[id].filter((k) => k !== 'sales');
    }
    this.persist({ ...source, state, partial });
    this.receive(structuredClone(state));
    return rows.length;
  }
  async reconcile() {
    if (this.hasProvisional)
      throw Error('No se pueden descartar folios provisionales. Revisa el turno con soporte.');
    if (!this.conflict || this.running || !this.replica || this.replica.state.recovery?.terminal) return;
    // Discard only after explicit review and a successful authoritative reload.
    await this.pull(true, true);
    this.notify();
  }
  get staleReview() {
    return this.conflict && this.replica?.conflictStatus === 409 && this.queue[0]?.path === 'reviews'
      ? this.queue[0]
      : undefined;
  }

  async withdrawReview(key: string) {
    const source = this.replica;
    if (!source || this.running || this.staleReview?.key !== key) throw Error();
    await this.profile();
    if (this.replica !== source || this.running || this.staleReview?.key !== key) throw Error();
    // A review does not create any ticket or stock movement. No following
    // command depends on its ID or balance.
    await this.removeRejectedHead(source);
  }

  get largeSale() {
    // A pre-upgrade 501-line ticket may have a saved conflict without a
    // status, or get 409 before the server inspects its lines (no shift ID).
    return this.conflict &&
      [undefined, 400, 409, 413].includes(this.replica?.conflictStatus) &&
      !this.pendingGift &&
      !this.replica?.state.recovery?.terminal &&
      canReconcileLargeSale(this.queue)
      ? this.queue[0]
      : undefined;
  }

  get openingConflict() {
    return this.conflict &&
      this.replica?.conflictStatus === 409 &&
      !this.replica.sameOpening &&
      !this.pendingGift &&
      this.permits(this.queue[0]?.path === 'tills' ? 'tills' : 'sell') &&
      !this.replica.state.recovery?.terminal &&
      !this.largeSale &&
      canReviewOpening(this.queue)
      ? this.queue[0]
      : undefined;
  }

  async reviewOpening(key: string) {
    const source = this.replica;
    const first = this.openingConflict;
    if (!first || first.key !== key || !source || this.running) throw Error();
    await this.profile();
    const registers = await this.call('registers', {}, first.branch);
    if (!otherOpening(first, registers))
      throw Error(
        'No se comprobó un cambio de turno. Revisa los precios, el inventario y las operaciones pendientes.',
      );
    if (first.path === 'sales') await this.checkUnrecorded(first);
    if (this.replica !== source || this.running || this.openingConflict?.key !== key) throw Error();
    this.exportPending();
    await this.removeRejectedHead(source);
  }

  async reconcileLargeSale(key: string) {
    const source = this.replica;
    if (!source || this.running || this.largeSale?.key !== key) throw Error();
    await this.profile();
    const first = source.queue[0];
    await this.checkUnrecorded(first);
    if (this.replica !== source || this.running || this.largeSale?.key !== key) throw Error();
    await this.removeRejectedHead(source);
  }

  private async checkUnrecorded(first: PosCommand) {
    try {
      await this.call('history', { ref: first.body['ref'] }, first.branch);
      throw Error('El folio ya figura en el historial. Revisa el cobro con soporte.');
    } catch (err) {
      if (!(err instanceof HttpFailure && err.status === 404)) throw err;
    }
  }

  private async removeRejectedHead(source: Replica) {
    // Preserve subsequent request IDs. Block edits on the stale projection
    // until a fresh authoritative snapshot has been installed.
    this.persist({
      ...source,
      queue: source.queue.slice(1),
      conflict: undefined,
      conflictStatus: undefined,
      dirty: true,
      refreshingAccess: true,
    });
    await this.sync(true);
  }

  private async profile() {
    const { scope } = this.identity!;
    const profile = await this.call('me');
    if (
      profile.scope.user !== scope.user ||
      profile.scope.role !== scope.role ||
      profile.scope.branch !== scope.branch ||
      profile.scope.tenant !== scope.tenant ||
      accessKey(profile.scope) !== accessKey(scope)
    )
      throw new HttpFailure(401);
    this.cardBranches = Array.isArray(profile.cardBranches) ? profile.cardBranches.slice() : [];
    this.card = profile.card === 'sandbox' || profile.card === 'demo' ? profile.card : 'disabled';
    return profile;
  }

  private async pull(
    force: boolean,
    discard = false,
    refreshAccess = false,
    credit?: 'sold' | 'settled' | 'rejected',
    reserves?: LocalReserve[],
  ) {
    const revision = this.revision;
    const old = this.replica;
    const { scope } = this.identity!;
    const profile = await this.profile();
    const branches: RemoteBranch[] = [];
    const requests: State['requests'] = [];
    const audit: State['audit'] = [];
    const partial = { ...old?.partial };
    const cursors: Record<string, number> = {};
    const existing = old?.state;
    const refresh = force || !old || old.dirty || profile.branches.length !== existing?.branches.length;
    let changed = refresh;
    const raws: Snapshot[] = [];
    for (const { id } of profile.branches) {
      const cursor = old?.cursors[id];
      const cached = existing?.branches.find((b) => remoteId(b) === id);
      // Reservation expiry is time-based and may not advance the event cursor.
      const held = cached?.products.some((p) => p.terminalHeld);
      const result: Snapshot = await this.call(
        'snapshot' + (!refresh && !held && cursor !== undefined ? '?after=' + cursor : ''),
        undefined,
        id,
      );
      cursors[id] = result.cursor;
      if (result.branch) {
        changed = true;
        partial[id] = result.truncated ?? [];
        restrictHistory(result.branch, scope);
        for (const box of result.branch.boxes) {
          box.cash ??= 0;
          box.float ??= 0;
        }
        branches.push(result.branch);
        raws.push(result);
      } else if (cached) {
        branches.push(cached as RemoteBranch);
        requests.push(...existing!.requests.filter((r) => r.branch === cached.name));
        audit.push(...existing!.audit.filter((r) => r.branch === cached.name));
      } else throw Error('No se encontró la sucursal.');
    }
    if (!changed || !branches.length) return;
    const accounts =
      scope.role === 'owner'
        ? (await this.call('staff')).staff
        : [
            {
              id: scope.user,
              name: profile.name,
              role: scope.role,
              branch: scope.branch,
              active: true,
              permissions: scope.permissions,
            },
          ];
    const team: Staff[] = accounts.map((a: any, i: number) => ({
      ...a,
      id: i + 1,
      remoteId: a.id,
      role: roleNames[a.role],
    }));
    const operator = team.find((e) => e.remoteId === scope.user && e.active)?.id;
    if (!operator) throw new HttpFailure(401);
    for (const result of raws) {
      audit.push(...result.audit);
      for (const r of result.requests)
        requests.push({ ...r, actorId: team.find((e) => e.remoteId === r.actorId)?.id });
    }
    if (
      revision !== this.revision ||
      (old && !credit && !discard && !refreshAccess && !this.safeToRefresh())
    )
      return;
    const previous = existing?.branches[existing.active];
    const active = Math.max(
      0,
      branches.findIndex((b) => b.remoteId === (previous ? remoteId(previous) : scope.branch)),
    );
    const till = Math.max(
      0,
      branches[active].boxes.findIndex((b) => b.name === previous?.boxes[existing!.till]?.name),
    );
    const state: State = {
      branches,
      active,
      till,
      anchor: Date.now(),
      team,
      operator,
      requests: requests.sort((a, b) => b.id - a.id),
      audit: audit.sort((a, b) => b.at - a.at),
    };
    if (credit && old && (old.creditPending || old.counterPending)) {
      const { branch, body } = (old.creditPending ?? old.counterPending)!;
      const carts = savedCarts(localStorage, this.key, old.state).filter(
        (c) => credit !== 'sold' || c.branch !== branch || c.box !== body.box,
      );
      state.recovery = { revision: installationId(), carts };
      this.persist({
        state,
        queue: [],
        ids: {},
        cursors,
        partial,
        dirty: false,
        reserves: reserves ?? old.reserves,
      });
    } else if (refreshAccess && old) {
      state.anchor = old.state.anchor;
      state.recovery = old.state.recovery;
      for (const b of branches) {
        const before = old.state.branches.find((v) => remoteId(v) === b.remoteId);
        if (before?.pendingGift) b.pendingGift = { ...before.pendingGift, reloaded: true };
      }
      // Keep the same idempotency keys. Wait for reconciliation before allowing new writes.
      this.persist({
        ...old,
        state,
        cursors,
        partial,
        dirty: !!old.queue.length,
        refreshingAccess: old.queue.length > 0 || undefined,
      });
    } else
      this.persist({
        state,
        queue: [],
        ids: {},
        cursors,
        partial,
        dirty: false,
        reserves: old?.reserves,
      });
    this.installedSnapshots++;
    this.receive(structuredClone(state));
  }
}
