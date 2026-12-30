import { watchChanges } from '../live';
import { posApi as api, release } from '../connection';
import { isTauri } from '@tauri-apps/api/core';
import { installationId, type Branch, type Sale } from './model';
import { basket, savedCarts, type RegisterState as State } from './register-recovery';
import { isPendingTerminal, terminalReply } from './payment-draft';
import { methods } from './payments';
import { preparePos, type PosCommand } from './pos-commands';
import type { Role, Employee } from './phase3';
import { rustPointOrigins } from '../wallet-origins';

type Scope = { tenant: string; branch: string; role: string; user: string };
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
  state: State;
  queue: Operation[];
  ids: Record<string, number>;
  cursors: Record<string, number>;
  partial: Record<string, string[]>;
  dirty: boolean;
  conflict?: string;
  sandbox?: boolean;
};
export type Staff = Employee & { remoteId?: string; login?: string; branch?: string; version?: number };
export const roleNames: Record<string, Role> = {
  owner: 'Propietario',
  manager: 'Encargado',
  cashier: 'Cajero',
};
const sessionKey = 'point.pos.session.1';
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
  private revision = 0;
  private retryAt = 0;
  private backoff = 1000;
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
  get conflict() {
    return this.replica?.conflict;
  }
  get queue(): readonly Operation[] {
    return this.replica?.queue ?? [];
  }
  exportPending() {
    const data = JSON.stringify(
      { tenant: this.scope?.tenant, commands: this.queue },
      (key, value) => (['token', 'walletToken'].includes(key) ? undefined : value),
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
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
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

  async restore() {
    try {
      const raw = sessionStorage.getItem(sessionKey);
      if (!raw || native) return;
      const identity: Identity = JSON.parse(raw);
      if (identity.expires <= Date.now()) throw new HttpFailure(401);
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
    this.key = [release ? 'point.pos.release.v1' : 'point.pos.v1', tenant, user, role, branch].join('/');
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
      if (this.replica.sandbox) this.card = 'sandbox';
      this.receive(structuredClone(this.replica.state));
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
    this.card = 'disabled';
    this.replica = undefined;
    this.running = undefined;
    this.saved = null;
    this.token = '';
    this.retryAt = 0;
    this.backoff = 1000;
    this.issue = '';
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
    replica.sandbox = this.card === 'sandbox' || undefined;
    const value = JSON.stringify(replica);
    localStorage.setItem(this.key, value);
    this.saved = value;
    this.replica = replica;
    this.revision++;
  }

  commit(state: State) {
    if (!this.isCurrent || !this.replica) throw Error('Revisa la sesión o los cambios pendientes.');
    const previous = this.replica;
    const commands = preparePos(previous.state, state);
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

  // A sandbox approval can expire while a sale is waiting offline. An explicit
  // sync may refresh an existing approval, never create an order or change its ID.
  private async verifyApproval(branch: string, body: PosCommand['body']) {
    const pending = await this.call('terminal/pending', undefined, branch);
    if (pending === null) return; // May already be settled. Replay only the original sale ID.
    if (
      !isPendingTerminal(pending) ||
      pending.state !== 'approved' ||
      !pending.order ||
      'MP-' + pending.order !== body['paymentRef'] ||
      pending.amount !== body['payments'].Tarjeta ||
      JSON.stringify(basket(pending.lines)) !== JSON.stringify(basket(body['lines']))
    )
      throw new Unconfirmed(
        'La orden no coincide. Revisa los tickets con soporte. No repitas el cobro.',
      );
    const { attempt, order, amount, lines } = pending;
    const reply = terminalReply(
      await this.call('terminal', { attempt, order, amount, lines }, branch),
      order,
    );
    if (reply.state !== 'approved')
      throw new Unconfirmed('Falta confirmar la orden. No repitas el cobro.');
  }

  sync(force = false) {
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
        if (force && this.cardConflict) await this.verifyApproval(op.branch, body);
        const reply = await this.call(op.path, body, op.branch);
        checkReceipt(op.path, body, reply);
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
          dirty: true,
        });
        sending = '';
        if (op.path === 'paused' && reply.walletToken) this.resumed(op.body['id'], reply.walletToken);
      }
      if (!this.pendingGift && this.safeToRefresh()) await this.pull(force);
      else await this.profile();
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
          this.persist({ ...this.replica, conflict: err.message });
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
    if (!this.conflict || this.running || !this.replica || this.replica.state.recovery?.terminal) return;
    // Discard only after explicit review and a successful authoritative reload.
    await this.pull(true, true);
    this.notify();
  }

  private async profile() {
    const { scope } = this.identity!;
    const profile = await this.call('me');
    if (
      profile.scope.user !== scope.user ||
      profile.scope.role !== scope.role ||
      profile.scope.branch !== scope.branch ||
      profile.scope.tenant !== scope.tenant
    )
      throw new HttpFailure(401);
    this.card = profile.card === 'sandbox' || profile.card === 'demo' ? profile.card : 'disabled';
    return profile;
  }

  private async pull(force: boolean, discard = false) {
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
      const result: Snapshot = await this.call(
        'snapshot' + (!refresh && cursor !== undefined ? '?after=' + cursor : ''),
        undefined,
        id,
      );
      cursors[id] = result.cursor;
      const cached = existing?.branches.find((b) => remoteId(b) === id);
      if (result.branch) {
        changed = true;
        partial[id] = result.truncated ?? [];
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
        : [{ id: scope.user, name: profile.name, role: scope.role, branch: scope.branch, active: true }];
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
    if (revision !== this.revision || (old && !discard && !this.safeToRefresh())) return;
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
    this.persist({ state, queue: [], ids: {}, cursors, partial, dirty: false });
    this.receive(structuredClone(state));
  }
}
