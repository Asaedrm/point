import { subtotal, lineAmount, displayQty } from '../../src/app/units';
import {
  authConfig,
  type AuthConfig,
  enrollPasskey,
  passkeyAvailable,
  removePasskeys,
} from '../../src/auth';
import { Support } from '../../admin/src/support';
import { SupportNotices } from '../../src/app/support-notices';
import { WalletAccess, type AccessPage } from './access';
import { WalletCredit } from './credit';
import { WalletDelegates } from './delegates';
import { WalletReorder } from './reorder';
import { buyerApi, connectedWallet, release } from '../../src/connection';
import { watchChanges } from '../../src/live';
import { ThemeButton } from '../../src/theme-button';
import {
  Component,
  ChangeDetectorRef,
  inject,
  HostListener,
  ViewChild,
  ElementRef,
} from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import QR from 'qrcode';
import { WalletIcon } from './icon';
import { samples, brands } from './fixtures';
import { gross, net, balances, earned, warrantyPeriod, type WalletData, type WalletTicket } from './types';
import { money, normalized } from '../../src/app/model';
import { receipt, makePdf, pdfUrl } from '../../src/app/ticket-pdf';

const key = release ? 'point.wallet.private.v1' : 'point.wallet.v1';
const fmt = (v: number, opts: Intl.DateTimeFormatOptions) => new Date(v).toLocaleString('es-MX', opts);
const color = ['#2855e6', '#20ad95', '#f5ad54', '#845ecf', '#e26a89', '#64b9df', '#a1b5ce'];
const today = new Date();
const seed = samples(today);
type PromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
type WalletPage = WalletData & { revision?: number; next?: number };
@Component({
  selector: 'point-wallet',
  imports: [Support, WalletAccess, WalletCredit, WalletDelegates, WalletReorder, ThemeButton, WalletIcon, FormsModule, NgTemplateOutlet],
  templateUrl: './wallet.html',
})
class Wallet {
  @ViewChild('sheet') sheet!: ElementRef<HTMLDialogElement>;
  cd = inject(ChangeDetectorRef);
  data?: WalletPage;
  access?: AccessPage;
  options: AuthConfig = { legacy: false, verification: false, apple: false, google: false };
  platform = false;
  private timer = 0;
  readonly login = (body: object) => this.api('login', body);
  tabs = [
    ['inicio', 'Inicio', 'wallet'],
    ['tickets', 'Tickets', 'tickets'],
    ['gastos', 'Gastos', 'chart'],
    ['cuenta', 'Cuenta', 'profile'],
  ];
  tab = 'inicio';
  modal = '';
  search = '';
  filter = 'Todas';
  busy = false;
  offline = !navigator.onLine;
  resumePending = false;
  temporary = false;
  loaded = false;
  notice = '';
  error = '';
  month = 0;
  selected?: WalletTicket;
  personalQR = '';
  refQR = '';
  installEvent?: PromptEvent;
  installed = matchMedia('(display-mode: standalone)').matches;
  money = money;
  displayQty = displayQty;
  lineAmount = lineAmount;
  paymentEntries = (t: WalletTicket) => Object.entries(t.payments ?? {});
  saving = (t: WalletTicket) =>
    t.lines.reduce(
      (total, l) => total + (subtotal(l, l.qty, l.regularPrice ?? l.price) - lineAmount(l)),
      0,
    );
  originalTotal = gross;
  net = net;
  gross = gross;
  earned = earned;
  hasProtection = (t: WalletTicket) => t.lines.some((l) => l.warrantyDays && l.activeQty);
  warrantyPeriod = warrantyPeriod;
  active = (end: number) => end >= Date.now();
  brands = brands;
  tickets: WalletTicket[] = [];
  private toastTimer = 0;
  private generation = 0;
  private polling = false;
  private stop?: () => void;
  private repeat = false;
  private returnTo?: string;
  orderStart?: string;
  readonly loyaltyRequest = (body: object) => this.privateRequest('loyalty', body);
  reorder(t: WalletTicket) {
    this.go('pedidos');
    this.orderStart = t.ref;
  }
  readonly release = release;
  readonly connected = connectedWallet;
  readonly notices = new SupportNotices();
  get privateWallet() {
    return this.connected && !!this.data?.session && !this.data.profile.demo;
  }
  readonly creditRequest = (body: object) => this.privateRequest('credit', body);
  readonly supportRequest = (path: string, body?: object) => this.privateRequest(path, body);
  private async privateRequest(path: string, body?: object) {
    const session = this.data?.session;
    if (!session || !this.privateWallet) throw 401;
    try {
      const result = await this.api(path, { ...body, session });
      if (this.data?.session !== session) throw 401;
      return result;
    } catch (status) {
      if (status === 401 && this.data?.session === session) {
        this.forget();
        this.clearSession();
        this.toast(path === 'credit'
          ? 'La sesión venció. Vuelve a ingresar para consultar tus fiados.'
          : path === 'loyalty' ? 'La sesión venció. Vuelve a entrar en tu Wallet.'
          : 'La sesión venció. Vuelve a ingresar para consultar tus casos.');
      }
      throw status;
    }
  }
  private refreshNotices() {
    if (this.privateWallet && this.tab !== 'soporte')
      void this.notices.refresh(this.supportRequest);
  }
  ngOnDestroy() {
    this.stop?.();
    clearInterval(this.timer);
  }
  get profile() {
    return this.data?.profile;
  }
  get first() {
    return this.profile?.name.split(' ')[0] ?? '';
  }
  get initials() {
    return this.profile?.name
      .split(' ')
      .slice(0, 2)
      .map((s) => s.charAt(0))
      .join('')
      .toUpperCase();
  }
  get formattedPhone() {
    const phone = this.profile?.phone ?? '';
    return phone.startsWith('52')
      ? phone.slice(2).replace(/(\d{2})(\d{4})(\d{4})/, '$1 $2 $3')
      : '+' + phone;
  }
  async ngAfterViewInit() {
    await this.configure();
    await this.restore();
    this.route();
    if (
      !release &&
      this.options.legacy &&
      !this.options.verification &&
      !this.data &&
      !this.access &&
      this.stored('wallet.signedOut') !== '1'
    )
      await this.demo();
    else if (this.data && !release) void this.refresh();
    if (!this.data && !this.access && !this.resumePending) this.go('login');
    this.loaded = true;
    this.cd.markForCheck();
    this.timer = window.setInterval(
      () => {
        if (!document.hidden && this.resumePending && navigator.onLine) {
          void this.resume();
        } else if (!document.hidden) {
          void this.refresh();
          this.refreshNotices();
        }
      },
      connectedWallet ? 30000 : 3500,
    );
  }
  private async configure() {
    const [options, platform] = await Promise.all([authConfig('wallet'), passkeyAvailable()]);
    this.options = options;
    this.platform = platform;
    this.cd.markForCheck();
  }
  private stored(name: string) {
    try {
      return localStorage.getItem(name);
    } catch {
      this.temporary = true;
      return null;
    }
  }
  private forget() {
    try {
      localStorage.removeItem(key);
    } catch {
      this.temporary = true;
    }
  }
  private async restore() {
    const raw = this.stored(key);
    if (!raw) {
      this.resumePending = false;
      return;
    }
    const id = ++this.generation;
    let saved: WalletPage;
    try {
      saved = JSON.parse(raw);
      if (!saved?.session || typeof saved.session !== 'string') throw Error();
    } catch {
      this.resumePending = false;
      this.forget();
      return;
    }
    // Only the opaque handle may survive a reload. Verify the private cookie
    // before displaying a name, QR or receipt from a prior session.
    if (release && saved.profile) {
      try {
        localStorage.setItem(key, JSON.stringify({ session: saved.session }));
      } catch {
        this.forget();
        this.temporary = true;
      }
    }
    try {
      const data = release ? await this.history(saved.session) : saved;
      if (id === this.generation) {
        this.accept(data, false);
        this.resumePending = false;
      }
    } catch (error) {
      if (id !== this.generation) return;
      // A truncated HTTP response is not evidence of an expired session.
      if (!release || (error as Error).message === 'session') {
        this.resumePending = false;
        this.forget();
        this.offline = !navigator.onLine;
      } else {
        this.offline = true;
        this.resumePending = true;
      }
    }
  }
  async resume() {
    if (!this.resumePending || this.busy) return;
    this.busy = true;
    try {
      await this.restore();
      if (!this.resumePending) this.route();
    } finally {
      this.busy = false;
      this.cd.markForCheck();
    }
  }
  @HostListener('window:hashchange') route() {
    const hash = location.hash.slice(1);
    this.access = undefined;
    if (hash === 'registro' && this.profile && !this.profile.demo) {
      this.show('qr');
      return;
    }
    if (hash === 'qr' && this.data) {
      this.show('qr');
      return;
    }
    this.close();
    const cart = /^carrito-([a-f0-9]{32})$/.exec(hash)?.[1];
    const privatePage = ['soporte', 'fiado', 'pedidos', 'delegados'].includes(hash) || !!cart;
    if (cart) this.orderStart = cart;
    else if (hash !== 'pedidos' || !this.orderStart?.startsWith('PT1')) this.orderStart = undefined;
    if (privatePage && this.connected && (!this.profile || this.profile.demo)) {
      this.access = 'login';
      this.returnTo = hash;
    } else if (hash === 'verificar' && this.profile && !this.profile.demo && !this.profile.verified) {
      this.access = 'verificar';
    } else if (hash === 'login' || hash === 'registro' || hash === 'recuperar') {
      if (!this.profile || this.profile.demo) this.access = hash;
      else history.replaceState(null, '', '#inicio');
    } else if (!this.data && this.loaded) {
      this.access = 'login';
      history.replaceState(null, '', '#login');
    }
    this.tab = this.privateWallet && privatePage
      ? (cart ? 'pedidos' : hash)
      : this.tabs.find((t) => t[0] === hash)?.[0] ?? 'inicio';
    window.scrollTo(0, 0);
  }
  go(tab: string) {
    this.close();
    this.filter = 'Todas';
    this.search = '';
    this.month = 0;
    if (location.hash !== '#' + tab) location.hash = tab;
    this.route();
  }
  @HostListener('window:beforeinstallprompt', ['$event']) installable(e: Event) {
    e.preventDefault();
    this.installEvent = e as PromptEvent;
  }
  @HostListener('window:appinstalled') installedNow() {
    this.installed = true;
    this.installEvent = undefined;
    this.close();
    this.toast('Wallet instalada');
  }
  async install() {
    if (!this.installEvent) {
      this.show('install');
      return;
    }
    await this.installEvent.prompt();
    await this.installEvent.userChoice;
    this.installEvent = undefined;
    this.cd.markForCheck();
  }
  @HostListener('window:online') online() {
    if (!this.data) void this.configure();
    if (!this.data && !this.resumePending) this.offline = false;
    this.focus();
  }
  @HostListener('window:focus') focus() {
    if (this.resumePending) void this.resume();
    void this.refresh();
    this.refreshNotices();
  }
  @HostListener('window:offline') lost() {
    this.offline = true;
  }
  async api(path: string, body: object) {
    const r = await fetch(buyerApi + path, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      redirect: 'error',
      cache: 'no-store',
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5500),
    });
    if ((path.startsWith('support/') || path === 'credit' || path === 'loyalty') && !r.ok) throw r.status;
    if (r.status === 401)
      throw Error(path === 'login' ? 'Revisa tus datos de acceso y vuelve a intentarlo.' : 'session');
    if (r.status === 429) throw Error('Demasiados intentos. Espera un minuto para volver a intentar.');
    if (path === 'login' && r.status === 409)
      throw Error('La cuenta ya está registrada. Inicia sesión o recupera tu PIN.');
    if (path === 'login' && !r.ok)
      throw Error('No se pudo completar el acceso. Revisa tus datos y los códigos de verificación.');
    if (path === 'read' && r.status === 409) throw Error('revision');
    const value = await r.json();
    if (!r.ok) throw Error(value?.error ?? 'offline');
    return value;
  }
  // The Rust API returns changed receipts and redemptions, newest revision first.
  // Publish the result to other tabs only after fetching a consistent set of pages.
  private async history(
    session: string,
    previous?: WalletPage,
    initial?: WalletPage,
  ): Promise<WalletPage> {
    const since = previous?.revision;
    try {
      const first: WalletPage = initial ?? (await this.api('read', { session, since }));
      if (first?.session !== session || !first.profile || !Array.isArray(first.tickets))
        throw Error('snapshot');
      const { revision } = first;
      if (revision == null) return first; // Bun demo returns a complete snapshot.
      if (previous && revision === since) return previous;
      const tickets = [...first.tickets];
      const redemptions = [...(first.redemptions ?? [])];
      let before = first.next;
      while (before != null) {
        const page: WalletPage = await this.api('read', { session, since, before, revision });
        if (
          page.session !== session ||
          page.revision !== revision ||
          (page.next != null && page.next >= before)
        )
          throw Error('revision');
        tickets.push(...page.tickets);
        redemptions.push(...(page.redemptions ?? []));
        before = page.next;
      }
      if (previous && since != null) {
        const refs = new Set(tickets.map((ticket) => ticket.ref));
        for (const ticket of previous.tickets) if (!refs.has(ticket.ref)) tickets.push(ticket);
        for (const redemption of previous.redemptions ?? []) redemptions.push(redemption);
      }
      return { session, profile: first.profile, revision, tickets, redemptions };
    } catch (error) {
      if ((error as Error).message === 'revision' && (initial || previous)) return this.history(session);
      throw error;
    }
  }
  // Sign out and switch accounts together across tabs sharing the same browser profile.
  @HostListener('window:storage', ['$event'])
  async accountChanged(event: StorageEvent) {
    if (event.key !== key && event.key !== null) return;
    // Drop visible receipts and any open detail when another tab switches accounts.
    let same = false;
    if (!release && this.data && event.newValue) {
      try {
        same = JSON.parse(event.newValue)?.session === this.data.session;
      } catch {
        // restore() clears malformed storage.
      }
    }
    if (!same) this.clearSession();
    await this.restore();
    if (this.data && this.access) this.go('inicio');
    this.cd.markForCheck();
  }
  accept(data: WalletPage, persist = true) {
    if (!data?.profile || !Array.isArray(data.tickets)) throw Error('snapshot');
    const changed = this.data?.profile.code !== data.profile.code || !this.personalQR;
    if (connectedWallet && (!this.stop || this.data?.session !== data.session)) {
      this.stop?.();
      this.stop = watchChanges(
        { kind: 'wallet', session: data.session },
        () => {
          if (this.polling) this.repeat = true;
          else void this.refresh();
        },
        () => {
          if (this.data?.session === data.session) this.logout();
        },
      );
    }
    const accountChanged = this.data?.session !== data.session;
    this.data = data;
    if (accountChanged) {
      this.notices.set(0);
      this.refreshNotices();
    }
    this.offline = !navigator.onLine;
    this.tickets = [...data.tickets, ...(data.profile.demo ? seed : [])].sort((a, b) => b.at - a.at);
    if (this.selected) this.selected = this.tickets.find((t) => t.ref === this.selected?.ref);
    if (persist) {
      try {
        localStorage.setItem(key, JSON.stringify(release ? { session: data.session } : data));
        this.temporary = false;
      } catch (error) {
        // Keep the verified session usable even when storage is blocked or full.
        try {
          if (release || (error as Error).name !== 'QuotaExceededError') throw error;
          // Omitting the revision forces a full reload of the demo next time.
          localStorage.setItem(
            key,
            JSON.stringify({ session: data.session, profile: data.profile, tickets: [] }),
          );
          this.toast('No hay espacio para guardar el historial sin conexión.');
        } catch {
          this.temporary = true;
          this.forget();
        }
      }
      try {
        localStorage.removeItem('wallet.signedOut');
      } catch {
        this.temporary = true;
      }
    }
    if (changed) this.personalQR = '';
    if (changed)
      void QR.toDataURL(data.profile.code, { width: 600, margin: 4, errorCorrectionLevel: 'M' }).then(
        (url) => {
          if (this.profile?.code === data.profile.code) this.personalQR = url;
          this.cd.markForCheck();
        },
      );
    this.cd.markForCheck();
  }
  async refresh(manual = false) {
    if (this.polling || !this.data) return;
    this.polling = true;
    const prior = this.data;
    try {
      const result = await this.history(prior.session, prior);
      if (this.data?.session !== prior.session) return;
      if (result === prior) {
        this.offline = false;
        if (manual) this.toast('Tus tickets están al día');
        return;
      }
      const known = new Set(prior.tickets.map((ticket) => ticket.ref));
      const fresh = result.tickets.find((ticket) => !known.has(ticket.ref));
      if (this.offline || result.revision != null || JSON.stringify(result) !== JSON.stringify(prior))
        this.accept(result);
      if (fresh) this.toast('Ticket recibido · ' + fresh.shop);
      else if (manual) this.toast('Tus tickets están al día');
    } catch (e) {
      if (this.data?.session !== prior.session) return;
      if ((e as Error).message === 'session') {
        this.logout();
        this.toast('Vuelve a ingresar con tu celular.');
      } else this.offline = true;
    } finally {
      this.polling = false;
      if (this.repeat) {
        this.repeat = false;
        void this.refresh();
      }
      this.cd.markForCheck();
    }
  }
  async demo() {
    if (this.busy) return;
    this.busy = true;
    const id = ++this.generation;
    try {
      const page: WalletPage = await this.api('demo', {});
      const result = await this.history(page.session, undefined, page);
      if (id === this.generation) {
        this.accept(result);
        if (location.hash === '#qr') this.show('qr');
        else if (this.access) this.go('inicio');
      }
    } catch {
      this.offline = true;
      this.error = 'No se pudo abrir la demo. Revisa la conexión.';
    } finally {
      this.busy = false;
      this.cd.markForCheck();
    }
  }
  async authenticated(page: WalletPage) {
    const id = ++this.generation;
    this.busy = true;
    this.error = '';
    try {
      const result = await this.history(page.session, undefined, page);
      if (id !== this.generation) return;
      this.accept(result);
      this.go(this.returnTo && this.privateWallet ? this.returnTo : 'inicio');
      this.returnTo = undefined;
      this.toast('Tu Wallet está lista');
    } catch {
      this.error = 'No pudimos abrir tus tickets. Comprueba tu conexión y vuelve a entrar.';
    } finally {
      this.busy = false;
      this.cd.markForCheck();
    }
  }
  async linked() {
    this.go('cuenta');
    if (this.data) {
      const session = this.data.session;
      try {
        const result = await this.history(session);
        if (this.data?.session === session) this.accept(result);
      } catch (error) {
        if (this.data?.session !== session) return;
        if ((error as Error).message === 'session') this.logout();
        else this.offline = true;
        this.toast('Datos verificados. Vuelve a conectar para actualizar tu cuenta.');
        return;
      }
    }
    this.toast('Datos verificados');
  }
  async passkeys(remove = false) {
    if (this.busy || !this.data || this.profile?.demo) return;
    const session = this.data.session;
    this.busy = true;
    this.error = '';
    try {
      await (remove ? removePasskeys(session) : enrollPasskey(session));
      if (this.data?.session !== session) return;
      this.close();
      this.toast(remove ? 'Llaves de acceso eliminadas' : 'Llave de acceso creada');
    } catch (e) {
      if (this.data?.session !== session) return;
      this.error =
        e instanceof Error && e.name === 'Error' && e.message.includes(' ')
          ? e.message
          : 'No pudimos completar la operación. Inténtalo de nuevo o usa tu PIN.';
    } finally {
      this.busy = false;
      this.cd.markForCheck();
    }
  }
  logout() {
    if (connectedWallet && this.data?.session)
      void this.api('logout', { session: this.data.session }).catch(() => {});
    this.forget();
    try {
      localStorage.setItem('wallet.signedOut', '1');
    } catch {
      this.temporary = true;
    }
    this.clearSession();
  }
  private clearSession() {
    this.orderStart = undefined;
    this.stop?.();
    this.stop = undefined;
    this.generation++;
    this.resumePending = false;
    this.notices.set(0);
    this.returnTo = undefined;
    this.data = undefined;
    this.personalQR = this.refQR = '';
    this.tickets = [];
    this.selected = undefined;
    this.notice = '';
    this.go('login');
  }
  show(which: string) {
    this.modal = which;
    this.error = '';
    if (!this.sheet.nativeElement.open) this.sheet.nativeElement.showModal();
    this.sheet.nativeElement.scrollTop = 0;
    this.cd.markForCheck();
  }
  backdrop(e: MouseEvent) {
    if (e.target === this.sheet.nativeElement) this.close();
  }
  close() {
    const qr = this.modal === 'qr';
    this.modal = this.error = '';
    this.selected = undefined;
    this.refQR = '';
    this.sheet?.nativeElement.close();
    if (qr && ['#registro', '#qr'].includes(location.hash))
      history.replaceState(null, '', '#' + this.tab);
  }
  toast(v: string) {
    this.notice = v;
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.notice = '';
      this.cd.markForCheck();
    }, 3200);
    this.cd.markForCheck();
  }
  date(at: number) {
    return fmt(at, { day: 'numeric', month: 'short', year: 'numeric' }).replaceAll('.', '');
  }
  when(at: number) {
    const d = new Date(at),
      ds = d.toDateString(),
      day =
        ds === today.toDateString()
          ? 'Hoy'
          : ds === new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1).toDateString()
            ? 'Ayer'
            : fmt(at, { day: 'numeric', month: 'short' }).replace('.', '');
    return day + ' · ' + fmt(at, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  }
  get visible() {
    const q = normalized(this.search.trim());
    return this.tickets.filter(
      (t) =>
        (this.filter === 'Todas' || (t.category ?? 'Otras') === this.filter) &&
        (!q || normalized(t.shop + ' ' + t.id + ' ' + t.lines.map((l) => l.name).join(' ')).includes(q)),
    );
  }
  get categories() {
    return ['Todas', ...new Set(this.tickets.map((t) => t.category ?? 'Otras'))];
  }
  get monthStart() {
    return new Date(today.getFullYear(), today.getMonth() + this.month, 1);
  }
  get monthName() {
    return fmt(+this.monthStart, { month: 'long', year: 'numeric' });
  }
  get monthly() {
    const start = this.monthStart;
    return this.tickets.filter(
      (t) => t.at >= +start && t.at < +new Date(start.getFullYear(), start.getMonth() + 1, 1),
    );
  }
  get spending() {
    return this.monthly.reduce((a, t) => a + net(t), 0);
  }
  get breakdown() {
    const totals = new Map<string, number>();
    for (const t of this.monthly) {
      const k = t.category || 'Otras';
      if (net(t)) totals.set(k, (totals.get(k) ?? 0) + net(t));
    }
    const sum = this.spending;
    return [...totals]
      .sort((a, b) => b[1] - a[1])
      .map(([name, value], i) => ({
        name,
        value,
        color: color[i % color.length],
        share: (100 * value) / sum,
      }));
  }
  get warranties() {
    return this.tickets
      .filter((t) => !t.returned)
      .flatMap((t) => {
        if (t.warranty && t.warranty > Date.now())
          return [{ ticket: t, name: t.lines[0].name, end: t.warranty, calendar: t.warranty }];
        return t.lines
          .filter((l) => l.warrantyDays && l.activeQty)
          .map((l) => ({ ticket: t, name: l.name, ...warrantyPeriod(t.at, l) }))
          .filter((w) => this.active(w.end));
      })
      .sort((a, b) => a.end - b.end);
  }
  get points() {
    return Array.from(balances(this.tickets, this.data?.redemptions).values());
  }
  async detail(t: WalletTicket) {
    this.selected = t;
    this.refQR = '';
    this.show('ticket');
    if (!t.sample) {
      const qr = await QR.toDataURL(t.ref, { width: 480, margin: 4 });
      if (this.selected === t) this.refQR = qr;
      this.cd.markForCheck();
    }
  }
  async download(t: WalletTicket) {
    this.busy = true;
    try {
      const r = receipt(
        {
          id: t.id,
          at: t.at,
          box: t.box,
          method: t.method,
          payments: t.payments,
          total: gross(t),
          received: t.received ?? gross(t),
          deposit: t.deposit,
          layawayId: t.layawayId,
          lines: t.lines.map((l, i) => ({ ...l, id: i })),
          ref: t.sample ? undefined : t.ref,
          exchangeOf: t.exchangeOf,
          allowance: t.allowance,
        },
        t.shop,
      );
      r.credited = t.credited;
      r.paid = !t.returned;
      if (earned(t)) r.points = earned(t);
      if (r.warranties) {
        r.warranties = r.warranties
          .map((w) => ({ ...w, qty: t.returned ? 0 : (t.lines[w.index].activeQty ?? w.qty) }))
          .filter((w) => w.qty > 0);
      }
      const url = pdfUrl(await makePdf({ ...r, printedName: this.profile?.name })),
        a = document.createElement('a');
      a.href = url;
      a.download = 'Cobrario-' + t.id + '.pdf';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch {
      this.error = 'No pudimos generar el PDF. Inténtalo de nuevo.';
    } finally {
      this.busy = false;
      this.cd.markForCheck();
    }
  }
}
void bootstrapApplication(Wallet).catch(console.error);
if ('serviceWorker' in navigator && window.isSecureContext)
  navigator.serviceWorker.register('/sw.js').catch(() => {});
