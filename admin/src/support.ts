import { Component, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { stamp, normalize } from './format';
import { guides, topics, type Topic } from './support-guides';

const states = { open: 'Por atender', waiting: 'En espera de respuesta', resolved: 'Resuelto' };
const walletGuides = {
  wallet: {
    name: 'Comprobantes de compra',
    title: 'No encuentro un comprobante',
    help: 'Abre Tickets y quita los filtros. Comprueba que usaste tu QR al pagar y que iniciaste sesión con la misma cuenta. Si la tienda estuvo sin conexión, espera a que sincronice la venta.',
    ask: 'Indica la fecha aproximada y qué ves al consultar tus comprobantes. Omite el ticket y los datos de pago.',
  },
  orders: {
    name: 'Pedidos y recogida',
    title: 'No encuentro el estado de un pedido',
    help: 'Vuelve al enlace donde hiciste el pedido para consultar el seguimiento. Antes de ir a la tienda, espera a que se indique que puedes recogerlo.',
    ask: 'Indica el estado que aparece y en qué paso necesitas ayuda. No compartas el enlace ni el código de recogida.',
  },
  benefits: {
    name: 'Puntos y garantías',
    title: 'Mis puntos o mi garantía no coinciden',
    help: 'Revisa el comprobante de la compra, los canjes y las devoluciones. Los puntos se acumulan por negocio. La cobertura depende de las condiciones que tenía la compra.',
    ask: 'Describe la diferencia y la fecha aproximada de la compra. No adjuntes el comprobante.',
  },
  access: {
    name: 'Acceso y seguridad',
    title: 'Necesito ayuda con mi cuenta',
    help: 'En Cuenta, revisa tus opciones de acceso. Para recuperar el acceso utiliza la opción de recuperación al iniciar sesión. El equipo de soporte nunca necesita tu PIN ni tus códigos.',
    ask: 'Explica si necesitas ayuda para entrar, verificar o recuperar tu cuenta sin incluir datos personales.',
  },
  other: {
    name: 'Otro',
    title: 'Tengo otra duda sobre Wallet',
    help: 'Revisa tu conexión y vuelve a abrir Wallet. Si el problema continúa, describe en qué pantalla sucede y qué esperabas ver.',
    ask: 'Describe el paso en el que necesitas ayuda.',
  },
};
const buyerTopics = Object.keys(walletGuides) as Topic[];
const buyerGuides = { ...guides, ...walletGuides };
const channels = { all: 'Todos', merchant: 'Comercios', wallet: 'Wallet' };
type Channel = keyof typeof channels;
const queues = {
  open: 'Por atender',
  unassigned: 'Sin asignar',
  mine: 'A mi cargo',
  escalated: 'Escalados',
  overdue: 'Primera respuesta vencida',
};
const routing = {
  unassigned: 'Sin asignar',
  mine: 'A mi cargo',
  assigned: 'Asignado a otro operador',
  escalated: 'Escalado',
};
type Condition = keyof typeof states;
type Queue = keyof typeof queues;
type Ticket = {
  channel: Exclude<Channel, 'all'>;
  unread?: boolean;
  id: string;
  tenant: string;
  branch: string;
  branchId: string;
  subject: string;
  category: Topic;
  priority: string;
  state: Condition;
  version: number;
  updated: number;
  created: number;
  due: number;
  firstReply: number | null;
  overdue: boolean;
  routing?: { status: keyof typeof routing; revision: number; at: number | null };
};
type Message = {
  seq: number;
  sender: 'merchant' | 'wallet' | 'support' | 'internal';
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
  superAdmin = input(false);
  branches = input.required<{ id: string; name: string }[]>();
  wallet = input(false);
  employee = input(false);
  topic = input('');
  unreadChange = output<number>();
  creationDisabled = signal(false);
  channels = channels;
  channelNames = Object.keys(channels) as Channel[];
  channel: Channel = 'all';
  get topics() {
    return this.wallet() || this.channel === 'wallet' ? buyerTopics : topics;
  }
  get guides() {
    return this.wallet() || this.channel === 'wallet' ? buyerGuides : guides;
  }
  guide(item: Ticket) {
    const wallet: Partial<typeof guides> = walletGuides;
    return (item.channel === 'wallet' && wallet[item.category]) || guides[item.category];
  }
  age(item: Ticket) {
    const minutes = Math.max(0, Math.floor((Date.now() - item.created) / 60000));
    return minutes < 1
      ? 'Ahora'
      : minutes < 60
        ? 'Hace ' + minutes + ' min'
        : minutes < 1440
          ? 'Hace ' + Math.floor(minutes / 60) + ' h'
          : 'Hace ' + Math.floor(minutes / 1440) + ' d';
  }
  queues = queues;
  queueNames = Object.keys(queues) as Queue[];
  routing = routing;
  counts = signal<Record<Queue, number> | null>(null);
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
  category = '';
  priority = '';
  query = '';
  guideSearch = '';
  reading = false;
  business = '';
  search = '';
  reason = '';
  mode: 'cases' | 'businesses' = 'cases';
  offset = 0;
  more = false;
  older = false;
  nextDirectory = false;
  composing = false;
  draft = { subject: '', category: 'pos' as Topic, priority: 'normal', branch: '', message: '' };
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
  private saved = false;

  get matches() {
    const terms = normalize(this.guideSearch.trim()).split(/\s+/);
    return this.topics.filter((topic) => {
      const { name, title, help } = this.guides[topic];
      const text = normalize([name, title, help].join(' '));
      return terms.every((term) => text.includes(term));
    });
  }

  ngOnInit() {
    const topic = this.topics.find((value) => value === this.topic());
    if (!this.global() && topic && !this.wallet()) this.compose(topic);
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
    this.saved = false;
    this.error.set('');
    try {
      await fn();
    } catch (e) {
      if (this.saved) {
        this.error.set('El cambio se guardó. Actualiza la lista o la conversación para verlo.');
        return;
      }
      this.error.set(
        e === 409
          ? 'El caso cambió. Actualiza la conversación y revisa tu respuesta antes de enviarla.'
          : e === 429
            ? 'Llegaste al límite de solicitudes. Espera un minuto o revisa tus casos abiertos.'
            : e === 400 || e === 422
              ? 'Revisa el texto y los campos. Evita incluir números de tarjeta o claves.'
              : e === 401 || e === 403
                ? 'El acceso no está disponible. Vuelve a iniciar sesión.'
                : 'No se recibió confirmación. Revisa tu conexión y vuelve a intentarlo.',
      );
    } finally {
      this.busy.set(false);
    }
  }

  private async queue(offset: number) {
    const data = await this.request()('support/cases', {
      ...(this.global() && this.channel !== 'all' ? { channel: this.channel } : {}),
      state: this.filter,
      tenant: this.business,
      category: this.category,
      priority: this.priority,
      search: this.query.trim(),
      offset,
    });
    if (this.destroyed) return;
    this.tickets.set(data.rows);
    this.creationDisabled.set(data.creationDisabled === true);
    if (!this.global()) this.unreadChange.emit(data.unread);
    this.counts.set(data.counts ?? null);
    this.offset = offset;
    this.more = data.more;
  }
  load(offset = 0) {
    void this.run(() => this.queue(offset));
  }
  resetFilters(state = '') {
    this.category = this.priority = this.query = '';
    this.filter = state;
  }
  focusQueue(state = '') {
    this.resetFilters(state);
    this.load();
  }
  clear() {
    this.composing = false;
    this.reading = false;
    this.active.set(null);
    this.inspection.set(null);
    this.messages.set([]);
    this.internal = false;
    this.publicReply = this.privateNote = '';
    this.outcome = 'waiting';
    this.error.set('');
    this.attempt = { key: '', id: '' };
  }
  chooseChannel(channel: Channel) {
    if (this.busy()) return;
    this.clear();
    this.channel = channel;
    this.business = '';
    this.tickets.set([]);
    this.counts.set(null);
    this.focusQueue();
  }
  select(mode: 'cases' | 'businesses', tenant = '') {
    this.clear();
    this.mode = mode;
    this.business = tenant;
    this.channel = tenant ? 'merchant' : 'all';
    this.resetFilters();
    this.counts.set(null);
    this.reason = '';
    if (mode === 'cases') this.load();
    else this.find();
  }
  readGuides() {
    this.clear();
    this.reading = true;
  }
  compose(topic?: Topic) {
    this.clear();
    this.composing = true;
    this.draft = {
      subject: topic ? this.guides[topic].title : '',
      category: topic ?? (this.wallet() ? 'wallet' : 'pos'),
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
      this.saved = true;
      this.clear();
      this.resetFilters();
      await this.queue(0);
      await this.thread(result.id);
    });
  }
  private async thread(id: string, before = 0) {
    const result = await this.request()('support/thread', { id, before });
    if (!before) {
      if (this.destroyed) return;
      if (!this.global()) {
        this.unreadChange.emit(result.unread);
        this.tickets.update((rows) => rows.map((item) => (item.id === id ? result.case : item)));
      }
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
  triage(item: Ticket, action: 'claim' | 'release' | 'escalate') {
    if (!this.global() || !item.routing) return;
    const payload = {
      id: item.id,
      channel: item.channel,
      version: item.version,
      revision: item.routing.revision,
      action,
    };
    void this.run(async () => {
      await this.request()('support/triage', { ...payload, requestId: this.key(payload) });
      this.saved = true;
      await this.thread(item.id);
      await this.queue(this.offset);
    });
  }
  previous(item: Ticket) {
    void this.run(() => this.thread(item.id, this.messages()[0].seq));
  }
  reply(item: Ticket) {
    void this.run(async () => {
      const payload = {
        id: item.id,
        channel: item.channel,
        version: item.version,
        message: this.answer,
        internal: this.internal,
        state: this.internal ? item.state : this.global() ? this.outcome : 'open',
      };
      await this.request()('support/reply', { ...payload, requestId: this.key(payload) });
      this.saved = true;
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
