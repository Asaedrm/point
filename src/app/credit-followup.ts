import { Component, Input, Output, EventEmitter } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { type Till, money } from './model';
import { creditSource, creditAmount, creditDate, type CreditDetail } from './credit-model';
import { type LocalReserve, type ContinuityAction, visibleExpiry } from './reserved-credit';

@Component({
  selector: 'pt-credit-followup',
  imports: [DatePipe, FormsModule],
  templateUrl: './credit-followup.html',
  styleUrls: ['./credit.css', './credit-followup.css'],
})
export class CreditFollowup {
  @Input({ required: true }) detail!: CreditDetail;
  @Input({ required: true }) till!: Till;
  @Input({ required: true }) store!: string;
  @Input({ required: true }) today!: string;
  @Input() enabled = false;
  @Input() blocked = '';
  @Input() reserve?: LocalReserve;
  @Output() action = new EventEmitter<ContinuityAction>();
  money = money;
  source = creditSource;
  cents = creditAmount;
  date = creditDate;
  expiry = visibleExpiry;
  question = '';
  answer = '';
  message = '';
  answering?: number;
  ticket = 0;
  start = 9;
  end = 19;
  consent = false;
  amount: number | null = null;
  due = '';
  releasing = false;
  editing = false;
  get account() {
    return this.detail.account;
  }
  get target() {
    return { account: this.account.id, version: this.account.version };
  }
  get tickets() {
    const open = new Set(this.detail.cases?.filter((c) => !c.closedAt).map((c) => c.ticket));
    return [
      ...new Set([
        ...this.detail.debts.map((d) => d.ticket),
        ...this.detail.events.map((e) => e.ticket).filter((v): v is number => !!v),
      ]),
    ].filter((id) => !open.has(id));
  }
  get available() {
    const a = this.account;
    return Math.max(0, a.limit - a.balance - (a.reserved ?? 0));
  }
  get validHour() {
    return (
      Number.isInteger(this.start) &&
      this.start >= 0 &&
      this.start < 24 &&
      Number.isInteger(this.end) &&
      this.end > this.start &&
      this.end <= 24
    );
  }
  get canReserve() {
    return (
      !!this.till.open &&
      !!this.till.shiftId &&
      this.enabled &&
      !this.account.blocked &&
      !this.account.overdue &&
      !this.account.disputed &&
      this.available > 0
    );
  }
  ngOnInit() {
    this.start = this.detail.startHour ?? 9;
    this.end = this.detail.endHour ?? 19;
    this.due = creditDate(this.today, 7);
    this.ticket = this.tickets[0] ?? 0;
    this.message =
      'Hola. Te escribimos de ' +
      this.store +
      '. Tu saldo pendiente es de ' +
      money(this.account.balance) +
      ' MXN.' +
      (this.account.nextDue ? ' La fecha de pago es ' + this.account.nextDue + '.' : '') +
      ' Si ya hiciste un abono o tienes dudas, por favor avísanos. Gracias.';
  }
  setConsent(enabled: boolean) {
    if (this.blocked || (enabled && (!this.validHour || !this.consent))) return;
    this.action.emit({
      ...this.target,
      action: 'consent',
      enabled,
      startHour: enabled ? this.start : (this.detail.startHour ?? 9),
      endHour: enabled ? this.end : (this.detail.endHour ?? 19),
    });
  }
  remind() {
    if (
      this.blocked ||
      !this.detail.canRemind ||
      this.account.disputed ||
      !this.account.consent ||
      !this.account.balance ||
      !this.message.trim() ||
      this.message.trim().length > 500
    )
      return;
    this.action.emit({ ...this.target, action: 'remind', message: this.message.trim() });
  }
  reserveNow() {
    const amount = creditAmount(this.amount);
    if (
      !this.canReserve ||
      !this.till.shiftId ||
      this.blocked ||
      amount < 1 ||
      amount > this.available ||
      this.due < this.today ||
      this.due > creditDate(this.today, 365)
    )
      return;
    this.action.emit({
      ...this.target,
      action: 'reserve',
      amount,
      due: this.due,
      box: this.till.name,
      shiftId: this.till.shiftId,
    });
  }
}
