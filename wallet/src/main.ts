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
import { gross, net, balances, earned, expires, type WalletData, type WalletTicket } from './types';
import { money, normalized, phoneKey } from '../../src/app/model';
import { receipt, makePdf, pdfUrl } from '../../src/app/ticket-pdf';

const key = 'point.wallet.v1';
const fmt = (v: number, opts: Intl.DateTimeFormatOptions) => new Date(v).toLocaleString('es-MX', opts);
const color = ['#2855e6', '#20ad95', '#f5ad54', '#845ecf', '#e26a89', '#64b9df', '#a1b5ce'];
const today = new Date();
const seed = samples(today);
type PromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
@Component({
  selector: 'point-wallet',
  imports: [WalletIcon, FormsModule, NgTemplateOutlet],
  templateUrl: './wallet.html',
})
class Wallet {
  @ViewChild('sheet') sheet!: ElementRef<HTMLDialogElement>;
  cd = inject(ChangeDetectorRef);
  data: WalletData | undefined = JSON.parse(localStorage.getItem(key) ?? 'null') ?? undefined;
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
  phone = '';
  name = '';
  pin = '';
  step = 0;
  busy = false;
  offline = !navigator.onLine;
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
  paymentEntries = (t: WalletTicket) => Object.entries(t.payments ?? {});
  saving = (t: WalletTicket) =>
    t.lines.reduce((total, l) => total + ((l.regularPrice ?? l.price) - l.price) * l.qty, 0);
  originalTotal = gross;
  net = net;
  gross = gross;
  earned = earned;
  hasProtection = (t: WalletTicket) => t.lines.some((l) => l.warrantyDays && l.activeQty);
  expires = expires;
  active = (end: number) => end >= Date.now();
  brands = brands;
  tickets: WalletTicket[] = [];
  private toastTimer = 0;
  private generation = 0;
  private polling = false;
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
    await Promise.resolve();
    if (this.data) this.accept(this.data, false);
    this.route();
    if (!this.data && !this.modal && localStorage.getItem('wallet.signedOut') !== '1') await this.demo();
    else if (this.data) void this.refresh();
    this.loaded = true;
    this.cd.markForCheck();
    window.setInterval(() => {
      if (!document.hidden) void this.refresh();
    }, 3500);
  }
  @HostListener('window:hashchange') route() {
    const hash = location.hash.slice(1);
    if (hash === 'registro') {
      if (this.profile && !this.profile.demo) this.show('qr');
      else this.login();
      return;
    }
    if (hash === 'qr' && this.data) {
      this.show('qr');
      return;
    }
    this.tab = this.tabs.find((t) => t[0] === hash)?.[0] ?? 'inicio';
    this.close();
  }
  go(tab: string) {
    this.close();
    this.tab = tab;
    this.filter = 'Todas';
    this.search = '';
    this.month = 0;
    if (location.hash !== '#' + tab) location.hash = tab;
    window.scrollTo(0, 0);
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
  @HostListener('window:online') @HostListener('window:focus') online() {
    void this.refresh();
  }
  @HostListener('window:offline') lost() {
    this.offline = true;
  }
  async api(path: string, body: object) {
    const r = await fetch('/mock/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5500),
    });
    if (r.status === 401) throw Error('session');
    const value = await r.json();
    if (!r.ok) throw Error(value?.error ?? 'offline');
    return value;
  }
  // Sign out and switch accounts together across tabs sharing the same browser profile.
  @HostListener('window:storage', ['$event'])
  accountChanged(event: StorageEvent) {
    if (event.key !== key) return;
    const data: WalletData | null = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (!data) {
      this.clearSession();
      return;
    }
    if (data.session !== this.data?.session) this.clearSession();
    this.accept(data, false);
  }
  accept(data: WalletData, persist = true) {
    const changed = this.data?.profile.code !== data.profile.code || !this.personalQR;
    this.data = data;
    this.offline = !navigator.onLine;
    this.tickets = [...data.tickets, ...(data.profile.demo ? seed : [])].sort((a, b) => b.at - a.at);
    if (this.selected) this.selected = this.tickets.find((t) => t.ref === this.selected?.ref);
    if (persist) {
      localStorage.setItem(key, JSON.stringify(data));
      localStorage.removeItem('wallet.signedOut');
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
      const result: WalletData = await this.api('read', { session: prior.session });
      if (this.data?.session !== prior.session) return;
      const fresh = result.tickets.find((t) => !prior.tickets.some((old) => old.ref === t.ref));
      if (this.offline || JSON.stringify(result) !== JSON.stringify(prior)) this.accept(result);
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
      this.cd.markForCheck();
    }
  }
  async demo() {
    if (this.busy) return;
    this.busy = true;
    const id = ++this.generation;
    try {
      const result = await this.api('demo', {});
      if (id === this.generation) {
        this.accept(result);
        if (location.hash === '#qr') this.show('qr');
        else if (this.modal === 'login') this.go('inicio');
      }
    } catch {
      this.offline = true;
      this.error = 'No se pudo abrir la demo. Revisa la conexión.';
    } finally {
      this.busy = false;
      this.cd.markForCheck();
    }
  }
  get demoNumber() {
    return phoneKey(this.phone) === '525512345678';
  }
  login() {
    this.step = 0;
    this.phone = this.name = this.pin = '';
    this.show('login');
  }
  async submit() {
    if (this.busy) return;
    this.error = '';
    if (!phoneKey(this.phone)) {
      this.error = 'Escribe tu celular de 10 dígitos o incluye el prefijo internacional.';
      return;
    }
    if (!this.step) {
      this.step = 1;
      return;
    }
    if (!/^\d{6}$/.test(this.pin)) {
      this.error = 'Escribe un PIN de seis dígitos.';
      return;
    }
    if (this.step === 2 && !this.name.trim()) {
      this.error = 'Escribe tu nombre.';
      return;
    }
    this.busy = true;
    const id = ++this.generation;
    try {
      const v = await this.api('login', { phone: this.phone, name: this.name, pin: this.pin });
      if (id !== this.generation) return;
      if (v.invalidPin || v.reservedPin) {
        this.step = 1;
        this.pin = '';
        this.error = v.reservedPin
          ? '123456 está reservado para la cuenta de ejemplo. Elige otro PIN.'
          : 'Revisa tu número y tu PIN.';
        return;
      }
      if (v.needsName) {
        this.step = 2;
        return;
      }
      this.accept(v);
      this.go('inicio');
      this.toast('Tu Wallet está lista');
    } catch {
      this.error = 'No se pudo conectar. Vuelve a intentarlo.';
    } finally {
      this.busy = false;
      this.cd.markForCheck();
    }
  }
  logout() {
    localStorage.removeItem(key);
    localStorage.setItem('wallet.signedOut', '1');
    this.clearSession();
  }
  private clearSession() {
    this.generation++;
    this.data = undefined;
    this.personalQR = this.refQR = '';
    this.tickets = [];
    this.selected = undefined;
    this.phone = this.name = this.pin = this.notice = '';
    this.go('inicio');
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
    if (this.modal === 'login') {
      this.generation++;
      this.phone = this.name = this.pin = '';
    }
    this.modal = this.error = '';
    this.selected = undefined;
    this.refQR = '';
    this.sheet?.nativeElement.close();
    if (['#registro', '#qr'].includes(location.hash)) history.replaceState(null, '', '#' + this.tab);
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
          return [{ ticket: t, name: t.lines[0].name, end: t.warranty }];
        return t.lines
          .filter((l) => l.warrantyDays && l.activeQty)
          .map((l) => ({ ticket: t, name: l.name, end: expires(t.at, l.warrantyDays!) }))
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
      a.download = 'Point-' + t.id + '.pdf';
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
const isStore = () => location.hash.startsWith('#tienda/');
const storeMode = isStore();
if (storeMode) {
  void import('./storefront')
    .then(({ StorefrontPage }) => bootstrapApplication(StorefrontPage))
    .catch(console.error);
} else bootstrapApplication(Wallet).catch(console.error);
window.addEventListener('hashchange', () => {
  if (storeMode || isStore()) location.reload();
});
if ('serviceWorker' in navigator && window.isSecureContext)
  navigator.serviceWorker.register('/sw.js').catch(() => {});
