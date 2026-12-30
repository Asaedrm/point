import {
  Component,
  Input,
  Output,
  EventEmitter,
  ChangeDetectorRef,
  ElementRef,
  inject,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpFailure, RegisterSync, remoteId } from './pos-sync';
import { installationId, money, type Branch, type Till } from './model';
import { creditAmount } from './credit-model';
import { release } from '../connection';
import { pointOrigin } from '../wallet-origins';
import { Receiver } from './receiver';
import {
  exampleReceiver,
  providerState,
  receipt,
  sampleAmounts,
  quoteService,
  saveXml,
  type ProviderItem,
  type ProviderSummary,
  type FiscalDetail,
  type FiscalTask,
} from './provider-model';

@Component({
  selector: 'pt-providers',
  imports: [FormsModule, DatePipe, Receiver],
  templateUrl: './providers.html',
  styleUrls: ['./counter.css', './providers.css'],
})
export class ProviderDesk {
  @Input({ required: true }) pos!: RegisterSync;
  @Input({ required: true }) shop!: Branch;
  @Input({ required: true }) till!: Till;
  @Input({ required: true }) authorize!: (message: string) => Promise<boolean>;
  @Input() services = false;
  @Input() initialTicket?: number;
  @Input() blocked = '';
  @Output() go = new EventEmitter<string>();
  private cd = inject(ChangeDetectorRef);
  private host = inject(ElementRef<HTMLElement>);
  private live = true;
  summary?: ProviderSummary;
  detail?: FiscalDetail;
  ticket: number | null = null;
  busy = false;
  error = '';
  message = '';
  money = money;
  state = providerState;
  amounts = sampleAmounts;
  receiver = exampleReceiver();
  scenario = 'ok';
  kind: 'topup' | 'bill' | 'fund' = 'topup';
  reference = '';
  amount: number | null = 50;
  fee: number | null = 0;
  review?: NonNullable<ReturnType<typeof quoteService>>;
  cancel?: ProviderItem;
  reason = '02';
  replacement = '';
  link?: { url: string; expires: number; qr: string };
  xml?: { id: number; xml: string };
  proof = '';
  private check?: string;

  get quote() {
    return quoteService(this.kind, this.reference, creditAmount(this.amount), creditAmount(this.fee));
  }
  get jobs() {
    return (
      this.detail?.jobs ??
      this.summary?.jobs.filter((j) => (this.services ? !j.ticket : !!j.ticket)) ??
      []
    );
  }
  get ready() {
    return !!this.till.open && !!this.till.shiftId;
  }
  get locked() {
    return !!this.blocked || this.busy || !!this.check;
  }
  get pending() {
    return this.jobs.some((j) => j.state === 'pending' && j.action === 'invoice');
  }
  get collecting() {
    return this.jobs.filter((j) => j.cash && j.state === 'accepted' && !j.movement);
  }
  ngOnInit() {
    this.ticket = this.initialTicket ?? null;
    this.load(this.ticket);
  }
  ngOnDestroy() {
    this.live = false;
  }
  changeKind(k: 'bill' | 'fund' | 'topup') {
    this.kind = k;
    this.reference = '';
    this.amount = k === 'fund' ? 500 : 50;
    this.fee = 0;
    this.review = undefined;
    this.message = '';
    this.error = '';
  }
  private call(action: string, body: object) {
    if (!this.live || !this.pos.isCurrent) throw Error('Vuelve a entrar en la sucursal.');
    return this.pos.call(action, body, remoteId(this.shop));
  }
  private read(body: object = {}) {
    return this.call('providers-list', body);
  }
  private async run(work: () => Promise<void>) {
    if (this.busy) return;
    this.busy = true;
    this.error = this.message = '';
    try {
      await work();
    } catch (e) {
      this.error =
        e instanceof HttpFailure && e.status === 409
          ? 'Comprueba el saldo, el folio y el historial antes de continuar. Puede haber una solicitud previa o documentos asociados.'
          : e instanceof HttpFailure
            ? e.message
            : 'No se pudo confirmar el resultado. Actualiza y consulta el historial antes de repetir.';
    } finally {
      this.busy = false;
      if (this.live) {
        this.cd.markForCheck();
        if (this.error || this.message) this.host.nativeElement.scrollIntoView({ block: 'start' });
      }
    }
  }
  private async refresh(ticket?: number | null) {
    if (this.check) {
      const a = await this.read({ attempt: this.check });
      if (a.found) this.message = 'Solicitud recuperada · ' + this.state(a.item) + ' #' + a.item.id;
      this.check = undefined;
    }
    this.summary = await this.read();
    if (!this.summary?.enabled) {
      this.detail = undefined;
      this.error = 'Este negocio no tiene proveedor de pruebas.';
      return;
    }
    if (ticket && ticket > 0) this.detail = await this.read({ ticket });
  }
  load(ticket?: number | null) {
    return this.run(async () => {
      this.ticket = ticket ?? null;
      this.detail = this.cancel = this.xml = this.link = undefined;
      this.review = undefined;
      this.proof = '';
      await this.refresh(ticket);
    });
  }
  more() {
    return this.run(async () => {
      if (!this.summary?.next || this.detail) return;
      const more: ProviderSummary = await this.read({ before: this.summary.next });
      this.summary = { ...more, jobs: [...this.summary.jobs, ...more.jobs] };
    });
  }
  issuePart(task: FiscalTask) {
    return this.submit('' + task.action, {
      ticket: this.detail?.ticket,
      parent: task.parent,
      event: task.event,
    });
  }
  reviewService() {
    this.proof = '';
    this.review = this.quote;
  }
  service() {
    const q = this.review;
    if (!q || this.locked) return;
    return this.submit(q.action, {
      reference: q.reference,
      amount: q.amount,
      ...(q.action === 'fund'
        ? { fee: q.fee }
        : { cash: q.cash, confirmed: true, box: this.till.name, shiftId: this.till.shiftId }),
      scenario: this.scenario,
    });
  }
  collect(j: ProviderItem) {
    return this.submit('collect', {
      id: j.id,
      cash: j.cash,
      confirmed: true,
      box: this.till.name,
      shiftId: this.till.shiftId,
    });
  }
  async submit(action: string, data: object) {
    if (this.locked) return;
    return this.run(async () => {
      if (
        ['fund', 'bill', 'topup', 'cancel'].includes(action) &&
        !(await this.authorize('Autorizar la operación de prueba en ' + this.shop.name + '.'))
      )
        return;
      if (!this.live || this.blocked) return;
      const requestId = installationId();
      const journal = !['lookup', 'collect', 'link', 'revoke'].includes(action);
      let result;
      try {
        result = await this.call('providers', { ...data, action, requestId });
        if (!result?.item?.id && journal) throw Error();
      } catch (e) {
        if (e instanceof HttpFailure && e.status < 500) throw e;
        if (!journal) throw e;
        this.check = requestId;
        this.reference = '';
        this.scenario = 'ok';
        this.review = undefined;
        await this.refresh(this.detail?.ticket);
        if (!this.message)
          this.error = 'Solicitud sin confirmar. Revisa el historial antes de continuar.';
        return;
      }
      if (!this.live) return;
      this.link = undefined;
      this.xml = undefined;
      this.cancel = undefined;
      this.proof = '';
      if (action === 'link') {
        const origin = release
          ? pointOrigin
          : /^https?:\/\/(127\.0\.0\.1|localhost):\d+$/.test(location.origin)
            ? location.origin
            : 'http://127.0.0.1:4301';
        const url = origin + '/#autofactura/' + result.token;
        this.link = {
          url,
          expires: result.expires,
          qr: await (await import('qrcode')).default.toDataURL(url, { width: 450, margin: 3 }),
        };
        return;
      }
      if (action === 'revoke') {
        this.message = 'Enlace invalidado.';
        return;
      }
      const j: ProviderItem = result.item;
      this.message =
        '#' +
        j.id +
        ' · ' +
        providerState(j) +
        (j.state === 'pending' ? ' · Consulta el resultado sin volver a enviar.' : '');
      if (this.review) {
        this.review = undefined;
        this.reference = '';
        this.scenario = 'ok';
      }
      if (action === 'collect') {
        this.proof = receipt(j);
        await this.pos.sync(true);
      }
      await this.refresh(this.detail?.ticket);
    });
  }
  async copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      this.message = 'Copiado.';
    } catch {
      this.error = 'Selecciona el texto para copiarlo.';
    }
    this.cd.markForCheck();
  }
  showReceipt(j: ProviderItem) {
    this.proof = receipt(j);
    this.host.nativeElement.scrollIntoView({ block: 'start' });
  }
  document(j: ProviderItem) {
    return this.run(async () => {
      this.xml = await this.read({ download: j.id });
      this.host.nativeElement.scrollIntoView({ block: 'start' });
    });
  }
  download() {
    if (this.xml) saveXml(this.xml.xml, this.xml.id);
  }
}
