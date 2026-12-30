import { Support } from '../../admin/src/support';
import { SupportNotices } from './support-notices';
import { TerminalTransition, unfinishedWork } from './terminal-transition';
import { DesktopUpdate } from './desktop-update';
import { guides, topics, type Topic } from '../../admin/src/support-guides';
import { topicFor } from './context-help';
import { displayQty, fromBase, toBase, lineAmount, perUnit, sameBarcode, unitField } from './units';
import { generateBarcode } from './barcode-generator';
import { release } from '../connection';
import { setPageTitle } from '../build-profile';
import { ThemeButton, ThemePreference } from '../theme-button';
import { Lan, type LanContext } from './lan';
import { Subscription, type Membership } from './subscription';
import { Inventory } from './inventory';
import { InventoryCategory } from './inventory-category';
import { resolveCategory, suggestCategory } from './inventory-categories';
import { saleCatalog } from './sale-catalog';
import { Stocktake } from './stocktake';
import { HttpFailure, RegisterSync, remoteId, rustRegister } from './pos-sync';
import {Security} from '../security';
import {BusinessProfile} from './business-profile';
import { PointAccess } from './point-access';
import {
  type Quote,
  createQuote,
  review,
  saleItems,
  sameBasket,
  statusOf,
  toggleFavorite,
} from './quotes-model';
import { saveDocument } from './save-document';
import {
  allowed,
  approvalFor,
  available,
  dateKey,
  logEvent,
  offer,
  operator,
  priced,
  requestApproval,
  savings,
  untracked,
} from './phase3';
import { Management } from './management';
import { expiredReservation, reserve, settle, type Layaway } from './layaways';
import {
  afterNextRender,
  effect,
  Injector,
  Component,
  ElementRef,
  HostListener,
  viewChild,
  ViewChild,
  ChangeDetectorRef,
  inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { isTauri } from '@tauri-apps/api/core';
import { Growth } from './growth';
import { Benefits } from './benefits';
import { coverage } from './benefits-model';
import { PhoneReader, ScanResult, TicketEdit } from './phone-reader';
import { isWalletCode, type WalletLink } from '../../wallet/src/types';
import { enqueue, flush, pending, resolveWallet, signupUrl, walletSignup } from './wallet-bridge';
import { PaymentPanel } from './payment-panel';
import { isPendingTerminal, PaymentDraft, terminalReply, type PendingTerminal } from './payment-draft';
import {
  basket, cartKey, checkpoint, restoreCarts, saveScan, type RegisterState, type TerminalIntent,
} from './register-recovery';
import { Operations } from './operations';
import { Icon } from './icon';
import { Dashboard } from './dashboard';
import { ReturnPanel } from './return-panel';
import { ReturnScan } from './return-scan';
import { posterImage, printPoster } from './poster';
import { TicketShare } from './ticket-share';
import {
  installationId,
  readRegister,
  hold,
  inspectHold,
  Paused,
  paymentsOf,
  netPayments,
  phoneKey,
  isReceiptCode,
  remaining,
  credited,
  saleStatus,
  assignReference,
  Refund,
  Product,
  Line,
  Sale,
  Till,
  sampleSales,
  methods,
  checkout,
  change,
  refund,
  exchange,
  settlement,
  amount,
  money,
  branch,
  normalized,
  cents,
  overview,
  day,
} from './model';

const KEY = 'point.demo.1';
const pages = [
  ['inicio', 'Resumen', 'layout-dashboard', 'Operación'],
  ['vender', 'Punto de venta', 'shopping-cart'],
  ['ventas', 'Historial de ventas', 'receipt-text'],
  ['cotizaciones', 'Cotizaciones', 'quote'],
  ['pedidos', 'Pedidos', 'pickup'],
  ['apartados', 'Apartados', 'clock-3'],
  ['facturas', 'Facturación', 'document'],
  ['cajas', 'Cajas', 'wallet'],
  ['inventario', 'Inventario', 'package', 'Productos'],
  ['conteo', 'Conteo físico', 'count'],
  ['etiquetas', 'Etiquetas de barras', 'barcode'],
  ['lotes', 'Lotes y mermas', 'calendar-range'],
  ['promociones', 'Promociones', 'discount'],
  ['compras', 'Compras', 'shopping-bag'],
  ['reabastecimiento', 'Reabastecimiento', 'supply'],
  ['movimientos', 'Movimientos', 'arrow-left-right'],
  ['tienda', 'Tienda en línea', 'online', 'Canales y beneficios'],
  ['recompensas', 'Recompensas', 'gift'],
  ['garantias', 'Garantías', 'shield'],
  ['asistente', 'Asistente IA', 'assistant', 'Negocio'],
  ['finanzas', 'Finanzas', 'chart-no-axes-combined'],
  ['conciliacion', 'Conciliación', 'calculator'],
  ['sucursales', 'Sucursales', 'store'],
  ['propietario', 'Mi negocio', 'owner'],
  ['equipo', 'Equipo', 'users'],
  ['auditoria', 'Auditoría', 'audit'],
  ['ajustes', 'Configuración', 'settings'],
];
const blank = (): Product => ({
  id: 0,
  name: '',
  category: '',
  code: '',
  price: 0,
  cost: 0,
  min: 5,
  stock: 0,
  image: '',
});
@Component({
  selector: 'point-app',
  templateUrl: './app.html',
  styleUrl: './portal.css',
  imports: [
    PointAccess,
    Support,
    Security,
    BusinessProfile,
    Subscription,
    Lan,
    ThemeButton,
    DesktopUpdate,
    CommonModule,
    FormsModule,
    Icon,
    Dashboard,
    Operations,
    Growth,
    Benefits,
    Inventory,
    InventoryCategory,
    Stocktake,
    Management,
    PaymentPanel,
    PhoneReader,
    TicketShare,
    ReturnPanel,
    ReturnScan,
  ],
})
export class App {
  @ViewChild('dialog') dialog!: ElementRef<HTMLDialogElement>;
  @ViewChild('ticketLines') ticketLines?: ElementRef<HTMLElement>;
  @ViewChild('scanner') scanner?: ElementRef<HTMLInputElement>;
  private readonly injector = inject(Injector);
  cd = inject(ChangeDetectorRef);
  readonly release = release;
  readonly desktop = isTauri();
  readonly updater = viewChild(DesktopUpdate);
  readonly updateBlocked = () => {
    if (!navigator.onLine) return 'Conéctate a internet para descargar la actualización.';
    if (
      this.modal ||
      this.payment.stage === 'waiting' ||
      this.payment.checkingTerminal ||
      this.payment.pending ||
      this.payment.order
    )
      return 'Termina la operación y confirma los cobros pendientes antes de actualizar.';
    if (this.walletBusy || this.wallet)
      return 'Termina la venta o desvincula la Wallet antes de actualizar.';
    if (this.hasCart || this.choosing) return 'Termina o pausa las ventas antes de actualizar.';
    // Other modules may have open forms or unsaved edits outside dialogs.
    const safePages = [
      '',
      'inicio',
      'vender',
      'ventas',
      'cajas',
      'sucursales',
      'movimientos',
      'cotizaciones',
      'apartados',
    ];
    if (!safePages.includes(this.page))
      return 'Guarda los cambios y vuelve a Punto de venta para actualizar.';
    if (
      this.storageError ||
      this.lan ||
      this.transition.busy() ||
      (this.pos?.connected && (!this.pos.isCurrent || this.pos.busy || this.pos.issue))
    )
      return 'Revisa la sincronización de la caja antes de actualizar.';
    return unfinishedWork(localStorage);
  };

  constructor() {
    if (this.desktop) {
      const theme = inject(ThemePreference);
      effect(() => {
        const mode = theme.dark() ? 'dark' : 'light';
        void import('@tauri-apps/api/window')
          .then(({ getCurrentWindow }) => getCurrentWindow().setTheme(mode))
          .catch((error) => console.warn('No se pudo cambiar el tema de la ventana', error));
      });
    }
  }

  private cartVersion = 0;
  choosing = false;
  picked = new Set<number>();
  readonly captureCode = (code: string): ScanResult => {
    if (!['Nuevo producto', 'Editar producto'].includes(this.modal))
      return { ok: false, message: 'El formulario ya se cerró.' };
    const other = this.matchCode(this.shop.products, code);
    if (other && other.id !== this.product.id) {
      this.error = 'Código ya registrado en ' + other.name;
      this.cd.markForCheck();
      return { ok: false, inventory: true, message: this.error };
    }
    this.product.code = code;
    this.error = '';
    this.cd.markForCheck();
    return { ok: true, inventory: true, message: 'Código capturado · ' + code };
  };
  readonly editFromPhone = (request: TicketEdit): ScanResult => {
    if (this.updater()?.installing()) return { ok: false, message: 'Actualizando Cobrario.' };
    if (
      this.page !== 'vender' ||
      this.modal ||
      this.drawer ||
      this.choosing ||
      !this.box.open ||
      this.ticketLocked
    )
      return { ok: false, message: 'La caja está ocupada. Vuelve a intentarlo.' };
    if (this.cart.some((l) => l.unit))
      return { ok: false, message: 'Este ticket incluye granel. Edita las cantidades en la caja.' };
    if (request.type === 'ticket')
      return {
        ok: true,
        message: 'Ticket actual',
        lines: this.cart.map(({ id, name, price, qty }) => ({ id, name, price, qty })),
        version: this.cartVersion,
        total: money(this.total),
      };
    const invalid = {
      ok: false,
      message: 'El ticket cambió. Revisa los productos y vuelve a intentarlo.',
    };
    if (
      request.version !== this.cartVersion ||
      !Array.isArray(request.items) ||
      !request.items.length ||
      request.items.length > this.cart.length
    )
      return invalid;
    const changes = new Map<number, number>();
    for (const pair of request.items) {
      if (!Array.isArray(pair) || pair.length !== 2) return invalid;
      const [id, n] = pair;
      const l = this.cart.find((l) => l.id === id);
      if (!l || changes.has(id) || !Number.isSafeInteger(n) || n < 1 || n > l.qty) return invalid;
      changes.set(id, n);
    }
    this.subtract(changes);
    this.cd.markForCheck();
    return { ok: true, message: 'Ticket actualizado', total: money(this.total), quantity: this.units };
  };
  @ViewChild(Inventory) inventory?: Inventory;
  @ViewChild(ReturnPanel) panel?: ReturnPanel;
  settlement = settlement;
  absolute = Math.abs;
  replacement(id: number) {
    const s = this.history.find((t) => t.id === id);
    if (s) this.ticket(s);
  }
  readonly fromPhone = (code: string): ScanResult | Promise<ScanResult> => {
    if (this.updater()?.installing()) return { ok: false, message: 'Actualizando Cobrario.' };
    if (
      isWalletCode(code) &&
      this.page === 'vender' &&
      this.box.open &&
      !this.drawer &&
      !this.choosing &&
      ['', 'Cobrario Wallet', 'Cobrar venta'].includes(this.modal) &&
      (this.modal !== 'Cobrar venta' || this.payment.stage === 'edit')
    )
      return this.findWallet(code);
    if (this.modal === 'Devolución' && this.box.open && !this.success && this.panel?.scanning) {
      const result = this.panel.addCode(code);
      this.cd.markForCheck();
      return result;
    }
    if (
      this.modal === 'Escanear ticket' &&
      this.page === 'vender' &&
      this.box.open &&
      isReceiptCode(code)
    ) {
      return this.lookupReturn(code);
    }
    if (this.modal || this.drawer || this.choosing || this.page !== 'vender' || !this.box.open)
      return {
        ok: false,
        message: 'La caja está ocupada o cerrada. Vuelve a escanear cuando esté disponible.',
      };
    if (isReceiptCode(code)) return this.lookupReturn(code);
    const p = this.lookupCode(code);
    if (!p) return { ok: false, message: 'Código no registrado en esta sucursal' };
    if (!this.add(p)) return { ok: false, message: 'Sin stock suficiente para ' + p.name };
    this.query = this.category = '';
    this.cd.markForCheck();
    if (p.unit) return { ok: true, message: 'Indica la cantidad de ' + p.name + ' en la caja.' };
    return {
      ok: true,
      message: p.name,
      quantity: this.cart.find((l) => l.id === p.id)!.qty,
      total: money(this.total),
    };
  };
  get me() {
    return operator(this.state);
  }
  get initials() {
    return this.me.name
      .split(' ')
      .slice(0, 2)
      .map((n) => n[0])
      .join('')
      .toUpperCase();
  }
  get pages() {
    return pages.filter((p) => this.can(p[0]));
  }
  readonly guides = guides;
  readonly topics = topics;
  helpTopic: Topic = 'pos';
  showHelp() {
    this.drawer = false;
    this.helpTopic = topicFor(this.page);
    this.open('Ayuda y soporte');
  }
  readonly notices = new SupportNotices();
  readonly transition = new TerminalTransition();
  @HostListener('window:storage', ['$event'])
  terminalMoved(event: StorageEvent) {
    this.transition.onStorage(event);
  }
  readonly activeWork = () => this.hasCart || this.storageError || !!this.lan;
  resumeLegacy() {
    this.transition.resumeHere();
    this.route();
    this.refreshNotices();
  }
  caseTopic = '';
  caseBranches: { id: string; name: string }[] = [];
  get hasCart() {
    return (
      !!this.terminal ||
      this.walletBusy ||
      !!this.wallet ||
      Object.values(this.carts).some((cart) => cart.length)
    );
  }
  readonly accountRequest = async (path: string, body?: object) => {
    if (!this.pos?.connected) throw 401;
    try {
      return await this.pos.call(path, body);
    } catch (err) {
      if (err instanceof HttpFailure) {
        if (err.status === 401 && path.startsWith('support/')) void this.pos.sync();
        throw err.status;
      }
      throw err;
    }
  };
  showCases(topic = '') {
    if (!this.pos?.connected || this.transition.moved()) return;
    const branches =
      this.pos.scope?.role === 'owner'
        ? [this.shop, ...this.state.branches.filter((b) => b !== this.shop)]
        : [this.shop];
    this.caseBranches = branches.map((b) => ({ id: remoteId(b), name: b.name }));
    this.caseTopic = topic;
    this.open('Casos de soporte');
  }
  @HostListener('window:focus')
  @HostListener('window:online')
  refreshNotices() {
    if (this.pos?.connected && this.modal !== 'Casos de soporte' && !this.transition.moved())
      void this.notices.refresh(this.accountRequest);
  }
  readonly shortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
  get moduleResults() {
    const aliases: Record<string, string> = {
      cotizaciones: 'presupuestos cotizar pdf',
      conteo: 'inventario contar escaneo ajuste',
      etiquetas: 'imprimir precios codigo',
      inventario: 'granel peso kilogramo litro producto sin codigo',
      ayuda: 'asistencia guia casos problemas',
      propietario: 'modo propietario sucursales comparativas autorizaciones',
      vender: 'venta rapida favoritos',
      pedidos: 'whatsapp mensajes entrega recoger',
      tienda: 'catalogo en linea compartir enlace',
      reabastecimiento: 'pronostico prediccion stock proveedor surtir',
      garantias: 'cobertura reclamos',
      recompensas: 'wallet puntos regalo canje',
      asistente: 'preguntar chat inteligencia artificial',
      ventas: 'tickets devoluciones cambios',
      lotes: 'caducidad vencimiento merma',
      facturas: 'facturacion',
      finanzas: 'gastos utilidad rentabilidad',
      equipo: 'permisos empleados',
    };
    const q = normalized(this.name);
    return [...this.pages, ['ayuda', 'Ayuda y soporte', 'help']].filter(([id, name]) =>
      normalized(name + ' ' + id + ' ' + (aliases[id] ?? '')).includes(q),
    );
  }
  openModule(id: string) {
    if (id === 'ayuda') return this.showHelp();
    if (id === this.page) this.close();
    else this.go(id);
  }
  can(page: string) {
    return !(release && page === 'facturas') && allowed(this.me.role, page);
  }
  get pendingRequests() {
    return this.state.requests.filter((r) => r.status === 'Pendiente').length;
  }
  get pendingOrders() {
    return (
      this.shop.customerOrders?.filter((o) => o.status !== 'Cancelado' && o.status !== 'Entregado')
        .length ?? 0
    );
  }
  get pendingClaims() {
    return this.shop.claims?.filter((c) => c.status === 'En revisión').length ?? 0;
  }
  coverage = coverage;
  warrantyTicket?: number;
  warranty(s: Sale) {
    this.go('garantias');
    this.warrantyTicket = s.id;
  }
  orderPaid(s: Sale) {
    if (this.storageError || !this.shop.sales.includes(s)) return;
    this.sendToWallet(s);
    this.ticket(s);
  }
  rewardPoints(s: Sale) {
    return s.wallet && s.rewardStep ? Math.floor((s.total - credited(s)) / s.rewardStep) : 0;
  }
  get expiring() {
    const soon = dateKey(new Date(day(7)));
    return (this.shop.lots ?? []).filter((l) => l.qty > 0 && l.expiry <= soon);
  }
  get alerts() {
    return this.low.length + this.expiring.length + (this.can('propietario') ? this.pendingRequests : 0);
  }
  invoiceTicket?: number;
  invoice(s: Sale) {
    this.go('facturas');
    this.invoiceTicket = s.id;
  }
  switchUser(id: number) {
    if (this.pos) return;
    const target = this.state.team.find((e) => e.active && e.id === id);
    if (!target || id === this.me.id) return;
    const openCart = Object.entries(this.carts).find(([, lines]) => lines.length);
    if (openCart) {
      const [branch, till] = openCart[0].split('-').map(Number);
      const b = this.state.branches[branch];
      const message =
        'Pausa o termina la venta de ' +
        b.name +
        ' · ' +
        b.boxes[till].name +
        ' antes de cambiar de operador.';
      if (this.modal) this.error = message;
      else this.toast(message);
      return;
    }
    if (!this.registerCurrent()) {
      this.error = 'Actualiza la página antes de cambiar de operador.';
      return;
    }
    logEvent(this.state, 'Cambio de operador', target.name + ' · ' + target.role);
    this.state.operator = id;
    if (!this.commit()) return;
    this.go(
      target.role === 'Cajero' ? 'vender' : target.role === 'Propietario' ? 'propietario' : 'inicio',
    );
    this.toast(target.name + ' · ' + target.role);
  }
  approvalFor = approvalFor;
  available = available;
  priced = priced;
  displayQty = displayQty;
  lineAmount = lineAmount;
  perUnit = perUnit;
  fromBase = fromBase;
  get unitCount() {
    if (this.cart.some((l) => l.unit))
      return this.cart.length + (this.cart.length === 1 ? ' producto' : ' productos');
    return this.units + (this.units === 1 ? ' ud.' : ' uds.');
  }
  offer = offer;
  savings = savings;
  cents = cents;
  dateKey = dateKey;
  expiredReservation = expiredReservation;
  untracked = untracked;
  get canRefund() {
    return (
      this.me.role !== 'Cajero' ||
      (!!this.selected && approvalFor(this.state, this.selected.id)?.status === 'Aprobada')
    );
  }
  requestRefund() {
    if (!this.selected || !this.registerCurrent()) {
      this.error = 'Actualiza la caja para solicitar autorización.';
      return;
    }
    try {
      requestApproval(this.state, this.selected.id);
      this.commit();
    } catch (e) {
      this.error = (e as Error).message;
    }
  }
  get activeReservations() {
    return (this.shop.layaways ?? []).filter((r) => r.status === 'Activo');
  }
  get outstanding() {
    return this.activeReservations.reduce((v, r) => v + r.total - r.paid, 0);
  }
  get reservations() {
    const q = normalized(this.query);
    return (this.shop.layaways ?? []).filter(
      (r) =>
        (!this.reservationStatus || r.status === this.reservationStatus) &&
        normalized('A' + r.id + ' ' + r.lines.map((l) => l.name).join(' ')).includes(q),
    );
  }
  reservationStatus = 'Activo';
  reservation?: Layaway;
  deposit: number | null = null;
  due = '';
  newReservation() {
    if (!this.box.open || this.walletBusy) {
      this.toast(this.walletBusy ? 'Buscando Cobrario Wallet…' : 'Abre la caja antes de apartar.');
      return;
    }
    this.priceCart();
    this.due = dateKey(new Date(day(7)));
    this.deposit = null;
    this.open('Nuevo apartado');
  }
  showReservation(r: Layaway) {
    this.deposit = null;
    this.reservation = r;
    this.open('Apartado A' + r.id);
  }
  private createReservation() {
    if (!this.registerCurrent()) throw Error('Actualiza la caja antes de apartar.');
    const r = reserve(this.shop, this.box, this.cart, this.due, cents(this.deposit ?? 0), this.wallet);
    logEvent(
      this.state,
      'Apartado',
      'A' + r.id + ' · Anticipo ' + money(r.paid) + ' de ' + money(r.total),
    );
    if (!this.commit([])) throw Error('No se guardó el apartado.');
    this.cart.length = 0;
    this.cartVersion++;
    this.cartOpen = false;
    this.resetBuyer();
    this.reservationStatus = 'Activo';
    this.showReservation(r);
  }
  private collect(cancel: boolean) {
    if (!this.registerCurrent() || !this.reservation)
      throw Error('Actualiza los apartados antes de continuar.');
    if (cancel && this.me.role === 'Cajero') throw Error('Se requiere un encargado para cancelar.');
    const r = this.reservation;
    const value = cancel ? r.paid : cents(this.deposit ?? 0);
    const sale = settle(this.shop, this.box, r, value, cancel);
    logEvent(
      this.state,
      cancel ? 'Cancelación de apartado' : sale ? 'Apartado liquidado' : 'Abono',
      'A' + r.id + ' · ' + money(value) + (sale ? ' · Ticket #' + sale.id : ''),
    );
    if (!this.commit()) throw Error('No se guardó el movimiento.');
    if (sale) {
      this.sendToWallet(sale);
      this.ticket(sale);
    } else {
      this.close();
      this.toast(
        cancel
          ? 'Apartado cancelado · ' + money(value) + ' devueltos'
          : 'Abono registrado · Saldo ' + money(r.total - r.paid),
      );
    }
  }
  money = money;
  methods = methods;
  today = new Date();
  state: RegisterState = readRegister(rustRegister ? null : localStorage.getItem(KEY));
  private resumedPause?: number;
  private wasConnected = false;
  readonly pos = rustRegister
    ? new RegisterSync(
        () => {
          if (this.wasConnected && !this.pos?.connected) {
            this.wasConnected = false;
            this.notices.set(0);
            this.caseBranches = [];
            this.lan = undefined;
            history.replaceState(null, '', '#login');
            this.dialog?.nativeElement.close();
            this.page = this.modal = this.savedSnapshot = this.notice = '';
            this.carts = {};
            this.terminal = undefined;
            this.recovered = this.scanError = '';
            this.payment = new PaymentDraft(0);
            this.resetBuyer();
            this.selected = undefined;
            this.history = [];
            this.catalogIndex = undefined;
            this.state = readRegister(null);
          }
          this.cd.markForCheck();
        },
        (state) => {
          this.state = state;
          this.fixtures = [];
          this.history = [...this.shop.sales];
          this.savedSnapshot = JSON.stringify(state);
          this.storageError = false;
          this.refresh(this.days);
          if (!this.wasConnected) {
            this.restoreWork();
            this.wasConnected = true;
            this.route();
            this.refreshNotices();
          }
          this.cd.markForCheck();
        },
        () =>
          (this.modal === 'Cambiar a App' || (!this.modal && !document.querySelector('dialog[open]'))) &&
          !this.hasCart,
        (id, token) => {
          if (id === this.resumedPause && !this.wallet && this.cart.length) {
            this.wallet = { token };
            this.resumedPause = undefined;
          }
        },
      )
    : undefined;
  lan?: LanContext;
  startLocal() {
    const scope = this.pos?.scope;
    if (!this.desktop || !scope || scope.role !== 'owner') return;
    if (this.walletBusy || this.wallet || Object.values(this.carts).some((c) => c.length)) {
      this.toast('Pausa o termina tus carritos antes de vincular una caja.');
      return;
    }
    this.lan = {
      tenant: scope.tenant,
      user: scope.user,
      branch: remoteId(this.shop),
      branchName: this.shop.name,
      box: this.box.name,
      open: this.box.open,
    };
  }
  exitLocal() {
    this.lan = undefined;
    void this.pos?.sync(true);
  }
  signOut() {
    if (Object.values(this.carts).some((cart) => cart.length)) {
      this.error = 'Pausa o termina tus carritos antes de salir.';
      return;
    }
    void this.pos?.logout();
  }
  async resolveConflict() {
    if (!this.pos || !this.pos.conflict) return;
    if (this.terminal) {
      this.error =
        'Hay un cobro sin confirmar. Guarda una copia y contacta a soporte antes de descartar cambios.';
      return;
    }
    if (
      !confirm(
        'Se quitarán todos los cambios pendientes y carritos de esta cuenta en este dispositivo, incluidos los cobros sin confirmar. Guarda una copia y revisa los tickets antes de continuar. ¿Recargar la copia del servidor?',
      )
    )
      return;
    try {
      await this.pos.reconcile();
      if (this.pos.conflict) throw Error();
      this.carts = {};
      this.recovered = this.scanError = '';
      this.resetBuyer();
      this.close();
    } catch {
      this.error = 'No se pudo actualizar. Los pendientes se conservan.';
    }
    this.cd.markForCheck();
  }
  async createBranch(name: string) {
    if (!this.pos || this.pos.busy) return;
    this.pos.busy = true;
    try {
      await this.pos.call('branches', { name });
      this.close();
      await this.pos.sync(true);
      this.toast('Sucursal creada');
    } catch (err) {
      this.error = (err as Error).message;
    } finally {
      this.pos.busy = false;
      this.cd.markForCheck();
    }
  }
  page = '';
  compact = false;
  drawer = false;
  modal = '';
  error = '';
  notice = '';
  storageError = false;
  history: Sale[] = [];
  fixtures: Sale[] = [];
  report!: ReturnType<typeof overview>;
  days = 7;
  selected?: Sale;
  saleStatus = saleStatus;
  credited = credited;
  remaining = remaining;
  success?: Refund;
  private savedSnapshot = '';
  sharing = false;
  product = blank();
  mode = 'Entrada';
  qty = 1;
  reason = '';
  destination = 0;
  till!: Till;
  cash = 0;
  name = '';
  phone = '';
  wallet?: WalletLink;
  walletBusy = false;
  private resumePayment = false;
  readWallet() {
    this.resumePayment = this.modal === 'Cobrar venta';
    this.open('Cobrario Wallet');
  }
  walletOffline = false;
  walletQR = '';
  private lookupNumber = 0;
  pending = pending;
  @HostListener('window:online')
  @HostListener('window:focus')
  async sendWallet() {
    if (this.pos) {
      await this.pos.sync();
      return;
    }
    await flush();
    this.cd.markForCheck();
  }
  sendToWallet(s: Sale) {
    if (this.pos) return;
    if (!s.wallet || this.storageError) return;
    try {
      enqueue(s, this.shop.name);
      void this.sendWallet();
    } catch {
      this.toast('No hay espacio para enviar el ticket. Reintenta desde el historial.');
    }
  }
  async signupWallet() {
    this.cancelLookup();
    if (this.modal === 'Cobrar venta') {
      this.resumePayment = true;
      this.enteringPhone = false;
    }
    this.open('Crear Cobrario Wallet');
    this.walletQR = '';
    try {
      this.walletQR = await walletSignup();
    } catch {
      this.error = 'Comprueba la conexión con Cobrario Wallet y vuelve a intentarlo.';
    }
    this.cd.markForCheck();
  }
  changePhone(value: string) {
    this.error = '';
    this.cancelLookup();
    if (phoneKey(value) || isWalletCode(value)) void this.findWallet(value, true);
  }
  cancelLookup() {
    this.lookupNumber++;
    this.walletBusy = this.walletOffline = false;
  }
  async findWallet(value: string, fromInput = false): Promise<ScanResult> {
    const n = ++this.lookupNumber;
    if (!fromInput) this.wallet = undefined;
    this.walletBusy = true;
    this.walletOffline = false;
    this.error = '';
    this.cd.markForCheck();
    let message = 'No se encontró una Wallet. Revisa los datos o crea una cuenta.';
    let result: WalletLink | null = null;
    try {
      result = this.pos
        ? await this.pos.call('resolve', { value }, remoteId(this.shop))
        : await resolveWallet(value, this.state.active);
    } catch {
      message = 'Wallet sin conexión. Reintenta o cobra sin cliente.';
      if (n === this.lookupNumber) this.walletOffline = true;
    }
    if (n !== this.lookupNumber) return { ok: false, message: 'Búsqueda cancelada' };
    this.walletBusy = false;
    if (result) {
      this.resetBuyer();
      this.wallet = result;
      if (this.modal === 'Cobrario Wallet') this.close();
      this.toast('Wallet vinculada');
    } else if (!fromInput || isWalletCode(value) || this.walletOffline) {
      if (this.modal) this.error = message;
      else this.toast(message);
    }
    this.cd.markForCheck();
    return result ? { ok: true, message: 'Wallet vinculada' } : { ok: false, message };
  }
  enteringPhone = false;
  resetBuyer() {
    this.resumedPause = undefined;
    this.cancelLookup();
    this.wallet = undefined;
    this.phone = this.error = '';
    this.enteringPhone = false;
  }
  enterPhone() {
    this.resetBuyer();
    this.enteringPhone = true;
    setTimeout(() =>
      this.dialog.nativeElement.querySelector<HTMLInputElement>('[name=buyerPhone]')?.focus(),
    );
  }
  phoneKey = phoneKey;
  query = '';
  category = '';
  stockFilter = '';
  limit = 50;
  filterDate = '';
  methodFilter = '';
  carts: Record<string, Line[]> = {};
  recovered = '';
  scanError = '';
  terminal?: TerminalIntent;
  private terminalRequest = false;
  get ticketLocked() {
    return (
      !!this.terminal &&
      this.terminal.branch === remoteId(this.shop) &&
      this.terminal.box === this.box.name
    );
  }
  private get registerKey() {
    return this.pos?.registerKey ?? KEY;
  }
  private restoreWork() {
    const { carts, terminal, changed } = restoreCarts(localStorage, this.registerKey, this.state);
    this.carts = carts;
    this.terminal = terminal;
    if (Object.keys(carts).length) {
      this.recovered =
        (changed ? 'Se actualizaron precios. ' : '') +
        'Recuperamos los productos del ticket. Revisa cantidades y cobros antes de continuar. Si usabas Wallet, vuelve a vincularla.';
    }
  }
  saveCart() {
    try {
      if (!this.registerCurrent()) {
        this.scanError = 'No se guardó el ticket. Revisa la sesión y los cambios pendientes en Caja.';
        return;
      }
      saveScan(localStorage, this.registerKey, this.state, this.carts);
      this.scanError = '';
      if (!this.hasCart) this.recovered = '';
    } catch {
      this.scanError =
        'El ticket solo está en memoria. Libera espacio sin borrar datos de Caja y vuelve a guardar antes de salir.';
    }
  }
  payment = new PaymentDraft(0);
  readonly amount = amount;
  readonly inspectHold = inspectHold;
  readonly paymentsOf = paymentsOf;
  readonly registerCurrent = (state = this.state) =>
    state === this.state &&
    (this.pos ? this.pos.isCurrent : localStorage.getItem(KEY) === this.savedSnapshot);
  get operationPage() {
    if (this.page === 'compras') return 'Compras';
    if (this.page === 'finanzas') return 'Finanzas';
    return 'Conciliación';
  }
  saveOperation(event: string | { message: string; detail: string }) {
    const message = typeof event === 'string' ? event : event.message;
    if (typeof event !== 'string') logEvent(this.state, event.message, event.detail);
    this.priceCart();
    this.commit();
    if (!this.storageError && message) this.toast(message);
  }
  cartOpen = false;
  private timeout = 0;
  private buffer = '';
  private lastKey = 0;

  get shop() {
    return this.state.branches[this.state.active];
  }
  get box() {
    return this.shop.boxes[this.state.till];
  }
  get cart() {
    return (this.carts[this.state.active + '-' + this.state.till] ??= []);
  }
  priceCart() {
    for (let i = 0; i < this.cart.length; i++) {
      const l = this.cart[i];
      this.cart[i] = priced(this.shop, this.find(l.id), l.qty);
    }
  }
  get total() {
    return amount(this.cart);
  }
  get units() {
    return this.cart.some((l) => l.unit) ? this.cart.length : this.cart.reduce((v, l) => v + l.qty, 0);
  }
  private catalogIndex?: ReturnType<typeof saleCatalog>;
  readonly catalogStep = 36;
  catalogLimit = this.catalogStep;
  get catalog() {
    if (this.catalogIndex?.shop !== this.shop || this.catalogIndex.date !== dateKey())
      this.catalogIndex = saleCatalog(this.shop);
    return this.catalogIndex;
  }
  get products() {
    return this.catalog.products;
  }
  get categoryList() {
    return ['', ...this.categories];
  }
  get categories() {
    return this.catalog.categories;
  }
  get suggestedCategory() {
    if (this.product.category.trim()) return '';
    return suggestCategory(this.product.name, this.shop.products, this.product.id);
  }
  get low() {
    return this.catalog.low;
  }
  get title() {
    return pages.find((p) => p[0] === this.page)![1];
  }
  get items() {
    return this.catalog.search(this.query, this.category, this.onlyFavorites);
  }
  onlyFavorites = false;
  toggleStar(p: Product) {
    if (!this.registerCurrent()) return this.toast('Actualiza la caja antes de cambiar favoritos.');
    toggleFavorite(this.shop, p.id);
    this.commit();
  }
  statusOf = statusOf;
  savedQuote?: Quote;
  currentReview?: ReturnType<typeof review>;
  sourceTicket?: Sale;
  reviewedStatus = '';
  acceptChanges = false;
  acceptPause = false;
  pdfBusy = false;
  get quotes() {
    const q = normalized(this.query);
    return (this.shop.quotes ?? []).filter(
      (doc) =>
        (!this.stockFilter || statusOf(doc) === this.stockFilter) &&
        normalized('C' + doc.id + ' ' + doc.lines.map((l) => l.name).join(' ')).includes(q),
    );
  }
  showQuote(q: Quote) {
    this.savedQuote = q;
    this.open('Detalle de cotización');
  }
  newQuote() {
    this.priceCart();
    this.open('Nueva cotización');
    this.qty = 7;
  }
  issueQuote() {
    const doc = createQuote(this.shop, this.cart, this.qty);
    logEvent(this.state, 'Cotización creada', 'C' + doc.id + ' · ' + money(doc.total));
    if (!this.commit([])) throw Error('No se pudo guardar. El ticket se conserva.');
    this.cart.length = 0;
    this.cartVersion++;
    this.resetBuyer();
    this.cartOpen = false;
    this.showQuote(doc);
  }
  async quoteFile(doc: Quote) {
    if (this.pdfBusy) return;
    this.pdfBusy = true;
    try {
      const { quotePdf } = await import('./quote-pdf');
      const file = await saveDocument('cotizacion', doc.id, await quotePdf(doc));
      this.toast('PDF descargado · ' + file);
    } catch {
      this.error = 'No se pudo guardar el PDF. Vuelve a intentarlo.';
    } finally {
      this.pdfBusy = false;
      this.cd.markForCheck();
    }
  }
  reviewSale(ticket?: Sale) {
    this.sourceTicket = ticket;
    const source = ticket ? saleItems(ticket) : this.savedQuote!.lines;
    this.currentReview = review(this.shop, source);
    this.reviewedStatus = ticket ? '' : statusOf(this.savedQuote!);
    this.acceptChanges = this.acceptPause = false;
    this.open(
      ticket
        ? 'Repetir venta'
        : this.reviewedStatus === 'Vigente'
          ? 'Pasar a venta'
          : 'Usar como plantilla',
    );
  }
  get repeated() {
    return !!this.currentReview?.lines.length && sameBasket(this.cart, this.currentReview.lines);
  }
  loadSale() {
    const doc = this.sourceTicket ? undefined : this.savedQuote;
    if (doc && (!this.shop.quotes?.includes(doc) || statusOf(doc) !== this.reviewedStatus))
      throw Error('La cotización cambió. Vuelve a abrirla.');
    if (!doc && (!this.sourceTicket || !this.history.includes(this.sourceTicket)))
      throw Error('Revisa el ticket de origen.');
    const fresh = review(this.shop, doc ? doc.lines : saleItems(this.sourceTicket!));
    if (!fresh.lines.length || this.repeated || fresh.signature !== this.currentReview?.signature)
      throw Error('Revisa los productos y precios antes de continuar.');
    if (fresh.changed && !this.acceptChanges) throw Error('Confirma los cambios.');
    if (this.cart.length && !this.acceptPause) throw Error('Confirma la pausa del ticket.');
    if (!this.cart.length && this.wallet) throw Error('Quita la Wallet antes de continuar.');
    const paused = this.cart.length ? hold(this.shop, this.box, this.cart, this.wallet) : null;
    if (doc && (!this.pos || (this.reviewedStatus !== 'Vencida' && !fresh.changed)))
      doc.loaded = Date.now();
    logEvent(
      this.state,
      doc ? 'Cotización al carrito' : 'Venta repetida',
      (doc ? 'C' + doc.id : '#' + this.sourceTicket!.id) + ' · ' + money(fresh.total),
    );
    if (!this.commit(fresh.lines)) throw Error('No se pudo guardar. Conservamos el ticket actual.');
    this.cart.splice(0, this.cart.length, ...fresh.lines);
    this.currentReview = undefined;
    this.go('vender');
    this.cartOpen = true;
    this.toast(
      paused
        ? 'Venta P' + paused.id + ' en pausa · Nuevo ticket listo'
        : 'Productos cargados · Revisa el ticket antes de cobrar',
    );
  }
  get tickets() {
    const q = normalized(this.query);
    const d = this.filterDate ? new Date(this.filterDate + 'T00:00:00') : null;
    return this.history.filter(
      (s) =>
        (!this.methodFilter || s.method === this.methodFilter || !!s.payments?.[this.methodFilter]) &&
        (!d || (s.at >= +d && s.at < day(1, d))) &&
        (!q ||
          normalized('#' + s.id + ' ' + s.box + ' ' + s.lines.map((l) => l.name).join(' ')).includes(q)),
    );
  }
  async olderSales() {
    if (!this.pos || this.pos.busy) return;
    this.pos.busy = true;
    try {
      if (await this.pos.olderSales(this.shop)) this.limit = this.history.length;
      else this.toast('Llegaste al inicio del historial.');
    } catch (error) {
      this.toast((error as Error).message);
    } finally {
      this.pos.busy = false;
      this.cd.markForCheck();
    }
  }
  get movements() {
    return this.shop.changes.filter((m) =>
      normalized(m.name + ' ' + m.reason).includes(normalized(this.query)),
    );
  }
  get archived() {
    return this.shop.products.filter((p) => p.archived);
  }
  posterSrc = '';
  posterLoaded = false;
  async showPoster() {
    this.open('Cartel de registro');
    this.posterSrc = '';
    this.posterLoaded = false;
    try {
      const url = await signupUrl();
      this.posterSrc = await posterImage(url, this.shop.name);
    } catch {
      if (this.modal === 'Cartel de registro')
        this.error = 'Revisa la conexión con Cobrario Wallet y vuelve a intentarlo.';
    }
    this.cd.markForCheck();
  }
  async print() {
    try {
      await printPoster();
    } catch {
      this.error = 'No se pudo abrir la impresión.';
      this.cd.markForCheck();
    }
  }
  cacheStatus = '';
  private async prepareOffline() {
    const pos = this.pos;
    if (!pos || this.desktop || (location.port !== '4301' && location.protocol !== 'https:')) return;
    const failed = () => {
      this.cacheStatus = '';
      pos.cacheIssue =
        'No se pudo preparar la apertura sin internet. Mantén esta pestaña abierta y revisa la conexión y el espacio libre.';
      this.cd.markForCheck();
    };
    try {
      this.cacheStatus = 'Preparando la aplicación para abrirla sin internet…';
      const registration = await navigator.serviceWorker.register('/sw.js');
      const worker = registration.installing;
      const update = () => {
        if (registration.active || worker?.state === 'activated') {
          this.cacheStatus =
            'Aplicación instalada en este navegador. Abrir Caja sin red requiere una sesión vigente.';
          pos.cacheIssue = '';
          this.cd.markForCheck();
        } else if (!worker || worker.state === 'redundant') failed();
      };
      worker?.addEventListener('statechange', update);
      update();
    } catch {
      failed();
    }
  }
  ngOnInit() {
    if (this.pos) {
      void this.prepareOffline();
      void this.pos.restore();
      window.setInterval(() => this.refreshNotices(), 30000);
      window.setInterval(() => {
        if (!document.hidden || this.pos?.queue.length) void this.pos?.sync();
      }, 12000);
      return;
    }
    void this.sendWallet();
    window.setInterval(() => {
      if (!document.hidden) void this.sendWallet();
    }, 15000);
    this.restoreWork();
    this.load();

    this.route();
  }
  load() {
    this.fixtures = sampleSales(this.shop, this.state.anchor);
    if (!this.pos && !localStorage.getItem(KEY)) {
      for (const b of this.state.branches) {
        b.boxes[0].cash = sampleSales(b, this.state.anchor)
          .filter((s) => s.at >= day() && s.box === 'Caja 01' && s.method === methods[0])
          .reduce((v, s) => v + s.total, 0);
      }
    }
    this.save();
  }
  save(next?: Line[], settled = false) {
    try {
      if (next && this.ticketLocked && !settled) throw Error('Revisa el cobro pendiente.');
      this.state.recovery = checkpoint(
        this.state,
        this.carts,
        settled ? undefined : this.terminal,
        next,
      );
      this.pos?.commit(this.state);
      const data = JSON.stringify(this.state);
      if (!this.pos) localStorage.setItem(KEY, data);
      this.savedSnapshot = data;
      this.storageError = false;
      this.scanError = '';
      if (!this.state.recovery.carts.length) this.recovered = '';
      if (settled) this.terminal = undefined;
      try {
        localStorage.removeItem(cartKey(this.registerKey));
      } catch {
        // Its revision no longer matches. Never roll back an already committed payment.
      }
    } catch {
      this.storageError = true;
    }
    this.history = [...this.shop.sales, ...this.fixtures];
    this.refresh(this.days);
  }
  private commit(next?: Line[], settled = false) {
    this.save(next, settled);
    if (this.storageError && this.savedSnapshot) {
      this.state = this.pos ? JSON.parse(this.savedSnapshot) : readRegister(this.savedSnapshot);
      this.fixtures = sampleSales(this.shop, this.state.anchor);
      this.history = [...this.shop.sales, ...this.fixtures];
      this.refresh(this.days);
    }
    return !this.storageError;
  }
  refresh(days: number) {
    // Local commits, remote snapshots, branch switches and rollbacks all refresh here.
    this.catalogIndex = undefined;
    this.days = days;
    this.today = new Date();
    this.report = overview(this.history, this.shop.products, days, this.today);
  }
  @HostListener('window:focus') checkDate() {
    if (day(0, this.today) !== day()) {
      this.priceCart();
      if (this.modal === 'Cobrar venta') this.close();
      this.refresh(this.days);
    }
  }
  @HostListener('window:offline') disconnected() {
    if (this.pos) this.pos.online = false;
  }
  @HostListener('window:online') reconnected() {
    if (this.pos?.cacheIssue) void this.prepareOffline();
    void this.pos?.reconnect();
  }
  @HostListener('window:beforeunload', ['$event']) unsaved(event: BeforeUnloadEvent) {
    if (this.scanError || this.storageError || this.payment.stage === 'waiting') {
      event.preventDefault();
      event.returnValue = true;
    }
  }
  @HostListener('window:hashchange') route() {
    if (this.updater()?.installing()) return;
    if (
      this.lan ||
      (this.pos && !this.pos.connected) ||
      this.transition.moved() ||
      this.transition.busy()
    )
      return;
    const [page, query] = location.hash.slice(1).split('?');
    const home = this.pos && this.pos.scope?.role !== 'owner' ? 'vender' : 'inicio';
    if (page === 'soporte' && this.pos) {
      const topic = new URLSearchParams(query).get('modulo');
      const scope = this.pos.scope;
      history.replaceState(null, '', '#' + (this.page || home));
      if (!this.page) this.go(home);
      afterNextRender(
        () => {
          if (this.pos?.scope === scope && !this.modal && !document.querySelector('dialog[open]'))
            this.showCases(topics.find((value) => value === topic));
        },
        { injector: this.injector },
      );
      this.cd.markForCheck();
      return;
    }
    if (!this.page || this.page !== page) this.go(pages.some((p) => p[0] === page) ? page : home);
  }
  go(page: string, filter = '') {
    this.notice = '';
    this.invoiceTicket = undefined;
    this.warrantyTicket = undefined;
    if (!this.can(page)) page = this.pos || this.me.role === 'Cajero' ? 'vender' : 'inicio';
    this.reservationStatus = 'Activo';
    if (page === 'vender') this.priceCart();
    this.resumePayment = false;
    this.choose(false);
    this.cartVersion++;
    this.close();
    this.drawer = false;
    this.cartOpen = false;
    this.page = page;
    this.query = this.category = this.methodFilter = this.filterDate = '';
    this.inventory?.clear();
    this.stockFilter = filter;
    this.onlyFavorites = false;
    this.catalogLimit = this.catalogStep;
    this.limit = 50;
    this.buffer = '';
    this.resetBuyer();
    window.scrollTo(0, 0);
    if (this.pos && (PointAccess.isAccessPage(location.hash) || location.hash === '#bienvenida')) {
      history.replaceState(null, '', '#' + page);
    } else if (location.hash !== '#' + page) location.hash = page;
    setPageTitle(this.title + ' · Cobrario');
    requestAnimationFrame(() =>
      document.querySelector('aside nav a.selected')?.scrollIntoView({ block: 'nearest' }),
    );
    if (page === 'vender') this.focusScan();
  }
  focusScan() {
    if (matchMedia('(pointer: fine)').matches)
      setTimeout(() => this.scanner?.nativeElement.focus({ preventScroll: true }), 0);
  }
  open(modal: string) {
    if (this.updater()?.installing()) return;
    this.sharing = false;
    this.error = '';
    this.modal = modal;
    this.name = this.phone = this.reason = '';
    this.qty = 1;
    this.mode = 'Entrada';
    this.cash = 0;
    this.destination = this.state.active === 0 ? 1 : 0;
    this.dialog.nativeElement.showModal();
    this.dialog.nativeElement.scrollTop = 0;
    if (modal !== 'Cobrar venta' || matchMedia('(pointer: fine)').matches)
      setTimeout(() => this.dialog.nativeElement.querySelector<HTMLElement>('[data-focus]')?.focus());
  }
  close() {
    if (this.transition.busy()) return;
    this.cancelPayment();
    this.cancelLookup();
    this.phone = '';
    this.enteringPhone = false;
    if (
      this.resumePayment &&
      ['Cobrario Wallet', 'Crear Cobrario Wallet', 'Cartel de registro'].includes(this.modal)
    ) {
      this.resumePayment = false;
      this.open('Cobrar venta');
      return;
    }
    this.resumePayment = false;
    this.modal = this.error = '';
    this.dialog?.nativeElement.close();
    if (this.pos?.connected && this.pos.pendingReview) void this.pos.sync();
    if (this.page === 'vender') this.focusScan();
  }
  toast(text: string) {
    this.notice = text;
    clearTimeout(this.timeout);
    this.timeout = window.setTimeout(() => {
      this.notice = '';
      this.cd.markForCheck();
    }, 3200);
  }
  done(message: string, detail?: string) {
    logEvent(
      this.state,
      message,
      detail ?? (this.modal.includes('producto') ? this.product.name : this.name || this.box.name),
    );
    if (!this.commit()) return;
    this.close();
    this.toast(message);
  }
  switchBranch(i: number) {
    if (!this.registerCurrent()) {
      this.error = 'Actualiza la caja antes de cambiar de sucursal.';
      return;
    }
    this.state.active = i;
    this.state.till = 0;
    this.load();
    this.go(this.page);
  }
  switchBox(i: number) {
    if (!this.registerCurrent()) {
      this.error = 'Actualiza la página antes de cambiar de caja.';
      return;
    }
    this.state.till = i;
    this.priceCart();
    this.resetBuyer();
    this.done(this.box.name + ' seleccionada');
  }
  @HostListener('window:keydown', ['$event']) key(e: KeyboardEvent) {
    if (this.lan || (this.pos && !this.pos.connected) || this.transition.moved()) return;
    if (
      (e.ctrlKey || e.metaKey) &&
      e.key.toLowerCase() === 'k' &&
      !document.querySelector('dialog[open]')
    ) {
      e.preventDefault();
      this.open('Buscar módulo');
      return;
    }
    if (this.modal || document.querySelector('dialog[open]') || e.ctrlKey || e.metaKey || e.altKey)
      return;
    if (e.key === 'F1') {
      e.preventDefault();
      this.showHelp();
      return;
    }
    if (e.key === 'F2') {
      e.preventDefault();
      if (this.page === 'vender') this.focusScan();
      else this.go('vender');
      return;
    }
    if (e.key === 'Escape') {
      if (this.choosing) {
        this.choose(false);
        return;
      }
      this.drawer = this.cartOpen = false;
      return;
    }
    if (this.page !== 'vender' || this.choosing) return;
    if (e.key === 'F3') {
      e.preventDefault();
      if (e.repeat) return;
      if (this.cart.length) this.pause();
      else if (this.shop.paused?.length) this.open('Ventas pausadas');
      return;
    }
    if (e.key === 'F4') {
      e.preventDefault();
      if (this.cart.length) this.pay();
      return;
    }
    if (e.target === this.scanner?.nativeElement) {
      if (e.key === 'Enter') {
        e.preventDefault();
        // A second scan can arrive before Angular renders the empty field.
        const input = this.scanner!.nativeElement;
        const code = input.value;
        input.value = '';
        this.scan(code);
      }
      return;
    }
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
    if (e.timeStamp - this.lastKey > 180) this.buffer = '';
    this.lastKey = e.timeStamp;
    if (e.key === 'Enter' && this.buffer) {
      e.preventDefault();
      this.scan(this.buffer);
      this.buffer = '';
    } else if (e.key.length === 1) this.buffer += e.key;
  }
  lookupCode(value: string) {
    return this.matchCode(this.products, value);
  }
  matchCode(products: Product[], value: string) {
    const code = value.trim();
    if (!code) return;
    return products.find((p) => sameBarcode(p.code, code));
  }
  scan(value: string) {
    if (isWalletCode(value)) {
      this.query = '';
      void this.findWallet(value);
      return;
    }
    if (isReceiptCode(value)) {
      this.query = '';
      this.lookupReturn(value);
      return;
    }
    const p =
      this.lookupCode(value) ??
      (value.trim() && this.query === value && /[^0-9]/.test(value) && this.items.length === 1
        ? this.items[0]
        : null);
    if (p) this.add(p);
    else this.toast('No se encontró el código. Verifica el producto.');
    this.query = '';
    this.category = '';
    if (matchMedia('(pointer: fine)').matches)
      this.scanner?.nativeElement.focus({ preventScroll: true });
  }
  find(id: number) {
    return this.shop.products.find((p) => p.id === id)!;
  }
  measureInput: number | null = null;
  smallUnit = false;
  get minorUnit() {
    return this.product.unit === 'kg' ? 'g' : 'ml';
  }
  measure(p: Product) {
    this.product = p;
    this.smallUnit = false;
    const current = this.cart.find((l) => l.id === p.id);
    this.measureInput = current ? fromBase(p, current.qty) : null;
    this.open('Venta a granel');
    setTimeout(() =>
      this.dialog.nativeElement.querySelector<HTMLInputElement>('[name=measure]')?.select(),
    );
  }
  setMeasureScale(small: boolean) {
    if (this.smallUnit === small) return;
    if (this.measureInput != null)
      this.measureInput = Number((this.measureInput * (small ? 1000 : 0.001)).toPrecision(13));
    this.smallUnit = small;
  }
  get editingMeasure() {
    return this.cart.some((l) => l.id === this.product.id);
  }
  get measuredLine() {
    if (this.measureInput == null || this.measureInput <= 0) return;
    try {
      const qty = toBase(this.smallUnit ? {} : this.product, this.measureInput);
      return priced(this.shop, this.product, qty);
    } catch {
      return;
    }
  }
  private confirmMeasure() {
    const p = this.find(this.product.id);
    const line = this.measuredLine;
    if (!p || p !== this.product || p.archived || !p.unit)
      throw Error('Cambió el producto. Vuelve a seleccionarlo.');
    if (!line) throw Error('Escribe una cantidad válida de al menos 1 ' + this.minorUnit + '.');
    if (line.qty > available(this.shop, p))
      throw Error('La cantidad supera las existencias disponibles.');
    if (lineAmount(line) < 1) throw Error('El importe debe ser de al menos un centavo.');
    this.putLine(line);
    this.close();
  }
  private putLine(line: Line) {
    const index = this.cart.findIndex((l) => l.id === line.id);
    this.cartVersion++;
    if (index === -1) this.cart.unshift(line);
    else this.cart[index] = line;
    this.saveCart();
    afterNextRender(() => this.revealLine(line.id), { injector: this.injector });
  }
  add(p: Product) {
    if (this.ticketLocked) {
      this.toast('Primero revisa el cobro pendiente.');
      return false;
    }
    if (this.choosing) return false;
    const item = this.cart.find((l) => l.id === p.id);
    if (p.unit && available(this.shop, p) > 0) {
      this.measure(p);
      return true;
    }
    if ((item?.qty ?? 0) >= available(this.shop, p)) {
      this.toast('No quedan más unidades de ' + p.name);
      return false;
    }
    this.putLine(priced(this.shop, p, (item?.qty ?? 0) + 1));
    return true;
  }
  private revealLine(id: number) {
    const list = this.ticketLines?.nativeElement;
    const row = list?.querySelector<HTMLElement>(`[data-product="${id}"]`);
    if (!list || !row || !list.clientHeight) return;
    const delta = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
    if (delta < 0 || delta + row.offsetHeight > list.clientHeight) list.scrollTop += delta;
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      row.animate([{ backgroundColor: 'var(--pale)' }, { backgroundColor: 'transparent' }], 650);
    }
  }
  remove(l: Line) {
    this.subtract(new Map([[l.id, l.qty]]));
  }
  minus(l: Line) {
    this.subtract(new Map([[l.id, 1]]));
  }
  choose(on: boolean) {
    this.choosing = on;
    this.picked.clear();
  }
  toggleItem(id: number) {
    if (this.picked.has(id)) this.picked.delete(id);
    else this.picked.add(id);
  }
  removePicked() {
    this.subtract(new Map(this.cart.filter((l) => this.picked.has(l.id)).map((l) => [l.id, l.qty])));
    this.choose(false);
    this.focusScan();
  }
  private subtract(changes: Map<number, number>) {
    if (this.ticketLocked) return this.toast('Primero revisa el cobro pendiente.');
    for (let i = this.cart.length - 1; i >= 0; i--) {
      const l = this.cart[i];
      l.qty -= changes.get(l.id) ?? 0;
      if (!l.qty) this.cart.splice(i, 1);
      else this.cart[i] = priced(this.shop, this.find(l.id), l.qty);
    }
    if (!this.cart.length) this.resetBuyer();
    this.cartVersion++;
    this.saveCart();
  }
  discard?: Paused;
  pause() {
    if (this.ticketLocked) return this.toast('Primero revisa el cobro pendiente.');
    if (!this.cart.length || this.choosing || this.modal) return;
    if (!this.registerCurrent()) return this.toast('Actualiza la caja. Hay cambios en otra ventana.');
    const ticket = hold(this.shop, this.box, this.cart, this.wallet);
    logEvent(this.state, 'Venta pausada', 'P' + ticket.id + ' · ' + money(this.total));
    if (!this.commit([])) return;
    this.cart.length = 0;
    this.cartOpen = false;
    this.cartVersion++;
    this.query = this.category = '';
    this.resetBuyer();
    this.toast('Venta P' + ticket.id + ' pausada');
    this.focusScan();
  }
  takePaused(ticket: Paused, discard = false) {
    const list = this.shop.paused;
    if (!list?.includes(ticket) || !this.registerCurrent()) {
      this.error = 'La lista cambió. Actualiza la caja.';
      return;
    }
    if (!discard && !this.cart.length && this.wallet) {
      this.error = 'Quita la Wallet del ticket vacío antes de reanudar otra venta.';
      return;
    }
    const { lines } = inspectHold(this.shop, ticket);
    if (!discard && !lines.length) return;
    list.splice(list.indexOf(ticket), 1);
    logEvent(this.state, discard ? 'Venta descartada' : 'Venta reanudada', 'P' + ticket.id);
    const swapped =
      !discard && this.cart.length ? hold(this.shop, this.box, this.cart, this.wallet) : null;
    if (!this.commit(discard ? undefined : lines)) {
      this.error = 'No se guardó el cambio. Libera espacio en el dispositivo.';
      return;
    }
    if (!discard) {
      this.resetBuyer();
      this.wallet = ticket.wallet;
      if (this.pos && ticket.walletLinked && !this.wallet) this.resumedPause = ticket.id;
      this.cart.splice(0, this.cart.length, ...lines);
      this.cartVersion++;
      this.choose(false);
      this.query = this.category = '';
      this.cartOpen = true;
    }
    this.close();
    this.toast(
      discard
        ? 'Venta descartada'
        : 'Venta P' + ticket.id + ' reanudada' + (swapped ? ' · P' + swapped.id + ' en pausa' : ''),
    );
  }
  cancelPayment() {
    this.payment.stage = 'edit';
    this.payment.index = 0;
  }
  startPayment() {
    const draft = this.payment;
    if (draft.stage === 'waiting' || !draft.ready || draft.total !== this.total) return;
    if (this.pos?.card === 'sandbox' && !draft.checkedTerminal) {
      void this.restoreTerminal();
      return;
    }
    if (
      this.terminal &&
      (!this.ticketLocked ||
        draft.method !== 'Tarjeta' ||
        !draft.pending?.matches ||
        draft.attempt !== this.terminal.attempt ||
        this.pos?.card !== 'sandbox')
    ) {
      this.error = 'Revisa primero la orden pendiente en la caja original.';
      return;
    }
    if (!draft.current) return this.completePayment();
    if (this.pos && this.pos.card !== 'demo') {
      if (this.pos.card !== 'sandbox' || draft.method !== 'Tarjeta') {
        this.error =
          'Este entorno solo admite efectivo' +
          (this.pos.card === 'sandbox' ? ' o tarjeta sin dividir.' : '.');
        return;
      }
      draft.stage = 'waiting';
      void this.payTerminal(draft);
      return;
    }
    draft.stage = 'waiting';
    this.dialog.nativeElement.scrollTop = 0;
  }
  private hasPayment(order: string) {
    const ref = 'MP-' + order;
    return (
      this.shop.sales.some((s) => s.paymentRef === ref) ||
      this.pos?.queue.some((op) => op.path === 'sales' && op.body['paymentRef'] === ref)
    );
  }
  private recordIntent(intent?: TerminalIntent) {
    const previous = this.terminal;
    this.terminal = intent;
    if (this.commit()) return true;
    this.terminal = previous;
    return false;
  }
  // An offline product may have received its permanent ID while this ticket
  // was open. Point and the subsequent sale must see exactly the same IDs.
  private terminalLines() {
    return basket(this.cart).map((line) => ({
      ...line, id: this.pos!.productId(this.shop, line.id),
    }));
  }
  private showPending(draft: PaymentDraft, intent: PendingTerminal) {
    const products = this.shop.products.map(({ id, name }) => ({
      id: this.pos!.productId(this.shop, id), name,
    }));
    draft.pendingOrder(intent, this.terminalLines(), products);
  }
  private async payTerminal(draft: PaymentDraft) {
    const pos = this.pos!;
    const branch = remoteId(this.shop);
    const box = this.box.name;
    const lines = this.terminalLines();
    const current = () =>
      this.payment === draft &&
      this.modal === 'Cobrar venta' &&
      draft.stage === 'waiting' &&
      pos.connected &&
      remoteId(this.shop) === branch &&
      this.box.name === box;
    let intent: TerminalIntent = {
      branch,
      box,
      lines,
      amount: draft.total,
      attempt: draft.attempt,
      order: draft.order,
      created: draft.pending?.created ?? Date.now(),
      state: draft.pending?.approved ? 'approved' : 'pending',
    };
    try {
      if (pos.queue.length || !navigator.onLine || !pos.isCurrent) {
        draft.stage = 'edit';
        this.error = 'Conecta la caja y sincroniza los pendientes antes de usar la terminal.';
        return;
      }
      if (this.terminalRequest) {
        draft.stage = 'edit';
        this.error =
          'La terminal todavía está procesando la solicitud anterior. Espera antes de consultar.';
        return;
      }
      if (this.terminal && (!this.ticketLocked || this.terminal.attempt !== intent.attempt))
        throw Error();
      if (!this.recordIntent(intent)) {
        draft.stage = 'edit';
        this.error =
          'No se pudo guardar el intento en esta caja. Revisa el espacio y la sincronización. No se envió ninguna solicitud nueva.';
        return;
      }
      this.showPending(draft, intent);
      // Each response is checked against the original basket and order. A lost
      // response never rotates the attempt, even after closing the dialog.
      const deadline = Date.now() + 90000;
      for (let i = 0; i < 50 && current() && Date.now() < deadline; i++) {
        this.terminalRequest = true;
        const reply = await pos
          .call(
            'terminal',
            { attempt: draft.attempt, amount: draft.total, lines, order: draft.order },
            branch,
          )
          .finally(() => {
            this.terminalRequest = false;
          });
        if (!current()) return;
        const result = terminalReply(reply, draft.order);
        if (
          this.total !== draft.total ||
          JSON.stringify(lines) !== JSON.stringify(this.terminalLines()) ||
          this.hasPayment(result.order)
        )
          throw Error();
        if (result.state === 'rejected') {
          if (intent.state === 'approved' || !this.recordIntent()) throw Error();
          draft.attempt = installationId();
          draft.order = draft.pending = undefined;
          draft.stage = 'rejected';
          return;
        }
        if (result.order !== intent.order || result.state !== intent.state) {
          if (intent.state === 'approved') throw Error();
          intent = { ...intent, order: result.order, state: result.state };
          this.showPending(draft, intent);
          if (!this.recordIntent(intent)) throw Error();
        }
        if (result.state === 'approved') {
          draft.reference = 'MP-' + result.order;
          this.completePayment();
          return;
        }
        if (i < 49) await new Promise((resolve) => setTimeout(resolve, 1600));
      }
      throw Error();
    } catch (err) {
      if (current()) {
        draft.stage = 'edit';
        if (!draft.order) draft.checkedTerminal = false;
        this.error = draft.pending?.approved
          ? 'Cobro aprobado sin ticket. Revisa espacio y conexión. Consulta la misma orden para guardar la venta. No vuelvas a cobrar.'
          : err instanceof HttpFailure && err.status === 409
            ? 'No se pudo conciliar la orden. Revisa los tickets y contacta a soporte. No repitas el cobro.'
            : 'La terminal no confirmó el resultado. Revisa la conexión y consulta la misma orden. No cobres por otro medio.';
      }
    } finally {
      this.cd.markForCheck();
    }
  }
  respond(ok: boolean) {
    if (this.pos && this.pos.card !== 'demo') return;
    const draft = this.payment;
    if (draft.stage !== 'waiting' || this.modal !== 'Cobrar venta') return;
    if (!ok) {
      draft.stage = 'rejected';
      return;
    }
    draft.index++;
    draft.stage = 'edit';
    this.startPayment();
  }
  private completePayment() {
    const draft = this.payment;
    this.cancelPayment();
    try {
      if (!this.registerCurrent()) throw Error('Hay cambios en otra ventana. Actualiza la caja.');
      const sale = checkout(this.shop, this.box, this.cart, draft.method, draft.received, draft.applied);
      if (draft.channels.length) sale.paymentRef = draft.reference;
      if (this.wallet) sale.wallet = this.wallet;
      logEvent(
        this.state,
        'Venta',
        '#' +
          sale.id +
          ' · ' +
          sale.method +
          ' · ' +
          money(sale.total) +
          (savings(sale.lines) ? ' · Descuento ' + money(savings(sale.lines)) : ''),
      );
      if (!this.commit([], !!this.terminal))
        throw Error('No se guardó la venta. Revisa el espacio y la sincronización antes de continuar.');
      draft.pending = draft.order = undefined;
      this.cartVersion++;
      this.cart.length = 0;
      this.cartOpen = false;
      this.resetBuyer();
      this.sendToWallet(sale);
      this.ticket(sale);
    } catch (e) {
      this.error = draft.pending?.approved
        ? 'Cobro aprobado sin ticket. No cobres de nuevo. Consulta la misma orden para guardar la venta. ' +
          (e as Error).message
        : (e as Error).message;
    }
  }
  reviewTerminal() {
    if (!this.terminal) return;
    const branch = this.state.branches.findIndex((b) => remoteId(b) === this.terminal!.branch);
    const till = this.state.branches[branch]?.boxes.findIndex((b) => b.name === this.terminal!.box);
    if (branch < 0 || till < 0) return;
    if (!this.ticketLocked) {
      this.state.active = branch;
      this.state.till = till;
      this.history = [...this.shop.sales];
      this.refresh(this.days);
      this.go('vender');
    }
    this.pay();
  }
  pay() {
    if (this.terminal && !this.ticketLocked) {
      this.toast('Revisa primero el cobro pendiente en ' + this.terminal.box + '.');
      return;
    }
    if (this.resumedPause !== undefined) {
      this.toast('Recupera la conexión para vincular la Wallet de esta venta.');
      return;
    }
    if (this.walletBusy) {
      this.toast('Buscando Cobrario Wallet…');
      return;
    }
    if (!this.box.open) {
      if (!this.can('cajas')) {
        this.toast('Selecciona una caja abierta o pide al encargado que la abra.');
        return;
      }
      this.till = this.box;
      this.open('Caja cerrada');
      return;
    }
    this.priceCart();
    if (this.cart.some((l) => lineAmount(l) < 1)) {
      this.toast('Ajusta la cantidad a granel para cobrar al menos un centavo por producto.');
      return;
    }
    if (this.cart.some((l) => l.qty > available(this.shop, this.find(l.id)))) {
      this.toast('Revisa las cantidades. Hay unidades agotadas o vencidas.');
      return;
    }
    this.payment = new PaymentDraft(this.total);
    this.enteringPhone = false;
    this.open('Cobrar venta');
    if (this.pos?.card === 'sandbox' || this.terminal) void this.restoreTerminal();
  }
  async restoreTerminal() {
    const pos = this.pos;
    const draft = this.payment;
    if (!pos || draft.checkingTerminal || draft.stage !== 'edit') return;
    const branch = remoteId(this.shop);
    const local = this.terminal;
    this.error = draft.blocked = '';
    draft.unavailable = false;
    draft.cashVerified = false;
    draft.noOpenOrder = false;
    draft.checkedTerminal = true;
    draft.checkingTerminal = true;
    if (local) this.showPending(draft, local);
    try {
      if (!navigator.onLine || pos.card !== 'sandbox') throw Error();
      const pending: unknown = await pos.call('terminal/pending', undefined, branch);
      if (this.payment !== draft || !pos.connected || remoteId(this.shop) !== branch) return;
      if (pending === null) {
        // A missing result can mean a rejected order, a late request or a sale
        // settled on a different device. Do not initiate another charge.
        if (local) {
          draft.noOpenOrder = true;
          draft.blocked =
            'No aparece una orden activa. Verifica el movimiento en la terminal y en el historial de ventas.';
        }
        return;
      }
      if (
        !isPendingTerminal(pending) ||
        (local &&
          (pending.attempt !== local.attempt ||
            (local.order && pending.order !== local.order) ||
            pending.amount !== local.amount ||
            JSON.stringify(basket(pending.lines)) !== JSON.stringify(local.lines) ||
            (local.state === 'approved' && pending.state !== 'approved')))
      ) {
        draft.blocked =
          'La respuesta no coincide con la orden. Revisa el historial con soporte. No repitas el cobro.';
        return;
      }
      if (pending.order && this.hasPayment(pending.order)) {
        draft.blocked =
          'Este cobro ya tiene un ticket en la caja. Sincroniza la venta y revisa el historial.';
        return;
      }
      this.showPending(draft, pending);
      if (
        draft.pending?.matches &&
        this.modal === 'Cobrar venta' &&
        (!local || local.order !== pending.order || local.state !== pending.state)
      ) {
        const intent: TerminalIntent = {
          branch,
          box: this.box.name,
          order: pending.order,
          attempt: pending.attempt,
          state: pending.state,
          created: pending.created,
          amount: pending.amount,
          lines: basket(pending.lines),
        };
        if (!this.recordIntent(intent))
          draft.blocked =
            'No se pudo guardar la orden en esta caja. Revisa el espacio y la sincronización.';
      }
    } catch (err) {
      if (err instanceof SyntaxError || (err instanceof HttpFailure && err.status < 500)) {
        draft.blocked = 'No se pudo verificar la orden. Revisa la sesión y sincroniza antes de continuar.';
        if (err instanceof HttpFailure && err.status === 401) void pos.sync();
      } else if (pos.queue.some((op) => op.branch === branch && op.body['paymentRef']?.startsWith('MP-ORD')))
        draft.blocked =
          'Hay un ticket de tarjeta pendiente de envío. Sincroniza la caja antes de continuar.';
      else draft.unavailable = true;
    } finally {
      draft.checkingTerminal = false;
      this.cd.markForCheck();
    }
  }
  async reconcileTerminal() {
    const pos = this.pos,
      draft = this.payment,
      local = this.terminal;
    if (!pos || !local || !this.ticketLocked || !draft.noOpenOrder || draft.checkingTerminal) return;
    if (this.terminalRequest) {
      this.error = 'Espera a que termine la solicitud anterior y vuelve a consultar la terminal.';
      return;
    }
    if (
      !confirm(
        'Revisa ' +
          money(local.amount) +
          ' en la terminal y en el historial. Si hay un cargo sin ticket, contacta a soporte. Se vaciará este carrito sin crear una venta ni cancelar un pago. ¿Ya conciliaste el movimiento?',
      )
    )
      return;
    draft.checkingTerminal = true;
    try {
      const pending = await pos.call('terminal/pending', undefined, local.branch);
      if (draft !== this.payment || local !== this.terminal || this.modal !== 'Cobrar venta') return;
      if (pending !== null) {
        draft.checkingTerminal = false;
        await this.restoreTerminal();
        return;
      }
      if (!this.ticketLocked || !pos.isCurrent) throw Error();
      logEvent(this.state, 'Conciliación de terminal', local.order ?? local.attempt);
      if (!this.commit([], true)) throw Error();
      this.cart.length = 0;
      this.cartVersion++;
      this.cartOpen = false;
      this.resetBuyer();
      this.payment = new PaymentDraft(0);
      this.close();
      this.toast('Aviso retirado. No se registró otro cobro.');
    } catch {
      if (draft === this.payment)
        this.error = 'No se pudo verificar la conciliación. Conservamos el intento.';
    } finally {
      draft.checkingTerminal = false;
      this.cd.markForCheck();
    }
  }
  ticket(s: Sale) {
    this.selected = s;
    this.open('Ticket #' + s.id);
  }
  share(s: Sale) {
    if (!s.ref) {
      if (!this.registerCurrent()) {
        this.error = 'La caja cambió. Actualiza la página para obtener la compra actual.';
        return;
      }
      assignReference(this.shop, s);
      this.save();
    }
    if (this.storageError) {
      this.error = 'No se pudo guardar el ticket en este equipo.';
      return;
    }
    this.sharing = true;
    this.dialog.nativeElement.scrollTop = 0;
  }
  lookupReturn(value: string): ScanResult | Promise<ScanResult> {
    const code = value.trim().toUpperCase();
    const sale = this.history.find((s) => s.ref === code);
    if (!sale && this.pos?.hasMore(this.shop, 'sales') && isReceiptCode(code)) {
      const branch = remoteId(this.shop);
      const modal = this.modal;
      return this.pos
        .olderSales(this.shop, code)
        .then(() => {
          if (
            modal !== this.modal ||
            branch !== remoteId(this.shop) ||
            !this.history.some((s) => s.ref === code)
          )
            throw Error();
          return this.lookupReturn(code);
        })
        .catch(() => {
          const message = 'No se pudo consultar ese ticket. Revisa la sucursal y la conexión.';
          if (this.modal) this.error = message;
          else this.toast(message);
          this.cd.markForCheck();
          return { ok: false, message };
        });
    }
    if (!sale) {
      const message = 'Ticket no encontrado. Revisa la sucursal y el equipo donde se cobró.';
      if (this.modal) this.error = message;
      else this.toast(message);
      this.cd.markForCheck();
      return { ok: false, message };
    }
    this.startReturn(sale);
    this.cd.markForCheck();
    return {
      ok: true,
      message: sale.returned
        ? sale.refunds?.some((r) => r.replacement)
          ? 'Cambio registrado. Consulta el ticket nuevo en la caja.'
          : 'Este ticket ya se devolvió.'
        : 'Ticket #' + sale.id + ' · Continúa en la caja.',
    };
  }
  startReturn(s: Sale) {
    // A linked scanner can reopen the same receipt before the previous dialog is unmounted.
    this.panel?.reset();
    this.selected = s;
    this.success = undefined;
    this.open(!s.returned && !this.canRefund ? 'Autorización de devolución' : 'Devolución');
    this.dialog.nativeElement.scrollTop = 0;
  }
  confirmRefund({ picked, next }: { picked: Map<number, number>; next?: Line[] }) {
    if (this.success || !this.selected || this.modal !== 'Devolución') return;
    this.error = '';
    try {
      if (!this.registerCurrent())
        throw Error('Hay cambios en otra ventana. Actualiza la caja y vuelve a escanear.');
      const sale = this.selected;
      if (!this.canRefund) throw Error('La devolución requiere una autorización vigente.');
      const event = next
        ? exchange(this.shop, sale, this.box, picked, next)
        : refund(this.shop, sale, this.box, picked);
      if (this.me.role === 'Cajero') approvalFor(this.state, sale.id)!.status = 'Usada';
      logEvent(
        this.state,
        next ? 'Cambio' : 'Devolución',
        'Ticket #' +
          sale.id +
          ' · ' +
          money(event.total) +
          (event.replacement ? ' → #' + event.replacement : ''),
      );
      this.save();
      if (this.storageError) {
        this.state = JSON.parse(this.savedSnapshot);
        this.fixtures = sampleSales(this.shop, this.state.anchor);
        this.history = [...this.shop.sales, ...this.fixtures];
        this.selected = this.history.find((s) => s.id === sale.id);
        this.refresh(this.days);
        throw Error('No se pudo guardar la devolución. Libera espacio y vuelve a intentarlo.');
      }
      this.sendToWallet(sale);
      if (event.replacement) this.sendToWallet(this.shop.sales[0]);
      this.success = event;
      this.dialog.nativeElement.scrollTop = 0;
    } catch (e) {
      this.error = e instanceof Error ? e.message : 'No se pudo registrar la devolución.';
    }
  }
  generateCode() {
    this.error = '';
    this.product.code = generateBarcode(this.shop.products);
  }
  edit(p?: Product) {
    this.product = p
      ? {
          ...p,
          cost: p.cost / 100,
          price: p.price / 100,
          stock: fromBase(p, p.stock),
          min: fromBase(p, p.min),
        }
      : blank();
    this.open(p ? 'Editar producto' : 'Nuevo producto');
  }
  adjust(p: Product) {
    this.product = p;
    this.open('Ajustar stock');
  }
  toggle(box: Till) {
    this.till = box;
    this.open(box.open ? 'Cerrar caja' : 'Abrir caja');
  }
  assignCategory({ products, category }: { products: Product[]; category: string }) {
    if (
      !this.registerCurrent() ||
      !this.can('inventario') ||
      !products.length ||
      products.some((p) => p.archived || !this.shop.products.includes(p))
    ) {
      this.toast('El inventario cambió. Selecciona los productos de nuevo.');
      return;
    }
    const changed = products.filter((p) => p.category !== category);
    if (!changed.length) return this.toast('Los productos ya tienen esa categoría.');
    for (const product of changed) product.category = category;
    logEvent(this.state, 'Cambio de categoría', category + ' · ' + changed.length + ' productos');
    if (this.commit()) this.toast('Categoría actualizada · ' + category);
  }
  private saveProduct() {
    const p = { ...this.product };
    p.name = p.name.trim();
    p.category = resolveCategory(p.category, this.categories);
    p.code = p.code.trim();
    if (!p.name) throw Error('Escribe el nombre del producto.');
    if (p.id && this.find(p.id).unit !== p.unit) throw Error('La unidad de venta no se puede cambiar.');
    if (
      p.id &&
      !p.code &&
      this.find(p.id).code &&
      (this.find(p.id).pickupHeld ||
        this.shop.customerOrders?.some(
          (order) =>
            order.channel === 'Tienda en línea' &&
            order.status !== 'Entregado' &&
            order.status !== 'Cancelado' &&
            order.lines.some((l) => l.id === p.id),
        ))
    )
      throw Error('Conserva el código hasta entregar los pedidos pendientes.');
    p.stock = toBase(p, p.stock);
    p.min = toBase(p, p.min);
    if (
      this.matchCode(
        this.shop.products.filter((other) => other.id !== p.id),
        p.code,
      )
    )
      throw Error('Este código ya está registrado. Revisa también los productos archivados.');
    p.cost = cents(p.cost);
    p.price = cents(p.price);
    if (
      ![p.price, p.cost].every((v) => Number.isSafeInteger(v) && v >= 0 && v <= 99999999999) ||
      !p.price
    )
      throw Error('Revisa el costo y el precio de venta.');
    if (p.id) {
      Object.assign(this.find(p.id), p);
      for (const [key, cart] of Object.entries(this.carts))
        if (key.startsWith(this.state.active + '-')) {
          const item = cart.find((l) => l.id === p.id);
          if (item) cart[cart.indexOf(item)] = priced(this.shop, p, item.qty);
        }
    } else {
      p.id = this.shop.products.reduce((max, p) => Math.max(max, p.id), 0) + 1;
      this.shop.products.unshift(p);
      if (p.stock)
        this.shop.changes.unshift({
          at: Date.now(),
          name: p.name,
          qty: p.stock,
          ...unitField(p),
          reason: 'Stock inicial',
        });
    }
    this.query = this.category = this.stockFilter = '';
    this.inventory?.clear();
    this.done('Producto guardado');
  }
  private move() {
    const p = this.product;
    const qty = toBase(p, this.qty);
    const delta = this.mode === 'Conteo' ? qty - p.stock : this.mode === 'Entrada' ? qty : -qty;
    if (p.stock + delta < (p.pickupHeld ?? 0)) throw Error('Hay existencias reservadas para pedidos.');
    if (!delta) throw Error('La cantidad coincide con el stock actual');
    if (delta < 0 && -delta > untracked(this.shop, p))
      throw Error('Solo puedes retirar unidades sin lote. Registra pérdidas en Lotes y mermas.');
    let note = this.mode;
    if (this.mode === 'Traspaso') {
      if (!p.code) throw Error('Asigna un código antes de traspasar existencias.');
      if (qty > p.stock) throw Error('No hay suficientes unidades');
      const target = this.state.branches[this.destination];
      let other = this.matchCode(target.products, p.code);
      if (other && other.unit !== p.unit)
        throw Error('La otra sucursal usa una unidad diferente para este código.');
      if ((other?.stock ?? 0) + qty > 999999)
        throw Error('La sucursal de destino superaría el stock máximo.');
      if (!other) {
        other = {
          ...p,
          stock: 0,
          pickupHeld: 0,
          id: target.products.reduce((max, p) => Math.max(max, p.id), 0) + 1,
        };
        target.products.unshift(other);
      }
      other.archived = false;
      change(target, other, qty, 'Desde ' + this.shop.name);
      note = 'Hacia ' + target.name;
    }
    change(this.shop, p, delta, note + (this.reason.trim() ? ' · ' + this.reason.trim() : ''));
    this.done(
      'Existencias actualizadas',
      p.name +
        ' · ' +
        note +
        ' · ' +
        (delta > 0 ? '+' : '') +
        displayQty(p, delta) +
        (p.unit ? '' : ' uds.'),
    );
  }
  submit() {
    this.error = '';
    try {
      const name = this.name.trim();
      if (!this.registerCurrent()) throw Error('Hay cambios en otra ventana. Actualiza la caja.');
      if (this.modal.startsWith('Apartado A')) {
        this.collect(false);
        return;
      }
      switch (this.modal) {
        case 'Venta a granel':
          this.confirmMeasure();
          break;
        case 'Nueva cotización':
          this.issueQuote();
          break;
        case 'Pasar a venta':
        case 'Usar como plantilla':
        case 'Repetir venta':
          this.loadSale();
          break;
        case 'Nuevo apartado':
          this.createReservation();
          break;
        case 'Cancelar apartado':
          this.collect(true);
          break;
        case 'Cobrar venta': {
          if (this.walletBusy) return;
          if (this.walletOffline && this.enteringPhone)
            throw Error('Wallet sin conexión. Reintenta o pulsa Omitir.');
          const raw = this.enteringPhone ? this.phone.trim() : '';
          if (raw && phoneKey(raw))
            throw Error('No se encontró una Wallet. Revisa el número o pulsa Omitir.');
          if (raw && !phoneKey(raw))
            throw Error('Revisa el celular o pulsa Omitir para cobrar sin cliente.');
          if (!this.registerCurrent()) throw Error('Hay cambios en otra ventana. Actualiza la caja.');
          this.startPayment();
          break;
        }
        case 'Descartar venta':
          if (this.discard) this.takePaused(this.discard, true);
          break;
        case 'Vaciar ticket':
          logEvent(this.state, 'Ticket vaciado', this.unitCount + ' · ' + money(this.total));
          if (!this.commit([])) return;
          this.resetBuyer();
          this.cartVersion++;
          this.choose(false);
          this.cart.length = 0;
          this.cartOpen = false;
          this.close();
          break;
        case 'Editar producto':
        case 'Nuevo producto':
          this.saveProduct();
          break;
        case 'Archivar producto':
          if (
            this.product.stock ||
            this.shop.pendingGift?.productId === this.product.id ||
            this.activeReservations.some((r) => r.lines.some((l) => l.id === this.product.id)) ||
            Object.entries(this.carts).some(
              ([key, c]) =>
                key.startsWith(this.state.active + '-') && c.some((l) => l.id === this.product.id),
            )
          )
            throw Error('Deja el stock en cero y retira el producto de los tickets abiertos.');
          this.find(this.product.id).archived = true;
          this.done('Producto archivado');
          break;
        case 'Ajustar stock':
          this.move();
          break;
        case 'Nueva sucursal':
          if (!name || this.state.branches.some((b) => normalized(b.name) === normalized(name)))
            throw Error('Escribe un nombre nuevo');
          if (this.pos) {
            void this.createBranch(name);
            break;
          }
          this.state.branches.push(branch(name));
          this.done('Sucursal creada');
          break;
        case 'Nueva caja':
          if (!name || this.shop.boxes.some((b) => normalized(b.name) === normalized(name)))
            throw Error('Escribe un nombre nuevo');
          this.shop.boxes.push({ name, open: false, float: 0, cash: 0 });
          this.done('Caja creada');
          break;
        case 'Cerrar caja': {
          const b = this.till;
          this.shop.cuts.unshift({
            at: Date.now(),
            name: b.name,
            expected: b.cash + b.float,
            count: cents(this.cash),
          });
          b.open = false;
          b.cash = b.float = 0;
          this.done('Cierre registrado', b.name + ' · Conteo ' + money(cents(this.cash)));
          break;
        }
        case 'Abrir caja':
        case 'Caja cerrada':
          this.till.open = true;
          this.till.float = cents(this.cash);
          this.state.till = this.shop.boxes.indexOf(this.till);
          this.done('Caja abierta', this.till.name + ' · Fondo ' + money(this.till.float));
          break;
        case 'Restablecer demo':
          if (this.pos) return;
          localStorage.removeItem(KEY);
          localStorage.removeItem(cartKey(KEY));
          location.href = location.pathname;
          break;
      }
    } catch (e) {
      this.error = (e as Error).message;
    }
  }
  get profileBranch() {
    return remoteId(this.shop);
  }
  subscriptionRevision = 0;
  preferredPlan = '';
  openSubscription(preferPlus = false) {
    this.preferredPlan = preferPlus ? 'Plus' : '';
    if (this.pos?.scope?.role === 'owner') this.open('Suscripción');
  }
  subscriptionChanged({ plan, nextPlan, until }: Membership) {
    this.subscriptionRevision++;
    this.close();
    this.toast(
      nextPlan && until
        ? 'Mantienes ' +
            plan +
            ' hasta el ' +
            new Date(until).toLocaleDateString('es-MX') +
            '. Después usarás ' +
            nextPlan +
            '.'
        : 'Plan ' + plan + ' activo · Sin cargos',
    );
    void this.pos?.sync(true);
    void this.inventory?.refresh(30);
  }
  exportCsv() {
    const inventory = this.page === 'inventario';
    if (inventory && this.inventory?.loading()) return this.toast('Espera a que se carguen las ventas.');
    const rows = inventory
      ? this.inventory!.csvRows()
      : [
          [
            'Ticket',
            'Fecha',
            'Caja',
            'Medio',
            'Total original',
            'Devuelto',
            'Neto',
            'Estado',
            ...methods.map((m) => m + ' neto'),
          ],
          ...this.tickets.map((s) => [
            s.id,
            new Date(s.at).toLocaleString('es-MX'),
            s.box,
            s.method,
            s.total / 100,
            credited(s) / 100,
            (s.total - credited(s)) / 100,
            saleStatus(s),
            ...methods.map((m) => netPayments(s)[m] / 100),
          ]),
        ];
    const csv = rows
      .map((row) =>
        row
          .map(
            (v) =>
              '"' +
              String(v)
                .replace(/^[=+@\-\t\r]/, "'$&")
                .replaceAll('"', '""') +
              '"',
          )
          .join(','),
      )
      .join('\r\n');
    const a = document.createElement('a');
    a.download = this.page + '.csv';
    a.href = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv' }));
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
}
