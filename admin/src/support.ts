import { Component, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { stamp } from './format';

const categories = {
  access: 'Acceso',
  pos: 'Cobros y caja',
  stock: 'Inventario',
  store: 'Tienda en línea',
  plan: 'Suscripción',
  other: 'Otro',
};
const states = { open: 'Por atender', waiting: 'En espera del negocio', resolved: 'Resuelto' };
type Condition = keyof typeof states;
type Ticket = {
  id: string;
  tenant: string;
  branch: string;
  subject: string;
  category: keyof typeof categories;
  priority: string;
  state: Condition;
  version: number;
  updated: number;
  created: number;
};
type Message = {
  seq: number;
  sender: 'merchant' | 'support' | 'internal';
  message: string;
  state: Condition;
  at: number;
};
type Business = { tenant: string; branches: number; pending: number; last: number | null };
type Diagnosis = {
  tenant: string;
  staff: number;
  blocked: number;
  plan: string;
  until: number | null;
  at: number;
  more: boolean;
  branches: {
    id: string;
    name: string;
    published: boolean;
    tills: number;
    items: number;
    low: number;
    orders: number;
    lan: number | null;
    lastSale: number | null;
    payments: number;
    returns: number;
  }[];
  events: { at: number; action: string }[];
};
const events: Record<string, string> = {
  'session.open': 'Inicio de sesión',
  'session.close': 'Cierre de sesión',
  'pos/sales': 'Venta',
  'pos/tills': 'Movimiento de caja',
  'pos/products': 'Cambio de producto',
  'order.receive': 'Pedido recibido',
  'order.status': 'Cambio de pedido',
  'order.delivered': 'Entrega en tienda',
  'support.create': 'Caso abierto',
  'support.reply': 'Respuesta de cliente',
  'store.publish': 'Catálogo publicado',
  'subscription.activate': 'Plan activado',
  'subscription.cancel': 'Cambio a Esencial',
  'branch.create': 'Alta de sucursal',
  'branch.save': 'Cambio de sucursal',
  'settings.save': 'Cambio de configuración',
  'lan.open': 'Inicio de caja local',
  'lan.close': 'Fin de caja local',
  'password.reset': 'Recuperación de acceso',
};
@Component({
  selector: 'point-support',
  imports: [FormsModule],
  templateUrl: './support.html',
  styleUrl: './support.css',
})
export class Support {
  request = input.required<(path: string, body?: object) => Promise<any>>();
  global = input.required<boolean>();
  branches = input.required<{ id: string; name: string }[]>();
  categories = categories;
  topics = Object.entries(categories);
  stamp = stamp;
  eventName = (key: string) => events[key] ?? key;
  states = states;
  busy = signal(false);
  error = signal('');
  tickets = signal<Ticket[]>([]);
  active = signal<Ticket | null>(null);
  messages = signal<Message[]>([]);
  directory = signal<Business[]>([]);
  inspection = signal<Diagnosis | null>(null);
  filter = '';
  business = '';
  search = '';
  reason = '';
  mode: 'cases' | 'businesses' = 'cases';
  offset = 0;
  more = false;
  older = false;
  nextDirectory = false;
  composing = false;
  draft = { subject: '', category: 'pos', priority: 'normal', branch: '', message: '' };
  publicReply = '';
  privateNote = '';
  get answer() {
    return this.internal ? this.privateNote : this.publicReply;
  }
  set answer(text: string) {
    if (this.internal) this.privateNote = text;
    else this.publicReply = text;
  }
  internal = false;
  outcome: Condition = 'waiting';
  private attempt = { key: '', id: '' };
  private poll = 0;
  private destroyed = false;

  ngOnInit() {
    this.load();
    this.poll = window.setInterval(() => {
      if (
        !document.hidden &&
        !this.busy() &&
        !this.error() &&
        this.mode === 'cases' &&
        !this.composing &&
        !this.inspection()
      )
        this.load(this.offset);
    }, 45000);
  }
  ngOnDestroy() {
    clearInterval(this.poll);
    this.destroyed = true;
  }

  async run(fn: () => Promise<void>) {
    if (this.busy() || this.destroyed) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await fn();
    } catch (e) {
      this.error.set(
        e === 409
          ? 'El caso cambió. Actualiza la conversación y revisa tu respuesta antes de enviarla.'
          : e === 429
            ? 'Llegaste al límite de solicitudes. Espera un minuto o revisa tus casos abiertos.'
            : e === 400 || e === 422
              ? 'Revisa el texto y los campos. Evita incluir números de tarjeta o claves.'
              : e === 401 || e === 403
                ? 'El acceso no está disponible. Vuelve a entrar al panel.'
                : 'No se recibió confirmación. Revisa tu conexión y vuelve a intentarlo.',
      );
    } finally {
      this.busy.set(false);
    }
  }

  private async queue(offset: number) {
    const data = await this.request()('support/cases', {
      state: this.filter,
      tenant: this.business,
      offset,
    });
    this.tickets.set(data.rows);
    this.offset = offset;
    this.more = data.more;
  }
  load(offset = 0) {
    void this.run(() => this.queue(offset));
  }
  clear() {
    this.composing = false;
    this.active.set(null);
    this.inspection.set(null);
    this.messages.set([]);
    this.internal = false;
    this.publicReply = this.privateNote = '';
    this.outcome = 'waiting';
    this.error.set('');
    this.attempt = { key: '', id: '' };
  }
  select(mode: 'cases' | 'businesses', tenant = '') {
    this.clear();
    this.mode = mode;
    this.business = tenant;
    this.filter = '';
    this.reason = '';
    if (mode === 'cases') this.load();
    else this.find();
  }
  compose() {
    this.clear();
    this.composing = true;
    this.draft = {
      subject: '',
      category: 'pos',
      priority: 'normal',
      branch: this.branches()[0]?.id ?? '',
      message: '',
    };
  }
  private key(body: object) {
    const key = JSON.stringify(body);
    if (this.attempt.key !== key) this.attempt = { key, id: crypto.randomUUID() };
    return this.attempt.id;
  }
  create() {
    void this.run(async () => {
      const result = await this.request()('support/create', {
        ...this.draft,
        requestId: this.key(this.draft),
      });
      this.clear();
      this.filter = '';
      await this.queue(0);
      await this.thread(result.id);
    });
  }
  private async thread(id: string, before = 0) {
    const result = await this.request()('support/thread', { id, before });
    if (!before) {
      this.active.set(result.case);
      this.messages.set(result.messages);
    } else this.messages.update((rows) => [...result.messages, ...rows]);
    this.older = result.more;
  }
  open(item: Ticket) {
    if (this.active()?.id !== item.id) this.clear();
    this.inspection.set(null);
    void this.run(() => this.thread(item.id));
  }
  previous(item: Ticket) {
    void this.run(() => this.thread(item.id, this.messages()[0].seq));
  }
  reply(item: Ticket) {
    void this.run(async () => {
      const payload = {
        id: item.id,
        version: item.version,
        message: this.answer,
        internal: this.internal,
        state: this.internal ? item.state : this.global() ? this.outcome : 'open',
      };
      await this.request()('support/reply', { ...payload, requestId: this.key(payload) });
      this.answer = '';
      this.internal = false;
      this.outcome = 'waiting';
      this.attempt = { key: '', id: '' };
      await this.thread(item.id);
      await this.queue(0);
    });
  }
  find(after = '') {
    void this.run(async () => {
      const result = await this.request()('support/businesses', { search: this.search, after });
      this.directory.update((rows) => (after ? [...rows, ...result.rows] : result.rows));
      this.nextDirectory = result.more;
    });
  }
  inspect(tenant: string, after = '') {
    void this.run(async () => {
      const result: Diagnosis = await this.request()('support/inspect', {
        tenant,
        reason: this.active() ? 'incident' : this.reason,
        after,
      });
      if (after) result.branches = [...(this.inspection()?.branches ?? []), ...result.branches];
      this.inspection.set(result);
    });
  }
}
