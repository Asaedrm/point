import { ChangeDetectorRef, Component, HostListener, inject, Input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NgTemplateOutlet } from '@angular/common';
import { money } from '../../src/app/model';
import { displayQty, lineAmount, type PricedQuantity } from '../../src/app/units';
import { WalletIcon } from './icon';

type Account = { id: number; shop: string; balance: number; due: string | null; version: number };
type Preview = Pick<Account, 'shop' | 'version'>;
type Purchase = {
  ticket: number;
  at: number;
  total: number;
  credited: number;
  cashRefunded: number;
  original: number;
  waived: number;
  outstanding: number;
  due: string;
  lines: (PricedQuantity & { name: string; refundedQty: number })[];
};
type Movement = {
  id: number;
  at: number;
  ticket: number | null;
  amount: number;
  balance: number;
  kind: string;
};
type History = {
  consent?: boolean;
  startHour?: number;
  endHour?: number;
  cases?: {
    id: number;
    ticket: number;
    at: number;
    question: string;
    answer: string | null;
    closedAt: number | null;
  }[];
  opening?: Pick<Purchase, 'original' | 'outstanding' | 'waived' | 'due'>;
  purchases: Purchase[];
  events: Movement[];
  nextPurchase: number | null;
  nextEvent: number | null;
};

// This component is keyed by the active session. Credit never enters WalletData,
// the PWA's persisted tickets, the points calculation or the spending chart.
@Component({
  selector: 'wallet-credit',
  imports: [FormsModule, WalletIcon, NgTemplateOutlet],
  templateUrl: './credit.html',
  styleUrl: './credit.css',
})
export class WalletCredit {
  @Input({ required: true }) request!: (data: object) => Promise<any>;
  @Input() revision?: number;
  private cd = inject(ChangeDetectorRef);
  private generation = 0;
  private pending = false;
  accounts: Account[] = [];
  selected?: Account;
  history?: History;
  invite?: Preview;
  code = '';
  adding = false;
  removing = false;
  busy = false;
  loaded = false;
  error = '';
  notice = '';
  today = '';
  question = '';
  reviewing?: number;
  pendingCase(ticket: number) {
    return this.history?.cases?.find((entry) => entry.ticket === ticket && !entry.closedAt);
  }
  cancelReview() {
    this.question = '';
    this.reviewing = undefined;
  }
  money = money;
  lineAmount = lineAmount;
  displayQty = displayQty;
  private dates = new Intl.DateTimeFormat('es-MX', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  private times = new Intl.DateTimeFormat('es-MX', { hour: '2-digit', minute: '2-digit' });
  firstDue = (day: string) => this.dates.format(new Date(day + 'T12:00:00'));
  date = (at: number) => this.dates.format(at);
  when = (at: number) => this.date(at) + ' · ' + this.times.format(at);
  due = (day: string) =>
    day === this.today
      ? 'Vence hoy'
      : (day < this.today ? 'Venció el ' : 'Vence el ') + this.firstDue(day);

  ngOnChanges() {
    // The regular Wallet event stream invalidates this view, including when
    // another device removes the link. Coalesce events during a pending request.
    if (this.busy) this.pending = true;
    else this.refresh();
  }
  @HostListener('window:pagehide') clear() {
    ++this.generation;
    this.accounts = [];
    this.cancelReview();
    this.selected = this.invite = this.history = undefined;
    this.code = this.error = this.notice = '';
    this.adding = this.removing = this.loaded = this.pending = this.busy = false;
  }
  @HostListener('window:pageshow', ['$event']) restore(event: PageTransitionEvent) {
    if (event.persisted) this.refresh();
  }
  ngOnDestroy() {
    this.clear();
  }
  private async run(
    task: (generation: number) => Promise<void>,
    action: 'read' | 'preview' | 'accept' | 'unlink' | 'dispute' | 'consent' = 'read',
  ) {
    if (this.busy) return;
    this.busy = true;
    this.error = this.notice = '';
    const generation = ++this.generation;
    try {
      await task(generation);
    } catch (status) {
      if (generation !== this.generation || status === 401) return;
      const invitation = action === 'preview' || action === 'accept';
      if (action !== 'preview') {
        this.cancelReview();
        this.accounts = [];
        this.selected = this.history = undefined;
        this.loaded = this.removing = false;
      }
      this.invite = undefined;
      if (action === 'accept') this.code = '';
      if (status === 429) this.error = 'Demasiados intentos. Espera un minuto para volver a intentar.';
      else if (invitation && (status === 400 || status === 404))
        this.error = 'Ese código no es válido, ya se usó o venció. Pide uno nuevo en la tienda.';
      else if (invitation && status === 409)
        this.error = 'La cuenta cambió o ya tienes otra cuenta en esa sucursal. Actualiza tus fiados.';
      else if (status === 404 || status === 409)
        this.error = 'La cuenta cambió o se desvinculó. Actualiza tus fiados para revisar el saldo.';
      else if (action !== 'read' && action !== 'preview')
        this.error = 'No pudimos comprobar el cambio. Actualiza tus fiados antes de volver a intentar.';
      else this.error = 'No pudimos consultar tus fiados. Revisa la conexión y vuelve a intentar.';
    } finally {
      if (generation === this.generation) {
        this.busy = false;
        this.cd.markForCheck();
        if (this.pending) {
          this.pending = false;
          this.refresh();
        }
      }
    }
  }
  refresh() {
    void this.run((generation) => this.load(generation, this.selected?.id));
  }
  private async load(generation: number, id?: number) {
    const accounts: Account[] = [];
    let before: number | undefined;
    let today: string;
    do {
      const result = await this.request({ action: 'list', before });
      if (generation !== this.generation) return;
      if (!Array.isArray(result.accounts) || (before && result.next >= before)) throw Error('accounts');
      accounts.push(...result.accounts);
      today = result.today;
      before = result.next;
    } while (before);
    this.today = today;
    this.accounts = accounts;
    this.loaded = true;
    const current = accounts.find((a) => a.id === id) ?? accounts[0];
    if (!current || current.id !== this.selected?.id || current.version !== this.selected.version) {
      if (current?.id !== this.selected?.id) this.cancelReview();
      this.history = undefined;
      this.removing = false;
    }
    this.selected = current;
    if (current && !this.history) await this.details(generation, current);
  }
  choose(account: Account) {
    if (this.busy || this.selected?.id === account.id) return;
    this.cancelReview();
    this.history = undefined;
    this.removing = false;
    this.selected = account;
    void this.run((generation) => this.details(generation, account));
  }
  more() {
    const account = this.selected;
    if (account && this.history)
      void this.run((generation) => this.details(generation, account, this.history));
  }
  private async details(generation: number, { id, version }: Account, previous?: History) {
    const page: History = await this.request({
      action: 'history',
      id,
      version,
      beforePurchase: previous ? (previous.nextPurchase ?? 0) : undefined,
      beforeEvent: previous ? (previous.nextEvent ?? 0) : undefined,
    });
    if (generation !== this.generation) return;
    if (!Array.isArray(page.purchases) || !Array.isArray(page.events)) throw Error('history');
    this.history = previous
      ? {
          ...page,
          purchases: [...previous.purchases, ...page.purchases],
          events: [...previous.events, ...page.events],
        }
      : page;
  }
  setConsent(enabled: boolean) {
    if (!this.selected || this.busy) return;
    const { id, version } = this.selected;
    void this.run(async (generation) => {
      await this.request({ action: 'consent', id, version, enabled });
      if (generation !== this.generation) return;
      await this.load(generation, id);
      if (generation === this.generation)
        this.notice = enabled
          ? 'Autorizaste recordatorios de esta tienda.'
          : 'Recordatorios desactivados.';
    }, 'consent');
  }
  ask(ticket: number) {
    if (!this.selected || this.busy || this.pendingCase(ticket)) return;
    if (this.reviewing !== ticket) {
      this.question = '';
      this.reviewing = ticket;
      return;
    }
    const { id, version } = this.selected;
    const question = this.question.trim();
    if (!question || question.length > 300) return;
    void this.run(async (generation) => {
      const result = await this.request({ action: 'dispute', id, version, ticket, question });
      if (generation !== this.generation) return;
      this.cancelReview();
      await this.load(generation, id);
      if (generation === this.generation)
        this.notice = 'Aclaración #' + result.id + ' enviada a la tienda.';
    }, 'dispute');
  }
  preview() {
    if (this.busy || this.invite) return;
    this.code = this.code.replace(/[\s-]/g, '').toUpperCase();
    if (!/^[A-F0-9]{12}$/.test(this.code)) {
      this.error = 'Escribe los 12 caracteres del código que te dio la tienda.';
      return;
    }
    void this.run(async (generation) => {
      const preview = await this.request({ action: 'preview', code: this.code });
      if (generation === this.generation) this.invite = preview;
    }, 'preview');
  }
  cancelInvite() {
    this.invite = undefined;
    this.adding = false;
    this.code = this.error = '';
  }
  accept() {
    if (!this.invite) return;
    const { version } = this.invite;
    void this.run(async (generation) => {
      const result = await this.request({ action: 'accept', code: this.code, version });
      if (generation !== this.generation) return;
      this.cancelInvite();
      await this.load(generation, result.id);
      if (generation === this.generation) this.notice = 'Cuenta vinculada a tu Wallet.';
    }, 'accept');
  }
  unlink() {
    if (!this.selected || !this.removing) return;
    const { id, version } = this.selected;
    void this.run(async (generation) => {
      await this.request({ action: 'unlink', id, version });
      if (generation !== this.generation) return;
      this.selected = this.history = undefined;
      this.accounts = [];
      this.removing = false;
      await this.load(generation);
      if (generation === this.generation) this.notice = 'Se desvinculó la cuenta de tu Wallet.';
    }, 'unlink');
  }
}
