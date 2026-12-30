import { displayQty } from './units';
import { CommonModule } from '@angular/common';
import { HttpFailure, RegisterSync, remoteId } from './pos-sync';
import {
  Component,
  Input,
  Output,
  EventEmitter,
  ElementRef,
  ViewChild,
  inject,
  ChangeDetectorRef,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Icon } from './icon';
import { permits, visibleSale } from './permissions';
import { ReturnScan } from './return-scan';
import {
  type Sale,
  type initial,
  installationId,
  rewardPoints,
  normalized,
  cents,
  money,
} from './model';
import { operator, logEvent, available } from './phase3';
import {
  type Policy,
  type Claim,
  rule,
  coverage,
  savePolicy,
  saveRule,
  prepareGift,
  giftRequest,
  giftReceipt,
  UnconfirmedGift,
  finishGift,
  reasons,
  addClaim,
  closeClaim,
} from './benefits-model';
import { request, resolveWallet, flush, pending } from './wallet-bridge';

@Component({
  selector: 'point-benefits',
  imports: [CommonModule, FormsModule, Icon, ReturnScan],
  templateUrl: './benefits.html',
  styleUrl: './benefits.css',
})
export class Benefits {
  @Input() pos?: RegisterSync;
  @Input({ required: true }) state!: ReturnType<typeof initial>;
  @Input({ required: true }) page!: string;
  @Input({ required: true }) current!: (state?: ReturnType<typeof initial>) => boolean;
  @Input() ticket?: number;
  @Output() saved = new EventEmitter<string>();
  @ViewChild('popup') popup!: ElementRef<HTMLDialogElement>;
  cd = inject(ChangeDetectorRef);
  money = money;
  displayQty = displayQty;
  get giftOptions() {
    return this.products.filter((p) => !p.unit);
  }
  coverage = coverage;
  reasons = reasons;
  section = 'Coberturas';
  sections = ['Coberturas', 'Solicitudes', 'Productos'];
  modal = '';
  query = '';
  error = '';
  info = '';
  busy = false;
  reward = 0;
  target = 0;
  productId = 0;
  active = true;
  points = 0;
  private token = '';
  private revision = 0;
  private opened?: number;
  private last = '';
  selected?: Sale;
  lineId = 0;
  reason = reasons[0];
  currentClaim?: Claim;
  policy: Policy = { productId: 0, days: 30, terms: '' };
  edit = false;
  get shop() {
    return this.state.branches[this.state.active];
  }
  get sales() {
    const employee = operator(this.state);
    const user = this.pos?.scope?.user ?? String(this.state.operator);
    return this.shop.sales.filter((sale) => visibleSale(employee, user, sale));
  }
  get visibleClaims() {
    const tickets = new Set(this.sales.map((s) => s.id));
    return (this.shop.claims ?? []).filter((c) => tickets.has(c.ticket));
  }
  get sell() {
    return permits(operator(this.state), 'sell');
  }
  get manage() {
    return permits(operator(this.state), 'promotions');
  }
  get products() {
    return this.shop.products.filter((p) => !p.archived);
  }
  get program() {
    return rule(this.shop);
  }
  get gift() {
    return this.products.find((p) => p.id === this.program.gift);
  }
  get stock() {
    return this.gift ? available(this.shop, this.gift) : 0;
  }
  get openClaims() {
    return this.visibleClaims.filter((c) => c.status === 'En revisión').length ?? 0;
  }
  get given() {
    return this.shop.gifts ?? [];
  }
  get spent() {
    return this.given.reduce((n, g) => n + g.points, 0);
  }
  get totalPoints() {
    return this.sales.reduce((sum, s) => sum + rewardPoints(s), 0);
  }
  get records() {
    const q = normalized(this.query);
    return this.sales.filter(
      (s) =>
        s.lines.some((l) => l.warrantyDays) &&
        (!q ||
          s.ref === this.query.trim().toUpperCase() ||
          normalized(
            '#' +
              s.id +
              ' ' +
              s.lines
                .filter((l) => l.warrantyDays)
                .map((l) => l.name)
                .join(' '),
          ).includes(q)),
    );
  }
  get policies() {
    return (this.shop.policies ?? []).filter((p) =>
      normalized(this.name(p.productId)).includes(normalized(this.query)),
    );
  }
  get claims() {
    return this.visibleClaims.filter((c) =>
      normalized('G' + c.id + ' #' + c.ticket + ' ' + c.name + ' ' + c.status).includes(
        normalized(this.query),
      ),
    );
  }
  get ready() {
    return !!this.gift && this.stock > 0 && this.program.active;
  }
  name(id: number) {
    return this.shop.products.find((p) => p.id === id)?.name ?? 'Producto';
  }
  ngOnChanges() {
    const id = this.page + '-' + this.state.active + '-' + this.state.operator;
    if (id !== this.last) {
      this.dismiss();
      this.last = id;
      this.opened = undefined;
      this.changeSection('Coberturas');
      this.info = '';
    }
    if (this.ticket && this.ticket !== this.opened && this.page === 'garantias') {
      this.opened = this.ticket;
      const s = this.sales.find((s) => s.id === this.ticket);
      setTimeout(() => {
        if (s && this.popup?.nativeElement.isConnected && this.sales.includes(s)) {
          this.inspect(s);
          this.cd.markForCheck();
        }
      });
    }
  }
  ngOnDestroy() {
    this.dismiss();
  }
  changeSection(value: string) {
    this.section = value;
    this.query = '';
    this.error = '';
  }
  show(name: string) {
    this.modal = name;
    this.error = '';
    const node = this.popup.nativeElement;
    if (!node.open) node.showModal();
    node.scrollTop = 0;
    setTimeout(() => node.querySelector<HTMLElement>('[data-focus]')?.focus());
  }
  dismiss() {
    this.revision++;
    this.modal = this.error = this.token = '';
    this.busy = false;
    this.popup?.nativeElement.close();
  }
  check(manager = false) {
    if (!this.current(this.state))
      throw Error('Otra ventana modificó la caja. Actualiza la página para continuar.');
    if (manager ? !this.manage : !this.sell) throw Error('Solicita ayuda al encargado.');
  }
  save(action: string, perform: () => string, manager = true) {
    try {
      this.check(manager);
      const detail = perform();
      logEvent(this.state, action, detail);
      this.saved.emit(action);
      this.dismiss();
    } catch (e) {
      this.error = (e as Error).message;
    }
  }
  configure() {
    const r = this.program;
    this.reward = r.step / 100;
    this.target = r.threshold;
    this.productId = this.gift?.id ?? this.products[0]?.id ?? 0;
    this.active = r.active;
    this.show('Programa de puntos');
  }
  saveProgram() {
    this.save('Programa actualizado', () => {
      saveRule(this.shop, {
        active: this.active,
        threshold: this.target,
        gift: this.productId,
        step: cents(this.reward),
      });
      return this.active
        ? '1 punto por ' +
            money(cents(this.reward)) +
            ' · ' +
            this.target +
            ' pts por ' +
            this.name(this.productId)
        : 'Pausado';
    });
  }
  async identify(value: string) {
    if (this.busy) return;
    const revision = ++this.revision;
    this.busy = true;
    this.error = '';
    try {
      this.check();
      const index = this.state.active;
      if (this.pos) {
        await this.pos.sync();
        if (this.pos.queue.length) throw Error();
      } else await flush();
      if (revision !== this.revision) return;
      if (this.sales.some((s) => s.wallet && pending(s))) {
        this.error =
          'Hay tickets pendientes de envío. Recupera la conexión con Wallet antes de consultar el saldo.';
        return;
      }
      const link = this.pos
        ? await this.pos.call('resolve', { value }, remoteId(this.shop))
        : await resolveWallet(value, index);
      if (revision !== this.revision) return;
      if (!link) {
        this.error = 'No encontramos esa Wallet. Revisa el número o el QR.';
        return;
      }
      if (link.delegated === 'purchase') {
        this.error = 'Este QR es para comprar. Pide un código nuevo de canje al autorizado.';
        return;
      }
      const [{ points }, latest] = this.pos
        ? await Promise.all([
            this.pos.call('balance', {token:link.token}, remoteId(this.shop)),
            this.pos.call('reward-rule', undefined, remoteId(this.shop)),
          ])
        : [await request<{ points: number }>('balance', link), undefined];
      if (revision !== this.revision) return;
      if (this.pos) {
        const r = this.program;
        if (
          r.active !== latest?.active ||
          (r.active &&
            (this.pos.productId(this.shop, r.gift) !== latest.gift ||
              r.step !== latest.step ||
              r.threshold !== latest.threshold))
        ) {
          this.dismiss();
          this.error = 'El programa cambió. Sincroniza la caja y vuelve a consultar el saldo.';
          void this.pos.sync(true);
          return;
        }
        // A rule just saved here may not yet have its assigned version in the
        // local snapshot. Capture the one the customer is about to confirm.
        if (this.shop.rewardRule) this.shop.rewardRule.version = latest.version;
      }
      this.points = points;
      this.token = link.token;
      this.show('Saldo de puntos');
    } catch {
      if (revision === this.revision)
        this.error = 'No pudimos consultar el saldo. Comprueba la conexión con Wallet.';
    } finally {
      if (revision === this.revision) {
        this.busy = false;
        this.cd.markForCheck();
      }
    }
  }
  async redeem() {
    if (this.busy) return;
    const revision = ++this.revision;
    this.busy = true;
    this.error = '';
    try {
      this.check();
      const branch = this.shop;
      if (!branch.pendingGift) {
        prepareGift(
          branch,
          installationId(),
          this.token,
          this.points,
          this.pos?.productId(branch, this.program.gift),
        );
        this.saved.emit('Unidad reservada para canje');
        if (this.shop !== branch || !this.current(this.state))
          throw Error('No se pudo reservar la unidad. Actualiza la caja.');
      }
      const attempt = branch.pendingGift!;
      const { id, token, points, product } = attempt;
      const result: {
        ok: boolean;
        points: number;
        confirmed?: { product: string; redemption: string };
      } = this.pos
        ? await this.pos
            .call('gifts', giftRequest(attempt), remoteId(branch))
            .then((receipt) => giftReceipt(attempt, receipt))
            .catch((error) => {
              if (error instanceof HttpFailure && [400, 404, 409, 422].includes(error.status))
                return { ok: false, points: 0 };
              throw error;
            })
        : await request<{ ok: boolean; points: number }>('redeem', {
            id,
            token,
            points,
            product,
            shop: branch.name,
          });
      if (revision !== this.revision || branch !== this.shop) return;
      this.check();
      if (typeof result?.ok !== 'boolean') throw Error('Respuesta incompleta');
      const gift = finishGift(branch, id, result.ok, result.confirmed);
      if (result.ok)
        logEvent(this.state, 'Canje de puntos', gift.product + ' · ' + gift.points + ' pts');
      this.saved.emit(result.ok ? 'Canje registrado' : 'Canje rechazado');
      if (this.shop !== branch) throw Error('No se pudo guardar el resultado del canje.');
      this.check();
      this.dismiss();
      if (this.pos && !result.ok) {
        this.error =
          'No se autorizó el canje. Revisa el regalo, el saldo y las existencias antes de volver a confirmar.';
        void this.pos.sync(true);
        return;
      }
      this.info = result.ok
        ? 'Entrega 1 × ' +
          gift.product +
          ' por ' +
          gift.points +
          ' pts. Quedan ' +
          result.points +
          ' puntos en la Wallet.'
        : 'Saldo insuficiente. La unidad volvió al inventario.';
    } catch (e) {
      if (revision === this.revision) {
        this.dismiss();
        this.error =
          this.shop.pendingGift && !(e instanceof UnconfirmedGift)
            ? 'Canje pendiente de verificación. La unidad está reservada. Reintenta al recuperar la conexión.'
            : (e as Error).message;
      }
    } finally {
      this.busy = false;
      this.cd.markForCheck();
    }
  }
  editPolicy(p?: Policy) {
    this.edit = !!p;
    this.policy = p
      ? { ...p }
      : {
          productId:
            this.products.find((x) => !this.shop.policies?.some((v) => v.productId === x.id))?.id ??
            this.products[0]?.id ??
            0,
          days: 30,
          terms: 'Cubre defectos de fabricación. Presenta este ticket en la tienda.',
        };
    this.show(p ? 'Editar garantía' : 'Nueva garantía');
  }
  applyPolicy() {
    this.save('Garantía guardada', () => {
      if (!this.edit && this.shop.policies?.some((p) => p.productId === this.policy.productId))
        throw Error('Ya hay una garantía para este producto. Edita la existente.');
      savePolicy(this.shop, this.policy);
      this.changeSection('Productos');
      return this.name(this.policy.productId) + ' · ' + this.policy.days + ' días';
    });
  }
  retire() {
    this.save('Garantía desactivada', () => {
      this.shop.policies = this.shop.policies?.filter((p) => p.productId !== this.policy.productId);
      return this.name(this.policy.productId);
    });
  }
  scan(code: string) {
    const sale = this.sales.find((s) => s.ref === code);
    if (!sale) this.error = 'No encontramos este ticket en la sucursal.';
    else if (!coverage(sale).length) this.error = 'La compra no incluía productos con garantía.';
    else this.inspect(sale);
  }
  inspect(s: Sale) {
    this.selected = s;
    this.show('Garantías del ticket');
  }
  pending(productId: number) {
    return this.shop.claims?.find(
      (c) => c.productId === productId && c.ticket === this.selected?.id && c.status === 'En revisión',
    );
  }
  start(productId: number) {
    this.lineId = productId;
    this.reason = reasons[0];
    this.show('Solicitar garantía');
  }
  submitClaim() {
    this.save(
      'Solicitud de garantía',
      () => {
        const c = addClaim(this.shop, this.selected!, this.lineId, this.reason);
        this.changeSection('Solicitudes');
        return 'G' + c.id + ' · #' + c.ticket + ' · ' + c.name + ' · ' + c.reason;
      },
      false,
    );
  }
  review(c: Claim) {
    this.currentClaim = c;
    this.show('Revisar solicitud');
  }
  resolve(accept: boolean) {
    this.save(accept ? 'Garantía aceptada' : 'Garantía rechazada', () => {
      const c = this.currentClaim!;
      closeClaim(this.shop, c, accept);
      return 'G' + c.id + ' · #' + c.ticket + ' · ' + c.name;
    });
  }
}
