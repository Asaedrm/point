import { sameBarcode, unitField } from './units';
import { commercialCode } from './catalog-search';
import {
  type Branch,
  type Line,
  type Product,
  type Sale,
  type initial,
  day,
  installationId,
  methods,
  paymentsOf,
} from './model';
import type { Supplier } from './operations-model';
import { checkTicketLines, exceedsPosBytes, maxTicketLines } from './ticket-limits';

export type PosCommand = {
  branch: string;
  path: string;
  body: Record<string, any>;
  creates?: { kind: string; local: number };
};

export const usesShift = (path: string, body: PosCommand['body']) =>
  ['sales', 'refunds', 'layaways'].includes(path) ||
  (path === 'tills' && body['action'] === 'close') ||
  (path === 'approvals' && body['action'] === 'request');

// Only independent cash sales and a final count can be separated from a stale
// opening. Never detach payments, pickup deliveries, refunds or Wallet debits.
export function canReviewOpening(queue: readonly PosCommand[]) {
  const [first, ...later] = queue;
  if (!first || !first.body['box']) return false;
  const { body, branch, creates } = first;
  if (first.path === 'tills')
    return body['action'] === 'close' && later.every((op) => op.branch !== branch);
  if (
    first.path !== 'sales' || !/^PT1[A-F0-9]{32}$/i.test(body['ref']) ||
    !body['payments']?.Efectivo || Object.keys(body['payments']).length !== 1 ||
    body['walletToken'] || body['paymentRef'] || body['orderId']
  ) return false;
  return later.every((op) => op.branch !== branch ||
    (op.path === 'tills' && op.body['action'] === 'close' && op.body['box'] === body['box'] &&
      op.body['shiftId'] === body['shiftId']) ||
    (op.path === 'sales' && op.body['ref'] !== body['ref'] &&
      (!creates || op.creates?.local !== creates.local)));
}

export function otherOpening(op: PosCommand, registers: unknown) {
  const boxes = (registers as { boxes?: {name: string; open: boolean; shiftId?: string}[] })?.boxes;
  if (!Array.isArray(boxes)) return false;
  const matches = boxes.filter((box) => box?.name === op.body['box']);
  if (matches.length !== 1) return false;
  const box = matches[0];
  return box.open === false || (box.open === true && typeof box.shiftId === 'string' &&
    box.shiftId.length >= 8 && box.shiftId !== op.body['shiftId']);
}

// A rejected legacy sale can be reconciled individually only when no charge,
// delivery, close or dependent command could be left behind by skipping it.
export function canReconcileLargeSale(queue: readonly PosCommand[]) {
  const [first, ...later] = queue;
  if (!first || first.path !== 'sales') return false;
  const { body, branch, creates } = first;
  if (
    !body['ref'] || !body['payments']?.Efectivo || Object.keys(body['payments']).length !== 1 ||
    body['paymentRef'] || body['orderId'] ||
    !(body['lines']?.length > maxTicketLines || exceedsPosBytes(body))
  ) return false;
  return later.every((op) => op.branch !== branch ||
    (op.path === 'sales' && op.body['ref'] !== body['ref'] &&
      (!creates || op.creates?.local !== creates.local)));
}

type State = ReturnType<typeof initial>;
type Versioned = { version?: number };
type Store = NonNullable<Branch['storefront']> & Versioned & { receiptNote?: string };
const remoteId = (b: Branch) => (b as Branch & { remoteId?: string }).remoteId;
const version = (p: Product & Versioned) => p.version ?? 1;
function byId<T extends { id: number }>(list: T[] = []) {
  const map = new Map<number, T>();
  for (const item of list) map.set(item.id, item);
  if (map.size !== list.length)
    throw Error('Hay folios duplicados. Revisa la sucursal antes de guardar.');
  return map;
}
const lines = (items: Line[]) =>
  items.map(({ id, qty, price, unit, manualDiscount }) => ({ id, qty, price, ...unitField({ unit }), ...(manualDiscount ? {manualDiscount} : {}) }));
const wallet = (doc: { wallet?: { token: string } }) =>
  doc.wallet?.token ? { walletToken: doc.wallet.token } : {};
const productFields = ['name', 'code', 'category', 'image', 'cost', 'price', 'min'] as const;
const additions = <T>(before: T[] = [], after: T[] = []) =>
  after.slice(0, Math.max(0, after.length - before.length)).reverse();

// Project only accepted request fields. In particular, never copy whole tickets,
// invoices, Wallet links or the state of the till into the outgoing queue.
class BranchDiff {
  readonly products;
  readonly oldProducts;
  readonly sales;
  readonly commands: PosCommand[] = [];
  readonly updates: (() => void)[] = [];
  private readonly movements = new Map<number, number>();
  private readonly managed = new Set<number>();
  private readonly refs = new Map<number, string>();
  private readonly shifts = new Map<string, string>();

  constructor(
    readonly branch: string,
    readonly old: Branch,
    readonly current: Branch,
    readonly action: string,
  ) {
    this.products = byId(current.products);
    this.oldProducts = byId(old.products);
    this.sales = byId(current.sales);
    for (const till of old.boxes)
      if (till.open && till.shiftId) this.shifts.set(till.name, till.shiftId);
  }

  private send(path: string, body: PosCommand['body'], local?: number, kind = path) {
    if (usesShift(path, body)) {
      // Bind at creation. A retry must never resolve the box by its current name.
      const shiftId = this.shifts.get(body['box']);
      if (!shiftId) throw Error('Sincroniza la caja para identificar el turno antes de registrar movimientos.');
      body['shiftId'] = shiftId;
    }
    if (body['lines']) checkTicketLines(body['lines']);
    if (body['replacement']) checkTicketLines(body['replacement']);
    const command: PosCommand = { branch: this.branch, path, body };
    if (local !== undefined) command.creates = { kind, local };
    this.commands.push(command);
  }

  // Each server-side movement increments the product version, even a same-product
  // exchange where the net stock change is zero.
  private moved(id: number) {
    this.managed.add(id);
    this.movements.set(id, (this.movements.get(id) ?? 0) + 1);
  }

  private reference(sale: Sale) {
    const ref =
      sale.ref ??
      this.current.references?.[sale.id] ??
      this.refs.get(sale.id) ??
      'PT1' + installationId().toUpperCase();
    this.refs.set(sale.id, ref);
    if (!sale.ref || !this.current.references?.[sale.id])
      this.updates.push(() => {
        sale.ref = ref;
        (this.current.references ??= {})[sale.id] = ref;
      });
    return ref;
  }

  transfer(branches: BranchDiff[]) {
    const [change] = additions(this.old.changes, this.current.changes);
    if (!change || change.qty >= 0 || !change.reason.startsWith('Hacia ')) return;
    const destination = branches.find((other) => {
      const incoming = other.current.changes[0];
      const prefix = 'Hacia ' + other.current.name;
      return (
        other !== this &&
        (change.reason === prefix || change.reason.startsWith(prefix + ' · ')) &&
        other.current.changes.length > other.old.changes.length &&
        incoming?.reason === 'Desde ' + this.current.name &&
        incoming.qty === -change.qty
      );
    });
    const source = this.current.products.find(
      (p) => p.name === change.name && p.stock === (this.oldProducts.get(p.id)?.stock ?? 0) + change.qty,
    );
    const target = destination?.current.products.find((p) => source && sameBarcode(p.code, source.code));
    if (!destination || !source?.code || !target || target.unit !== source.unit)
      throw Error('No se pudo vincular el traspaso entre sucursales.');
    this.moved(source.id);
    destination.moved(target.id);
    const created = !destination.oldProducts.has(target.id);
    this.send(
      'transfers',
      { id: source.id, qty: -change.qty, destination: destination.branch },
      created ? target.id : undefined,
      'products',
    );
  }

  private tills() {
    const prior = new Map(this.old.boxes.map((box) => [box.name, box]));
    for (const till of this.current.boxes) {
      const { name: box, open, float } = till;
      const before = prior.get(box);
      if (before?.open === open) continue;
      if (open) {
        const shiftId = installationId();
        this.shifts.set(box, shiftId);
        this.updates.push(() => { till.shiftId = shiftId; });
        this.send('tills', { action: 'open', box, amount: float, shiftId });
      } else if (!before) this.send('tills', { action: 'create', box });
      else {
        const cut = this.current.cuts.find((c) => c.name === box);
        if (!cut) throw Error('Falta el conteo de cierre de caja.');
        this.send('tills', { action: 'close', box, amount: cut.count });
        this.updates.push(() => { delete till.shiftId; });
      }
    }
  }

  private orders() {
    const delivered = new Map<
      number,
      { orderId: string; pickupScans?: { code: string; qty: number }[] }
    >();
    const previous = byId(this.old.customerOrders);
    for (const order of this.current.customerOrders ?? []) {
      const before = previous.get(order.id);
      if (!before) {
        // Orders imported from the public storefront already exist in Rust.
        if (order.externalId) continue;
        const id = installationId();
        this.updates.push(() => {
          order.externalId = id;
        });
        this.send('orders', { id, channel: order.channel, lines: lines(order.lines) });
        continue;
      }
      const id = order.externalId ?? before.externalId;
      const repriced = order.lines.some((l, i) => before.lines[i]?.price !== l.price);
      if (before.status === order.status && !repriced) continue;
      if (!id) throw Error('Falta el identificador del pedido.');
      if (repriced) this.send('orders/reprice', { id, lines: lines(order.lines) });
      if (before.status === order.status) continue;
      if (order.status === 'Entregado') {
        if (!order.ticket || !this.sales.has(order.ticket)) throw Error('Falta la venta del pedido.');
        delivered.set(order.ticket, {
          orderId: id,
          ...(order.pickupScans ? { pickupScans: order.pickupScans } : {}),
        });
      } else this.send('order-status', { id, status: order.status });
    }
    return delivered;
  }

  private tickets() {
    const delivered = this.orders();
    const previous = byId(this.old.sales);
    for (const sale of this.current.sales) {
      const before = previous.get(sale.id);
      if (!before) {
        if (sale.exchangeOf || sale.layawayId) continue;
        const delivery = delivered.get(sale.id);
        this.send(
          'sales',
          {
            ref: this.reference(sale),
            box: sale.box,
            lines: lines(sale.lines),
            payments: { ...paymentsOf(sale) },
            received: sale.received,
            ...(sale.paymentRef ? { paymentRef: sale.paymentRef } : {}),
            ...wallet(sale),
            ...delivery,
          },
          sale.id,
        );
        for (const l of sale.lines) this.moved(l.id);
        continue;
      }
      if (!sale.refunds) continue;
      let expectedCredited = (before.refunds ?? []).reduce((sum, event) => sum + event.total, 0);
      for (let i = before.refunds?.length ?? 0; i < sale.refunds.length; i++) {
        const event = sale.refunds[i];
        const body: PosCommand['body'] = {
          ref: this.reference(sale),
          expectedCredited,
          box: event.box,
          lines: event.lines.map(({ id, qty, unit }) => ({ id, qty, ...unitField({ unit }) })),
        };
        for (const l of event.lines) this.moved(l.id);
        if (event.replacement) {
          const replacement = this.sales.get(event.replacement);
          if (!replacement) throw Error('Falta el ticket de cambio.');
          body.replacement = lines(replacement.lines);
          body.replacementRef = this.reference(replacement);
          for (const l of replacement.lines) this.moved(l.id);
        }
        this.send('refunds', body, event.replacement, 'sales');
        expectedCredited += event.total;
      }
    }
  }

  private layaways() {
    const previous = byId(this.old.layaways);
    for (const doc of this.current.layaways ?? []) {
      const { id, due, payments } = doc;
      const before = previous.get(id);
      if (!before) {
        this.send(
          'layaways',
          {
            due,
            box: payments[0].box,
            deposit: payments[0].amount,
            lines: lines(doc.lines),
            ...wallet(doc),
          },
          id,
        );
        for (const l of doc.lines) this.moved(l.id);
      }
      // A recovered batch can include the deposit and later payments together.
      let expectedPaid = before?.paid ?? payments[0].amount;
      for (let i = before?.payments.length ?? 1; i < payments.length; i++) {
        const { box, amount } = payments[i];
        if (amount < 0) {
          this.send('layaways', { action: 'cancel', box, id, expectedPaid });
          for (const l of doc.lines) this.moved(l.id);
          continue;
        }
        const sale = doc.ticket && i === payments.length - 1 ? this.sales.get(doc.ticket) : undefined;
        if (doc.status === 'Liquidado' && i === payments.length - 1 && !sale)
          throw Error('Falta el ticket del apartado.');
        this.send(
          'layaways',
          {
            action: 'pay',
            box,
            id,
            amount,
            expectedPaid,
            ...(sale ? { ref: this.reference(sale) } : {}),
          },
          sale?.id,
          'sales',
        );
        expectedPaid += amount;
      }
    }
  }

  private carts() {
    const oldHolds = byId(this.old.paused);
    const holds = byId(this.current.paused);
    for (const [id, ticket] of holds)
      if (!oldHolds.has(id)) {
        this.send(
          'paused',
          { action: 'hold', box: ticket.box, lines: lines(ticket.lines), ...wallet(ticket) },
          id,
        );
      }
    for (const id of oldHolds.keys())
      if (!holds.has(id)) {
        this.send('paused', { action: this.action === 'Venta descartada' ? 'discard' : 'resume', id });
      }
    const quotes = byId(this.old.quotes);
    for (const q of this.current.quotes ?? []) {
      const before = quotes.get(q.id);
      if (!before) {
        const days = Math.round((q.until - day(0, new Date(q.at))) / 86400000);
        this.send('quotes', { days, lines: lines(q.lines) }, q.id);
      } else if (q.loaded !== before.loaded) this.send('quotes', { action: 'load', id: q.id });
    }
    const prior = new Set(this.old.favorites),
      now = new Set(this.current.favorites);
    for (const productId of new Set([...prior, ...now]))
      if (prior.has(productId) !== now.has(productId))
        this.send('favorites', { productId, active: now.has(productId) });
  }

  private operations() {
    const data = this.current.operations;
    if (!data) return;
    const old = this.old.operations;
    const prior = new Set(old?.suppliers.map((s) => s.name));
    const suppliers = new Map<string, number>();
    // Older local models identify a supplier only by name. Reserve a numeric
    // key before enqueueing a purchase that depends on the new supplier.
    let next = 0;
    for (const s of data.suppliers as (Supplier & { id?: number })[]) next = Math.max(next, s.id ?? 0);
    for (const s of (data.suppliers as (Supplier & { id?: number })[]).slice().reverse()) {
      const id = s.id ?? ++next;
      suppliers.set(s.name, id);
      if (!s.id)
        this.updates.push(() => {
          s.id = id;
        });
      if (!prior.has(s.name))
        this.send('suppliers', { name: s.name, ...(s.phone ? { phone: s.phone } : {}) }, id);
    }
    const purchases = byId(old?.orders);
    for (const { id, lines, supplier, status } of data.orders) {
      const before = purchases.get(id);
      if (!before) {
        const supplierId = suppliers.get(supplier);
        if (!supplierId) throw Error('No se encontró el proveedor del pedido.');
        this.send(
          'purchases',
          {
            supplierId,
            lines: lines.map(({ id, qty, cost, unit }) => ({ id, qty, cost, ...unitField({ unit }) })),
          },
          id,
        );
      } else if (status !== before.status) {
        this.send('purchases', { id, action: status === 'Recibido' ? 'receive' : 'cancel' });
        if (status === 'Recibido') for (const l of lines) this.moved(l.id);
      }
    }
    for (const { amount, category, concept } of additions(old?.expenses, data.expenses))
      this.send('expenses', { amount, category, concept });
    for (const { date, box, actual, expected } of additions(old?.reviews, data.reviews))
      this.send('reviews', {
        date,
        ...(box ? { box } : {}),
        expected: Object.fromEntries(methods.map((m) => [m, expected[m] ?? 0])),
        actual: Object.fromEntries(methods.map((m) => [m, actual[m]])),
      });
  }

  private benefits() {
    const previous = byId(this.old.invoices);
    for (const { id, ticket } of this.current.invoices ?? [])
      if (!previous.has(id)) this.send('invoices', { ticket }, id);
    const claims = byId(this.old.claims);
    for (const { id, productId, ticket, reason, status } of this.current.claims ?? []) {
      const before = claims.get(id);
      if (!before) this.send('claims', { ticket, productId, reason }, id);
      else if (status !== before.status && (status === 'Aceptada' || status === 'Rechazada'))
        this.send('claims', { id, accept: status === 'Aceptada' });
    }
    const policies = new Map(this.old.policies?.map((p) => [p.productId, p]));
    for (const { productId, days, terms } of this.current.policies ?? []) {
      const before = policies.get(productId);
      if (before?.days !== days || before.terms !== terms)
        this.send('policies', { productId, days, terms });
      policies.delete(productId);
    }
    for (const productId of policies.keys()) this.send('policies', { productId, days: 0 });
    if (this.current.rewardRule) {
      const { active, step, threshold, gift } = this.current.rewardRule;
      const rule = this.old.rewardRule;
      if (
        !rule ||
        rule.active !== active ||
        rule.step !== step ||
        rule.threshold !== threshold ||
        rule.gift !== gift
      )
        this.send('reward-rule', { active, step, threshold, gift });
    }
    // Gifts use a synchronous Wallet redemption. Its reservation, rollback and
    // confirmation are never standalone inventory adjustments.
    if (this.old.pendingGift?.id !== this.current.pendingGift?.id) {
      if (this.old.pendingGift) this.managed.add(this.old.pendingGift.productId);
      if (this.current.pendingGift) this.managed.add(this.current.pendingGift.productId);
    }
    for (const gift of additions(this.old.gifts, this.current.gifts)) this.managed.add(gift.productId);
  }

  private settings() {
    const old: Store | undefined = this.old.storefront,
      now: Store | undefined = this.current.storefront;
    if (!now) return;
    const { open, pickup, hidden, visible } = now,
      receiptNote = now.receiptNote ?? old?.receiptNote ?? '';
    if (
      old &&
      open === old.open &&
      pickup === old.pickup &&
      receiptNote === (old.receiptNote ?? '') &&
      visible?.length === old.visible?.length &&
      (!visible || visible.every((id, i) => id === old.visible?.[i])) &&
      hidden.length === old.hidden.length &&
      hidden.every((id, i) => id === old.hidden[i])
    )
      return;
    const version = old?.version ?? 0;
    this.send('settings', {
      version,
      open,
      pickup,
      hidden: [...hidden],
      ...(visible && { visible: [...visible] }),
      receiptNote,
    });
    this.updates.push(() => {
      now.version = version + 1;
    });
  }

  private counts() {
    const old = byId(this.old.stocktake),
      now = byId(this.current.stocktake);
    if (old.size && !now.size && ['Conteo físico', 'Conteo descartado'].includes(this.action)) {
      const apply = this.action === 'Conteo físico';
      this.send('counts', { action: apply ? 'apply' : 'discard' });
      if (apply) for (const { id, expected, qty } of old.values()) if (expected !== qty) this.moved(id);
      return;
    }
    for (const id of old.keys()) if (!now.has(id)) this.send('counts', { action: 'remove', id });
    const rows = [];
    for (const [id, line] of now) {
      const before = old.get(id);
      if (
        before &&
        before.qty === line.qty &&
        before.code === line.code &&
        before.expected === line.expected &&
        (before as Versioned).version === (line as Versioned).version
      )
        continue;
      const p = this.oldProducts.get(id);
      if (!p) throw Error('El producto del conteo no existe en la sucursal.');
      const v = version(p);
      rows.push({ id, qty: line.qty, version: v });
      this.updates.push(() => {
        (line as Versioned).version = v;
      });
    }
    for (let i = 0; i < rows.length; i += 500)
      this.send('counts', { action: 'save', lines: rows.slice(i, i + 500) });
  }

  private inventory() {
    const campaigns = byId(this.old.promotions);
    for (const promo of this.current.promotions ?? []) {
      const { id, productId, name, min, percent, start, end, active } = promo;
      const before = campaigns.get(id);
      if (
        before &&
        before.productId === productId &&
        before.name === name &&
        before.min === min &&
        before.percent === percent &&
        before.start === start &&
        before.end === end &&
        before.active === active
      )
        continue;
      this.send(
        'promotions',
        { ...(before ? { id } : {}), productId, name, min, percent, start, end, active },
        before ? undefined : id,
      );
    }
    const lots = byId(this.old.lots);
    for (const { id, productId, code, expiry, qty } of this.current.lots ?? [])
      if (!lots.has(id)) {
        this.send('lots', { productId, code, expiry, qty }, id);
        this.moved(productId);
      }
    for (const { productId: id, lot, qty, reason } of additions(this.old.waste, this.current.waste)) {
      const lotId = this.old.lots?.find((l) => l.productId === id && l.code === lot)?.id;
      if (!lotId && lot !== 'Sin lote') throw Error('No se encontró el lote de la merma.');
      this.send('stock', { id, action: 'waste', qty, reason, ...(lotId ? { lotId } : {}) });
      this.moved(id);
    }
    const changes = additions(this.old.changes, this.current.changes);
    for (const [id, p] of this.products) {
      const old = this.oldProducts.get(id);
      if (!this.managed.has(id)) {
        if (!old) {
          const { name, code, category, image, cost, price, min, stock } = p;
          this.send(
            'products',
            { name, code, category, image, cost, price, min, stock, ...unitField(p) },
            id,
          );
          if (stock) this.moved(id);
        } else {
          if (old.unit !== p.unit) throw Error('La unidad de venta no se puede cambiar.');
          let edit: PosCommand['body'] | undefined;
          for (const key of productFields) if (old[key] !== p[key]) (edit ??= {})[key] = p[key];
          if (!!old.archived !== !!p.archived) (edit ??= {}).archived = !!p.archived;
          if (edit) {
            this.send('products', { id, version: version(old), ...edit });
            this.moved(id);
          }
          const delta = p.stock - old.stock;
          if (delta) {
            const reason =
              changes.find((c) => c.name === p.name && c.qty === delta)?.reason ??
              (delta > 0 ? 'Entrada' : 'Salida');
            const count = reason === 'Conteo' || reason.startsWith('Conteo · ');
            this.send('stock', {
              id,
              action: delta > 0 ? 'in' : 'out',
              qty: Math.abs(delta),
              reason,
              ...(count ? { version: version(old) + (this.movements.get(id) ?? 0) } : {}),
            });
            this.moved(id);
          }
        }
      }
      const increments = this.movements.get(id) ?? 0;
      if (!old || increments) {
        const next = (old ? version(old) : 1) + increments;
        this.updates.push(() => {
          (p as Product & Versioned).version = next;
        });
      }
    }
  }

  approvals(previous: State, next: State) {
    const prior = byId(previous.requests);
    for (const { branch, id, ticket, box, status } of next.requests) {
      if (branch !== this.current.name) continue;
      const before = prior.get(id);
      if (!before) {
        const sale = this.sales.get(ticket);
        if (!sale) throw Error('No se encontró el ticket de la solicitud.');
        this.send('approvals', { action: 'request', box, ref: this.reference(sale) }, id);
      } else if (before.status !== status && (status === 'Aprobada' || status === 'Rechazada'))
        this.send('approvals', { id, action: status === 'Aprobada' ? 'approve' : 'reject' });
    }
  }

  collect() {
    this.tills();
    this.carts();
    this.tickets();
    this.layaways();
    this.operations();
    this.benefits();
    this.settings();
    this.counts();
    // Process raw stock changes last, after accounting for the aggregate actions.
    this.inventory();
  }
}

function diff(previous: State, next: State) {
  const old = new Map(previous.branches.map((b) => [remoteId(b), b]));
  const branches: BranchDiff[] = [];
  const event = next.audit.length > previous.audit.length ? next.audit[0] : undefined;
  for (const b of next.branches) {
    const id = remoteId(b);
    const before = old.get(id);
    if (id && before)
      branches.push(new BranchDiff(id, before, b, event?.branch === b.name ? event.action : ''));
  }
  for (const b of branches) b.transfer(branches);
  for (const b of branches) {
    b.approvals(previous, next);
    b.collect();
  }
  return branches;
}

// Read-only projection for previews and tests. The durable queue uses preparePos
// exactly once before saving the commands and their local register together.
export function posCommands(previous: State, next: State): PosCommand[] {
  return diff(previous, next).flatMap((b) => b.commands);
}

export function preparePos(previous: State, next: State, contribution?: Product): PosCommand[] {
  const branches = diff(previous, next);
  // The consent never enters product state. Attach it only to this new item's
  // durable command, even when other branches have the same local product ID.
  if (contribution && !contribution.unit && commercialCode(contribution.code)) {
    const branch = branches.find(b => b.products.get(contribution.id) === contribution);
    const create = branch?.commands.find(c =>
      c.path === 'products' && c.creates?.kind === 'products' && c.creates.local === contribution.id,
    );
    if (create) create.body['shareCatalog'] = true;
  }
  for (const b of branches) for (const apply of b.updates) apply();
  return branches.flatMap((b) => b.commands);
}
