import { Component, EventEmitter, Input, Output, ChangeDetectorRef, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DatePipe } from '@angular/common';
import {
  money,
  normalized,
  isReceiptCode,
  type Branch,
  type Product,
  type Line,
  type Till,
} from './model';
import { type RegisterSync, remoteId } from './pos-sync';
import { creditAmount } from './credit-model';
import { available } from './phase3';
import { lineAmount } from './units';
import {
  type Container,
  type ContainerRecord,
  type ContainerReport,
  type RetailCommand,
  type Retail,
  emptyRetail,
  checkRetail,
  retailPrice,
  marginError,
  packContents,
  containerTotal,
} from './retail-model';

@Component({
  selector: 'pt-retail-config',
  imports: [FormsModule],
  templateUrl: './retail-config.html',
  styleUrls: ['./counter.css', './retail.css'],
})
export class RetailConfig {
  @Input({ required: true }) shop!: Branch;
  @Input() id?: number;
  @Input() blocked = '';
  @Output() submitConfig = new EventEmitter<RetailCommand>();
  product?: Product;
  query = '';
  money = money;
  data = emptyRetail();
  problem = '';
  get products() {
    const q = normalized(this.query);
    return this.shop.products
      .filter(
        (p) =>
          !p.archived &&
          (!q ||
            normalized(
              p.name +
                ' ' +
                p.code +
                ' ' +
                (p.retail?.plu ?? '') +
                ' ' +
                (p.retail?.packs.map((k) => k.code).join(' ') ?? ''),
            ).includes(q)),
      )
      .slice(0, 40);
  }
  ngOnInit() {
    if (this.id) this.choose(this.shop.products.find((p) => p.id === this.id));
  }
  choose(p?: Product) {
    this.problem = '';
    this.product = p;
    this.data = structuredClone(p?.retail ?? emptyRetail());
    this.data.minMargin ??= 0;
    this.data.wholesalePrice /= 100;
    this.data.deposit /= 100;
    for (const pack of this.data.packs) pack.price /= 100;
  }
  add() {
    this.data.packs.push({ name: 'Paquete', size: 6, price: (this.product!.price * 6) / 100, code: '' });
  }
  save() {
    const p = this.product;
    if (!p || !p.version || this.blocked) return;
    this.problem = '';
    try {
      const r = this.data;
      const retail = checkRetail(this.shop, p, {
        ...r,
        wholesaleQty: r.wholesaleQty ?? 0,
        wholesalePrice: creditAmount(r.wholesalePrice ?? 0),
        minMargin: r.minMargin ?? 0,
        deposit: creditAmount(r.deposit ?? 0),
        plu: r.plu.trim(),
        packs: r.packs.map((a) => ({
          ...a,
          price: creditAmount(a.price),
          code: a.code.trim(),
          name: a.name.trim(),
        })),
      });
      this.submitConfig.emit({ action: 'configure', id: p.id, version: p.version, retail });
    } catch (e) {
      this.problem = (e as Error).message;
    }
  }
}

@Component({
  selector: 'pt-pack-editor',
  imports: [FormsModule],
  styleUrls: ['./counter.css', './retail.css'],
  template: ` <b>{{ product.name }}</b>
    <label
      >Presentación<select name="packOption" [(ngModel)]="code">
        @for (v of product.retail?.packs; track v.code) {
          <option [value]="v.code">{{ v.name }} · {{ v.size }} piezas · {{ money(v.price) }}</option>
        }
      </select></label
    >
    <div class="two">
      <label
        >Paquetes<input
          type="number"
          name="packCount"
          [(ngModel)]="count"
          min="0"
          max="999999"
          step="1"
          inputmode="numeric"
      /></label>
      <label
        >Sueltas<input
          type="number"
          name="loose"
          [(ngModel)]="loose"
          min="0"
          max="999999"
          step="1"
          inputmode="numeric"
      /></label>
    </div>
    @if (preview; as l) {
      <div class="total-count">
        <span>{{ l.qty }} piezas</span><b>{{ money(amount(l)) }}</b>
      </div>
      <small>{{ money(l.price) }} por pieza suelta. {{ stock }} piezas disponibles.</small>
    } @else {
      <small>Revisa las cantidades. Hay {{ stock }} piezas disponibles.</small>
    }
    <button type="button" class="primary" [disabled]="!preview" (click)="apply()">
      Actualizar presentación
    </button>`,
})
export class PackEditor {
  @Input({ required: true }) shop!: Branch;
  @Input({ required: true }) product!: Product;
  @Input({ required: true }) line!: Line;
  @Output() changeLine = new EventEmitter<Line>();
  count = 0;
  loose = 0;
  code = '';
  money = money;
  amount = lineAmount;
  ngOnInit() {
    this.code = this.line.pack?.code ?? this.product.retail!.packs[0].code;
    this.count = this.line.pack?.count ?? 0;
    this.loose = this.line.qty - packContents(this.line);
  }
  get stock() {
    return available(this.shop, this.product);
  }
  get preview() {
    const pack = this.product.retail?.packs.find((x) => x.code === this.code);
    if (!pack || ![this.count, this.loose].every((n) => Number.isInteger(n) && n >= 0)) return;
    const qty = this.count * pack.size + this.loose;
    if (qty < 1 || qty > this.stock || qty > 999999) return;
    const line = retailPrice(
      this.shop,
      this.product,
      qty,
      this.count ? { ...pack, count: this.count } : undefined,
    );
    if (!marginError(this.product, line)) return line;
    return;
  }
  apply() {
    if (this.preview) this.changeLine.emit(this.preview);
  }
}

@Component({
  selector: 'pt-container-charge',
  imports: [FormsModule],
  templateUrl: './container-charge.html',
  styleUrls: ['./counter.css', './retail.css'],
})
export class ContainerCharge {
  @Input({ required: true }) shop!: Branch;
  @Input({ required: true }) lines!: Line[];
  @Input({ required: true }) total!: number;
  @Output() next = new EventEmitter<Container[]>();
  rows: (Container & { name: string; qty: number })[] = [];
  money = money;
  ngOnInit() {
    this.rows = this.lines.flatMap((l) => {
      const deposit = this.shop.products.find((p) => p.id === l.id)?.retail?.deposit ?? 0;
      return deposit ? [{ id: l.id, name: l.name, qty: l.qty, deposit, paid: 0, returned: 0 }] : [];
    });
  }
  get valid() {
    return (
      this.rows.length > 0 &&
      this.rows.every(
        (c) =>
          Number.isInteger(c.paid) &&
          Number.isInteger(c.returned) &&
          c.returned >= 0 &&
          c.paid >= 0 &&
          c.returned + c.paid <= c.qty,
      )
    );
  }
  get deposits() {
    return this.valid ? containerTotal(this.rows) : 0;
  }
  get pending() {
    return this.rows.reduce((n, c) => n + c.qty - c.returned - c.paid, 0);
  }
  submit() {
    if (this.valid)
      this.next.emit(
        this.rows.map(({ id, deposit, paid, returned }) => ({ id, deposit, paid, returned })),
      );
  }
}

@Component({
  selector: 'pt-container-ledger',
  imports: [FormsModule, DatePipe],
  templateUrl: './container-ledger.html',
  styleUrls: ['./retail.css', './counter.css'],
})
export class ContainerLedger {
  @Input({ required: true }) shop!: Branch;
  @Input({ required: true }) till!: Till;
  @Input({ required: true }) pos!: RegisterSync;
  @Input() ref = '';
  @Input() blocked = '';
  @Output() giveBack = new EventEmitter<RetailCommand>();
  money = money;
  problem = '';
  busy = false;
  canRefund = false;
  private cd = inject(ChangeDetectorRef);
  private alive = true;
  result?: ContainerReport;
  row?: ContainerRecord;
  paid = 0;
  pending = 0;
  review = false;
  ngOnInit() {
    this.canRefund = this.pos.permits('refunds');
    void this.read();
  }
  ngOnDestroy() {
    this.alive = false;
  }
  async read() {
    if (this.busy) return;
    this.problem = '';
    this.row = this.result = undefined;
    this.review = false;
    const ref = this.ref.trim().toUpperCase();
    if (ref && !isReceiptCode(ref)) {
      this.problem = 'Escanea el folio completo que comienza con PT1.';
      return;
    }
    this.busy = true;
    try {
      const reply: ContainerReport = await this.pos.call(
        'retail-list',
        ref ? { ref } : {},
        remoteId(this.shop),
      );
      if (!Array.isArray(reply.containers)) throw Error();
      this.result = reply;
    } catch {
      this.problem = 'No pudimos consultar envases. Revisa el folio y la conexión.';
    } finally {
      this.busy = false;
      if (this.alive) this.cd.markForCheck();
    }
  }
  choose(r?: ContainerRecord) {
    this.row = r;
    this.review = false;
    this.paid = this.pending = 0;
  }
  get valid() {
    const r = this.row;
    return (
      !!r &&
      !this.blocked &&
      this.till.open &&
      this.till.shiftId &&
      Number.isInteger(this.paid) &&
      Number.isInteger(this.pending) &&
      this.paid >= 0 &&
      this.pending >= 0 &&
      this.paid <= r.paid &&
      this.pending <= r.pending &&
      this.pending + this.paid > 0 &&
      (!this.paid || this.canRefund)
    );
  }
  submit() {
    const r = this.row;
    if (!r || !this.valid || !this.till.shiftId) return;
    this.giveBack.emit({
      action: 'return',
      id: r.id,
      ref: r.ref,
      version: r.version,
      paid: this.paid,
      pending: this.pending,
      box: this.till.name,
      shiftId: this.till.shiftId,
    });
  }
}
