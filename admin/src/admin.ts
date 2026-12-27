import { ThemeButton } from '../../src/theme-button';
import { Component, ElementRef, HostListener, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Icon } from '../../src/app/icon';
import { Login, demoEmail } from './login';
import { Analytics } from './analytics';
import { SystemPanel, initialAlerts } from './system';
import { branchReport, merchants, report, type Days, type Merchant } from './data';
import { Area, Info, names } from './listings';
import { date, initials, money, normalize, number, stamp } from './format';

type Page = Area | 'sistema' | 'alertas' | 'auditoria';
const pages: { id: Page; label: string; icon: string; section?: string }[] = [
  { id: 'resumen', label: 'Resumen', icon: 'layout-dashboard', section: 'Plataforma' },
  { id: 'crecimiento', label: 'Crecimiento', icon: 'chart-no-axes-combined' },
  { id: 'comercios', label: 'Comercios', icon: 'store' },
  { id: 'suscripciones', label: 'Suscripciones', icon: 'credit-card' },
  { id: 'ventas', label: 'Ventas', icon: 'receipt-text', section: 'Operación' },
  { id: 'pedidos', label: 'Pedidos', icon: 'shopping-bag' },
  { id: 'inventario', label: 'Inventario', icon: 'package' },
  { id: 'wallet', label: 'Cobrario Wallet', icon: 'wallet' },
  { id: 'sistema', label: 'Estado del sistema', icon: 'monitor', section: 'Supervisión' },
  { id: 'alertas', label: 'Alertas', icon: 'bell' },
  { id: 'auditoria', label: 'Auditoría', icon: 'audit' },
];
const sessionKey = 'point.admin.demo';
const logKey = sessionKey + '.events';
const suspendedKey = sessionKey + '.suspended';
const alertsKey = sessionKey + '.alerts';
const currentPage = () => pages.find((p) => p.id === location.hash.slice(1)) ?? pages[0];

@Component({
  selector: 'point-admin',
  imports: [ThemeButton, Login, Icon, Analytics, SystemPanel, FormsModule],
  templateUrl: './admin.html',
  styleUrl: './admin.css',
})
export class Admin {
  @ViewChild(Analytics) analytics?: Analytics;
  @ViewChild('detail') detail!: ElementRef<HTMLDialogElement>;
  @ViewChild('searchDialog') searchDialog!: ElementRef<HTMLDialogElement>;
  readonly pages = pages;
  readonly merchants = merchants;
  readonly names = names;
  readonly shortcut = navigator.platform.startsWith('Mac') ? '⌘ K' : 'Ctrl K';
  initials = initials;
  stamp = stamp;
  money = money;
  number = number;
  page = currentPage();
  signedIn = !!(sessionStorage.getItem(sessionKey) || localStorage.getItem(sessionKey));
  compact = false;
  drawer = false;
  search = '';
  days: Days = 30;
  merchantId = '';
  suspended = new Set<string>(
    JSON.parse(sessionStorage.getItem(suspendedKey) ?? 'null') ??
      merchants.filter((m) => m.suspended).map((m) => m.id),
  );
  data = report(this.days, this.merchantId, this.suspended);
  events: { title: string; detail: string; at: number }[] = JSON.parse(
    sessionStorage.getItem(logKey) ?? '[]',
  );
  private reviewedIds: string[] = JSON.parse(sessionStorage.getItem(alertsKey) ?? '[]');
  alerts = initialAlerts.filter((a) => !this.reviewedIds.includes(a.id));
  info?: Info;
  confirming = false;
  branches: ReturnType<typeof branchReport> = [];

  get matches() {
    const term = normalize(this.search.trim());
    return {
      pages: pages.filter((p) => normalize(p.label).includes(term)),
      merchants: merchants.filter((m) =>
        normalize([m.name, m.city, m.id, m.owner].join(' ')).includes(term),
      ),
    };
  }

  get title() {
    return this.page.id === 'resumen' ? 'Resumen general' : this.page.label;
  }
  get period() {
    const { start, end } = this.data.current;
    return date(start) + ' – ' + date(end) + ' ' + new Date(end).getFullYear();
  }

  @HostListener('window:resize') onResize() {
    if (window.innerWidth > 960) this.drawer = false;
  }

  @HostListener('window:hashchange') navigate() {
    this.page = currentPage();
    this.drawer = false;
    this.detail?.nativeElement.close();
    this.searchDialog?.nativeElement.close();
    window.scrollTo(0, 0);
  }

  @HostListener('window:keydown', ['$event']) shortcuts(e: KeyboardEvent) {
    if (!this.signedIn) return;
    if (e.key === 'Escape') this.drawer = false;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (!this.detail.nativeElement.open) this.openSearch();
    }
  }

  login(remember: boolean) {
    (remember ? localStorage : sessionStorage).setItem(sessionKey, '1');
    this.signedIn = true;
    this.log('Inicio de sesión', demoEmail);
    this.navigate();
  }

  logout() {
    this.log('Cierre de sesión', demoEmail);
    sessionStorage.removeItem(sessionKey);
    localStorage.removeItem(sessionKey);
    this.drawer = this.compact = this.signedIn = false;
    this.days = 30;
    this.merchantId = '';
    this.refresh();
    history.replaceState(null, '', location.pathname);
    this.navigate();
  }

  log(title: string, detail: string) {
    this.events = [{ title, detail, at: Date.now() }, ...this.events].slice(0, 150);
    sessionStorage.setItem(logKey, JSON.stringify(this.events));
  }

  reviewed(remaining: typeof initialAlerts) {
    const reviewed = this.alerts.filter((a) => !remaining.includes(a));
    this.log(
      reviewed.length === 1 ? 'Alerta revisada' : 'Alertas revisadas',
      reviewed.map((a) => a.title).join(', '),
    );
    this.alerts = remaining;
    sessionStorage.setItem(
      alertsKey,
      JSON.stringify(initialAlerts.filter((a) => !remaining.includes(a)).map((a) => a.id)),
    );
  }

  setDays(value: string) {
    this.days = Number(value) as Days;
    this.refresh();
  }

  refresh() {
    this.data = report(this.days, this.merchantId, this.suspended);
  }

  export() {
    this.analytics?.export();
    this.log(
      'Exportación CSV',
      [
        this.title,
        names.get(this.merchantId) ?? 'Todos los comercios',
        this.page.id === 'inventario' ? 'Actual' : this.period,
      ].join(' · '),
    );
  }

  closeDrawer() {
    this.drawer = false;
  }

  openSearch() {
    this.search = '';
    this.drawer = false;
    this.searchDialog.nativeElement.showModal();
  }

  inspect(info: Info) {
    this.searchDialog.nativeElement.close();
    this.confirming = false;
    this.info = info;
    if ('store' in info) {
      const m = info.store;
      const data =
        this.merchantId && this.merchantId !== m.id
          ? report(this.days, m.id, this.suspended)
          : this.data;
      this.branches = branchReport(m, data.current);
    }
    const dialog = this.detail.nativeElement;
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
  }

  seeSales(id: string) {
    this.merchantId = id;
    this.refresh();
    this.detail.nativeElement.close();
    location.hash = 'ventas';
    window.scrollTo(0, 0);
  }

  toggleMerchant(m: Merchant) {
    const activate = this.suspended.has(m.id);
    if (activate) this.suspended.delete(m.id);
    else this.suspended.add(m.id);
    sessionStorage.setItem(suspendedKey, JSON.stringify([...this.suspended]));
    this.log(activate ? 'Comercio reactivado' : 'Comercio suspendido', m.name + ' · ' + m.id);
    this.refresh();
    this.confirming = false;
  }
}
