import {CreditFollowup} from './credit-followup';
import type {ContinuityAction} from './reserved-credit';
import {
  ChangeDetectorRef,
  ElementRef,
  Component,
  EventEmitter,
  HostListener,
  Input,
  Output,
  inject,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DatePipe } from '@angular/common';
import { Icon } from './icon';
import { installationId, money, normalized, type Till } from './model';
import { HttpFailure, type RegisterSync } from './pos-sync';
import {
  creditAmount,
  creditBlocked,
  creditCsv,
  creditDate,
  creditProof,
  creditOpening,
  creditSource,
  reversiblePayment,
  type CreditAccount,
  type CreditBook,
  type CreditDetail,
  type CreditEvent,
  type CreditPayment,
  type CreditPurchase,
} from './credit-model';

type Mode =
  'list' | 'details' | 'create' | 'edit' | 'pay' | 'adjust' | 'reschedule' | 'reverse' | 'charge';
@Component({
  selector: 'pt-credit',
  imports: [DatePipe, FormsModule, Icon,CreditFollowup],
  templateUrl: './credit.html',
  styleUrl: './credit.css',
})
export class Credit {
  @Input({ required: true }) pos!: RegisterSync;
  @Input({ required: true }) branch!: string;
  @Input({ required: true }) store!: string;
  @Input({ required: true }) till!: Till;
  @Input() continuity=false;
  @Output() followup=new EventEmitter<{command:ContinuityAction;account:number;linked:boolean}>();
  @Input() blocked = '';
  get reservation(){return this.pos.reserves.find(r=>r.branch===this.branch&&r.account===this.account?.id);}

  @Input() authorize?: (message:string)=>Promise<boolean>;
  @Input() total = 0;
  @Input() tender = 0;
  @Input() initialAccount?: number;
  @Input() revision = 0;
  @Output() charge = new EventEmitter<CreditPurchase>();
  @Output() payment = new EventEmitter<CreditPayment>();
  @Output() back = new EventEmitter<void>();
  @Output() proof = new EventEmitter<string>();

  private cd = inject(ChangeDetectorRef);
  private host=inject(ElementRef<HTMLElement>);
  private alive = true;
  private seq = 0;
  private timer?: number;
  private uncertain?: { key: string; requestId: string };
  book?: CreditBook;
  account?: CreditAccount;
  detail?: CreditDetail;
  mode: Mode = 'list';
  query = '';
  filter = 'all';
  name = '';
  limit: number | null = null;
  opening = false;
  confirmed = false;
  source = creditSource;
  get openingData() {
    return creditOpening(
      this.mode === 'create' && this.opening,
      this.confirmed,
      creditAmount(this.amount),
      creditAmount(this.limit),
      this.due,
      this.book!.today,
      this.note,
    );
  }
  paused = false;
  amount: number | null = null;
  cash: number | null = 0;
  due = '';
  note = '';
  ticket = 0;
  error = '';
  message = '';
  busy = false;
  invite?: { code: string; expires: number };
  money = money;
  date = creditDate;
  cents = creditAmount;
  get owner() {
    return this.pos.scope?.role === 'owner';
  }
  get canSell() {
    return this.pos.permits('sell') && this.pos.permits('credit');
  }
  get accounts() {
    const q = normalized(this.query);
    return (this.book?.accounts ?? []).filter(
      (a) =>
        (this.filter === 'all' || (this.filter === 'disputed'?a.disputed:this.filter === 'overdue' ? a.overdue : a.balance)) &&
        (!q || normalized(a.name + ' #' + a.id).includes(q)),
    );
  }
  get debt() {
    return this.detail?.debts.find((d) => d.ticket === this.ticket);
  }
  get latest() {
    return this.detail && reversiblePayment(this.detail);
  }
  get maximum() {
    return this.debt?.outstanding ?? this.account?.balance ?? 0;
  }
  get remainder() {
    return this.total - creditAmount(this.cash);
  }
  get stop() {
    if (!this.account || !this.book?.enabled || !this.canSell) return 'El fiado no está activo.';
    if (creditAmount(this.cash) < 0 || this.remainder < 1)
      return 'El efectivo debe ser menor al total. Usa hasta dos decimales.';
    return creditBlocked(this.account, this.remainder);
  }

  ngOnInit() {
    this.cash = this.tender / 100;
    void this.load(this.initialAccount);
  }
  ngOnChanges(changes: Record<string, unknown>) {
    // Keep the owner's open ledger up to date across tills. Never overwrite
    // a payment or a limit the operator is currently reviewing.
    if (
      changes['revision'] &&
      this.book &&
      !this.busy &&
      !this.invite &&
      !this.message &&
      !this.host.nativeElement.querySelector('pt-credit-followup details[open]') &&
      (this.mode === 'list' || this.mode === 'details')
    )
      void this.load(this.account?.id);
  }
  ngOnDestroy() {
    this.alive = false;
    clearTimeout(this.timer);
  }
  @HostListener('window:offline') offline() {
    this.seq++;
    this.book = this.detail = this.account = this.invite = undefined;
    this.mode = 'list';
    this.busy = false;
    this.error = 'Sin conexión. Vuelve a consultar la cuenta cuando tengas internet.';
    this.cd.markForCheck();
  }
  private async run(job: (active: () => boolean) => Promise<void>) {
    if (this.busy || !this.alive) return;
    if (!navigator.onLine) return this.offline();
    this.busy = true;
    this.error = '';
    const seq = ++this.seq;
    const active = () => this.alive && this.seq === seq;
    try {
      await job(active);
    } catch (e) {
      if (!active()) return;
      if (e instanceof HttpFailure && [401, 403].includes(e.status)) {
        this.book = this.account = this.invite = this.detail = undefined;
        void this.pos.sync(true);
      }
      this.error =
        e instanceof HttpFailure
          ? e.status === 409
            ? 'La cuenta cambió. Actualiza y revisa el saldo y el límite.'
            : e.message
          : 'No se pudo confirmar el resultado. Actualiza y revisa los movimientos antes de repetir.';
    } finally {
      if (active()) {
        this.busy = false;
        this.cd.markForCheck();
      }
    }
  }

  private async list(active: () => boolean, id?: number) {
    const book: CreditBook = await this.pos.call('credit-list', {}, this.branch);
    if (!active()) return;
    if (!book || !Array.isArray(book.accounts) || !/^\d{4}-\d{2}-\d{2}$/.test(book.today)) throw Error();
    this.book = book;
    this.detail = undefined;
    this.account = id ? book.accounts.find((a) => a.id === id) : undefined;
    this.mode = 'list';
    if (this.account) {
      if (this.total) this.select(this.account);
      else await this.read(active, this.account.id);
    }
  }
  load(id?: number) {
    this.invite = undefined;
    this.message = '';
    return this.run((active) => this.list(active, id));
  }
  private async read(active: () => boolean, id: number, before?: number) {
    const data: CreditDetail = await this.pos.call('credit-list', { id, before }, this.branch);
    if (!active()) return;
    if (data.account?.id !== id || !Array.isArray(data.debts) || !Array.isArray(data.events))
      throw Error();
    if (before && this.detail) {
      if (data.account.version !== this.detail.account.version) throw new HttpFailure(409);
      data.events = [...this.detail.events, ...data.events];
    }
    this.detail = data;
    if (this.book) {
      this.book.accounts = this.book.accounts.map((row) => (row.id === id ? data.account : row));
      if (data.enabled !== undefined) this.book.enabled = data.enabled;
      if (data.today) this.book.today = data.today;
    }
    this.account = data.account;
    this.mode = 'details';
  }
  older() {
    const next = this.detail?.next;
    if (next && this.account) void this.run((active) => this.read(active, this.account!.id, next));
  }
  select(a: CreditAccount) {
    this.error = this.message = '';
    this.invite = undefined;
    if (this.total) {
      this.account = a;
      this.due = creditDate(this.book!.today, 7);
      this.mode = 'charge';
    } else void this.run((active) => this.read(active, a.id));
  }
  change(mode: Mode, ticket = 0) {
    this.error = this.message = this.note = '';
    this.invite = undefined;
    this.mode = mode;
    this.ticket = ticket;
    this.amount = null;
    if (mode === 'edit' && this.account) {
      this.name = this.account.name;
      this.limit = this.account.limit / 100;
      this.paused = this.account.blocked;
    } else if (mode === 'create') {
      this.name = this.query.trim();
      this.limit = null;
      this.opening = this.confirmed = false;
      this.due = creditDate(this.book!.today, 7);
    } else if (mode === 'reschedule') {
      this.due = this.debt!.due;
    } else if (mode === 'list') {
      this.account = this.detail = undefined;
    }
  }

  write(action: string, values: object = {}) {
    if (!this.owner || this.blocked || this.busy || !this.pos.isCurrent) return;
    const a = this.account;
    const body = {
      action,
      ...(!['enable', 'create'].includes(action) && a ? { id: a.id, version: a.version } : {}),
      ...values,
    };
    const key = JSON.stringify(body);
    const requestId = this.uncertain?.key === key ? this.uncertain.requestId : installationId();
    this.uncertain = { key, requestId };
    void this.run(async (active) => {
      if(action==='adjust' && this.authorize && !(await this.authorize('Condonar parte de la deuda de esta cuenta.'))) return;
      if (!active()) return;
      const result = await this.pos.call('credit', { ...body, requestId }, this.branch);
      if (!active()) return;
      if (action === 'invite') {
        if (!/^[a-f0-9]{12}$/i.test(result?.code) || !Number.isSafeInteger(result.expires))
          throw Error();
        await this.read(active, a!.id);
        if (!active() || this.account?.linked || this.account?.invitePending === false) return;
        this.invite = result;
        clearTimeout(this.timer);
        this.timer = window.setTimeout(
          () => {
            this.invite = undefined;
            this.cd.markForCheck();
          },
          Math.max(0, result.expires - Date.now()),
        );
      } else {
        this.invite = undefined;
        this.query = '';
        await this.list(active, result.account?.id);
        if (!active()) return;
        this.message = action === 'create' ? 'Cuenta creada.' : 'Cambios guardados.';
        if (['adjust', 'reschedule'].includes(action)) void this.pos.sync(true);
      }
      this.uncertain = undefined;
    });
  }

  submit() {
    if (this.busy || this.blocked || !this.pos.isCurrent) return;
    const a = this.account;
    const limit = creditAmount(this.limit);
    if (this.mode === 'create' || this.mode === 'edit') {
      if (!this.name.trim() || limit < Math.max(1, this.mode === 'edit' ? a!.balance+(a!.reserved??0) : 0)) {
        this.error = 'Escribe un nombre y un límite positivo que cubra el saldo.';
        return;
      }
      const opening = this.openingData;
      if (opening === null) {
        this.error = 'Revisa y confirma el saldo que traes de la libreta.';
        return;
      }
      this.write(this.mode === 'create' ? 'create' : 'update', {
        name: this.name.trim(),
        limit,
        ...(opening ? { opening } : {}),
        ...(this.mode === 'edit' ? { blocked: this.paused } : {}),
      });
      return;
    }
    if (!a || !this.book) return;
    const due = this.due;
    const amount = creditAmount(this.amount);
    const note = this.note.trim();
    const target = { id: a.id, version: a.version };
    if (
      ['charge', 'reschedule'].includes(this.mode) &&
      (!due || due < this.book.today || due > creditDate(this.book.today, 365))
    )
      return;
    if (['adjust', 'pay'].includes(this.mode) && (amount < 1 || amount > this.maximum)) return;
    if (this.mode === 'charge' && !this.stop)
      this.charge.emit({ ...target, due, cash: creditAmount(this.cash) });
    if (this.mode === 'pay' && this.canSell)
      this.payment.emit({
        ...target,
        action: 'pay',
        amount,
        ...(this.ticket ? { ticket: this.ticket } : {}),
      });
    if (this.mode === 'reverse' && this.owner && this.latest?.kind === 'Abono' && note)
      this.payment.emit({ ...target, action: 'reverse', event: this.latest.id, note });
    if (this.mode === 'adjust' && this.debt && this.owner && note)
      this.write('adjust', { ticket: this.ticket, amount, note });
    if (this.mode === 'reschedule' && this.debt && this.owner && note)
      this.write('reschedule', { ticket: this.ticket, due, note });
  }
  receipt(row: CreditEvent) {
    this.proof.emit(creditProof(this.store, [row], row.balance));
  }
  download() {
    if (!this.owner || !this.book) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(
      new Blob([creditCsv(this.book.accounts)], { type: 'text/csv;charset=utf-8' }),
    );
    a.download = 'fiado-' + this.book.today + '.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }
}
