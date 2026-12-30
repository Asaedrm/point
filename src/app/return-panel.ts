import {packText} from './retail-model';
import { lineAmount, displayQty, perUnit, fromBase, toBase, scale, refundValue } from './units';
import { priced, available } from './phase3';
import { allocate, netPayments } from './payments';
import { maxTicketLines, lineLimitMessage } from './ticket-limits';
import {
  Component,
  ElementRef,
  ViewChild,
  HostListener,
  Input,
  Output,
  EventEmitter,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import {
  Sale,
  Branch,
  Line,
  Till,
  remaining,
  credited,
  money,
  Refund,
  amount,
  normalized,
  Product,
  settlement,
} from './model';

@Component({
  selector: 'pt-return-panel',
  imports: [DatePipe],
  template: `
    @if (success || sale.returned) {
      <div class="completed">
        <svg viewBox="0 0 48 48" aria-hidden="true">
          <circle cx="24" cy="24" r="24" fill="var(--success-bg)" />
          <path
            d="M13 24l7 7 15-15"
            fill="none"
            stroke="var(--green)"
            stroke-width="3"
            stroke-linejoin="round"
            stroke-linecap="round"
          />
        </svg>
        <h2>
          {{
            success?.replacement
              ? 'Cambio registrado'
              : success
                ? 'Devolución registrada'
                : hasExchange
                  ? 'Ticket ya procesado'
                  : 'Ticket ya devuelto'
          }}
        </h2>
        <p>Ticket #{{ sale.id }} · {{ sale.method }}</p>
        @if (success?.replacement) {
          <p>{{ settlement(success!.difference!) }}</p>
          <strong>{{ money(absolute(success!.difference!)) }}</strong>
        } @else {
          <strong>{{ money(success?.total ?? sale.total) }}</strong>
        }
        @if (success && sale.method === 'Mixto') {
          <p>{{ breakdown(success.total, success.difference, success) }}</p>
        }
        @if (success) {
          <p>
            @if (measured) {
              Reintegrado al inventario · {{ summary }}
            } @else {
              {{ units }} {{ units === 1 ? 'unidad reintegrada' : 'unidades reintegradas' }} al
              inventario.
            }
          </p>
          @if (success.replacement) {
            <p>Entrega {{ newSummary }}</p>
          }
          <small>{{ box.name }} · {{sale.paymentRef?.startsWith('MP-')?'Devolución con Point':sale.external?'Registro de devolución externa. Reembolsa desde tu banco o terminal.':'Operación simulada'}}</small>
          @if (!sale.returned) {
            <p>Saldo de la compra · {{ money(sale.total - credited(sale)) }}</p>
          }
        } @else {
          <p>Ya se devolvieron todas las unidades de esta compra.</p>
        }
      </div>
      @for (r of sale.refunds; track $index) {
        @if (r.replacement) {
          <button class="btn" type="button" (click)="view.emit(r.replacement)">
            Ver ticket del cambio #{{ r.replacement }}
          </button>
        }
      }
      <button type="button" class="primary" (click)="finish.emit()">Listo</button>
    } @else {
      <section>
        <div class="row">
          <h2>Ticket #{{ sale.id }}</h2>
          <b>{{ money(sale.total) }}</b>
        </div>
        <small>{{ sale.at | date: 'dd/MM/yyyy · HH:mm' }} · {{ sale.box }}</small>
        <small>{{ shop.name }} · {{ sale.method }}</small>
        @if (credited(sale)) {
          <p class="prior">Devuelto anteriormente · {{ money(credited(sale)) }}</p>
        }
      </section>
      @if (!scanning) {
        @for (r of sale.refunds; track $index) {
          @if (r.replacement) {
            <button class="link" type="button" (click)="view.emit(r.replacement)">
              Ver ticket del cambio #{{ r.replacement }}
            </button>
          }
        }
        @if (!sale.credit && !sale.external && !specialSale) {
        <div class="choices mode">
          <button type="button" [attr.aria-pressed]="!swapping" (click)="swapping = false">
            Devolución
          </button>
          <button type="button" [attr.aria-pressed]="swapping" (click)="swapping = true">Cambio</button>
        </div>
        }
        <h3>{{ swapping ? '¿Qué productos trae el cliente?' : '¿Qué quiere devolver?' }}</h3>
        <div class="choices">
          <button type="button" [attr.aria-pressed]="all" (click)="choose(true)">
            {{ credited(sale) ? 'Lo pendiente' : 'Todo' }}
          </button>
          <button type="button" [attr.aria-pressed]="!all" (click)="choose(false)">Por producto</button>
        </div>
        <div class="refund-lines">
          @for (l of sale.lines; track l.id) {
            <div class="item-return" [class.on]="count(l)" [class.disabled]="!left(sale, l)">
              <label>
                <input
                  type="checkbox"
                  [disabled]="!left(sale, l)"
                  [checked]="count(l) > 0"
                  (change)="set(l, count(l) ? 0 : l.unit ? left(sale, l) : 1)"
                />
                @if (image(l)) {
                  <img [src]="'products/' + image(l)" alt="" />
                }
                <span class="name"
                  ><b>{{ l.name }}</b
                  ><small>{{ l.pack ? packText(l) : displayQty(l,l.qty)+" × "+money(l.price)+perUnit(l) }}</small>
                  @if (left(sale, l) !== l.qty) {
                    <small class="prior">{{
                      left(sale, l)
                        ? 'Devueltas · ' +
                          displayQty(l, l.qty - left(sale, l)) +
                          ' de ' +
                          displayQty(l, l.qty)
                        : 'Ya devuelto'
                    }}</small>
                  }
                </span>
                <b>{{ money(refundValue(l, left(sale, l), count(l) || left(sale, l))) }}</b>
              </label>
              @if (left(sale, l) > 1 && count(l)) {
                <div class="row tools">
                  @if (l.unit) {
                    <label
                      >Devolver ({{ l.unit }})
                      <input
                        type="number"
                        #quantity
                        step="0.001"
                        min="0.001"
                        [max]="fromBase(l, left(sale, l))"
                        [value]="fromBase(l, count(l))"
                        (input)="returnQuantity(l, quantity)"
                      />
                    </label>
                    <small>Hasta {{ displayQty(l, left(sale, l)) }}</small>
                  } @else {
                    <small>{{ count(l) }} de {{ left(sale, l) }} uds.</small>
                    <div class="stepper">
                      <button type="button" aria-label="Restar unidad" (click)="set(l, count(l) - 1)">
                        −
                      </button>
                      <b>{{ count(l) }}</b>
                      <button
                        type="button"
                        aria-label="Sumar unidad"
                        [disabled]="count(l) >= left(sale, l)"
                        (click)="set(l, count(l) + 1)"
                      >
                        +
                      </button>
                    </div>
                  }
                  @if (count(l) < left(sale, l)) {
                    <button type="button" class="link" (click)="set(l, left(sale, l))">Todas</button>
                  }
                </div>
              }
            </div>
          }
        </div>
        <small
          >Se aplican los precios originales. Solo las unidades elegidas vuelven al inventario.</small
        >
      } @else {
        <div class="row">
          <b>Devuelve · {{ unitLabel }}</b
          ><button type="button" class="link" (click)="scanning = false">Editar selección</button>
        </div>
        <small>{{ summary }}</small>
        <label
          >Producto nuevo
          <input
            #reader
            type="search"
            placeholder="Escanea un código o escribe el nombre"
            autocomplete="off"
            [value]="query"
            (input)="query = reader.value; warning = ''"
            (keydown.enter)="$event.preventDefault(); addCode(reader.value)"
          />
        </label>
        @if (warning) {
          <p class="error" role="alert">{{ warning }}</p>
        }
        @if (query) {
          <div class="refund-lines">
            @for (p of matches; track p.id) {
              <button class="option row" type="button" (click)="addProduct(p)">
                {{ p.name }} · {{ displayQty(p, available(shop, p)) }}{{ p.unit ? '' : ' uds.'
                }}<b>{{ money(p.price) }}{{ perUnit(p) }}</b>
              </button>
            } @empty {
              <small class="pad">No hay coincidencias</small>
            }
          </div>
        }
        @if (next.length) {
          <div class="refund-lines">
            @for (l of next; track l.id) {
              <div class="item-return pad">
                <div class="row">
                  <b>{{ l.name }}</b><b>{{ money(lineAmount(l)) }}</b>
                </div>
                <div class="row">
                  <small>{{ money(l.price) }}{{ perUnit(l) || ' c/u' }}</small>
                  @if (l.unit) {
                    <label
                      >Cantidad ({{ l.unit }})
                      <input
                        #newQty
                        type="number"
                        min="0.001"
                        step="0.001"
                        [value]="fromBase(l, l.qty)"
                        [max]="fromBase(l, available(shop, productFor(l)))"
                        (input)="replaceQuantity(l, newQty)"
                      />
                    </label>
                  } @else {
                    <div class="stepper">
                      <button type="button" aria-label="Restar nuevo" (click)="removeOne(l)">−</button
                      ><b>{{ l.qty }}</b>
                      <button type="button" aria-label="Sumar nuevo" (click)="addProduct(productFor(l))">
                        +
                      </button>
                    </div>
                  }
                  <button type="button" class="link danger" (click)="removeOne(l, true)">Quitar</button>
                </div>
              </div>
            }
          </div>
        } @else {
          <small>Usa el lector de barras, el celular vinculado o el buscador.</small>
        }
      }
      <footer>
        @if (invalidReturn.size || (scanning && invalidReplacement.size)) {
          <p role="alert" class="error">
            Revisa la cantidad y las existencias. Usa hasta tres decimales.
          </p>
        }
        @if (!box.open) {
          <p role="alert" class="error">Abre la caja para confirmar.</p>
        }
        @if (scanning) {
          <div class="row">
            <small>Productos nuevos</small><b>{{ money(newTotal) }}</b>
          </div>
          <div class="row">
            <small>Valor de lo devuelto</small><b>− {{ money(total) }}</b>
          </div>
          @if (next.length) {
            <div class="row balance" aria-live="polite">
              <b>{{ settlement(difference) }} · {{ sale.method }}</b
              ><strong>{{ money(absolute(difference)) }}</strong>
            </div>
          }
          @if (sale.method === 'Mixto' && difference && next.length) {
            <p class="return-parts">{{ breakdown(total, difference) }}</p>
          }
          <button
            type="button"
            class="primary"
            [disabled]="!box.open || !next.length || !units || invalidReplacement.size > 0"
            (click)="confirm.emit({ picked, next })"
          >
            Confirmar cambio
          </button>
        } @else if (swapping) {
          <div class="row">
            <span>Valor a favor</span><strong>{{ money(total) }}</strong>
          </div>
          <button
            type="button"
            class="primary"
            [disabled]="!box.open || !units || invalidReturn.size > 0"
            (click)="start()"
          >
            Escanear producto nuevo
          </button>
        } @else {
          @if (sale.credit; as credit) {
            <div class="row"><span>Reducir deuda</span><b>{{ money(debtReduction) }}</b></div>
            @if (total - cashRefund > debtReduction) {
              <div class="row"><span>Descontar de lo condonado</span><b>{{ money(total - cashRefund - debtReduction) }}</b></div>
            }
            <div class="row"><span>Devolver en efectivo</span><strong>{{ money(cashRefund) }}</strong></div>

          } @else {
          <div class="row">
            <span>Reembolso · {{ sale.method }}</span
            ><strong>{{ money(total) }}</strong>
          </div>
          }
          @if(sale.containers?.length){<p>El depósito se devuelve al recibir los envases. Esta devolución solo cubre los productos.</p>}
          @if(hasPack){<p>Se devuelven primero las piezas sueltas. Después se prorratea el precio del paquete.</p>}
          @if(sale.paymentRef?.startsWith('MP-')){<p>Al confirmar, la parte de tarjeta quedará pendiente. En Cajas → Cobros con Point elige el ticket y confirma el reembolso. Devuelve en efectivo solo la parte indicada como efectivo.</p>}
          @if(sale.external){<p>Caja registra la devolución. Devuelve el importe desde el banco o la terminal. El dinero no se envía automáticamente.</p>}
          @if (sale.method === 'Mixto' && total) {
            <p class="return-parts">{{ breakdown(total) }}</p>
          }
          <button
            type="button"
            class="primary"
            [disabled]="!units || !box.open || invalidReturn.size > 0"
            (click)="confirm.emit({ picked })"
          >
            {{ units ? 'Confirmar devolución · ' + unitLabel : 'Selecciona productos' }}
          </button>
        }
      </footer>
    }
  `,
  styles: [
    `
      :host {
        display: grid;
        gap: 12px;
        min-width: 0;
      }
      h2,
      h3,
      p {
        margin: 0;
      }
      h2 {
        font-size: 19px;
      }
      h3 {
        font-size: 16px;
        margin-top: 4px;
      }
      section {
        padding: 15px;
        background: var(--bg);
        border-radius: 12px;
      }
      section .row {
        margin-bottom: 4px;
      }
      small {
        font-size: 13px;
        display: block;
        line-height: 1.45;
      }
      .prior {
        color: var(--green);
        margin-top: 4px;
        font-weight: 550;
      }
      .choices {
        display: grid;
        grid-template-columns: 1fr 1fr;
        border-radius: 11px;
        padding: 4px;
        background: var(--hover);
      }
      .choices button {
        min-height: 38px;
        font-weight: 600;
        color: var(--secondary);
      }
      .choices [aria-pressed='true'] {
        background: var(--surface);
        color: var(--blue);
        box-shadow: 0 1px 4px #1222501a;
        border-radius: 8px;
      }
      .mode [aria-pressed='true'] {
        color: white;
        background: var(--action);
      }
      .pad {
        padding: 12px;
      }
      .pad .row + .row {
        margin-top: 8px;
      }
      .balance {
        color: var(--blue);
      }
      .refund-lines {
        overflow-y: auto;
        max-height: clamp(125px, 32vh, 340px);
        border: 1px solid var(--line);
        border-radius: 12px;
      }
      .item-return:not(:last-child) {
        border-bottom: 1px solid var(--line);
      }
      .item-return label {
        display: flex;
        cursor: pointer;
        align-items: center;
        gap: 10px;
        padding: 12px;
        font-size: 14px;
      }
      .item-return input[type='number'] {
        height: 38px;
        max-width: 105px;
        padding-inline: 8px;
        background: var(--surface);
      }
      .item-return .row label {
        padding: 0;
        flex-wrap: wrap;
        font-size: 13px;
        gap: 4px;
      }
      .item-return .row:has(input[type='number']) {
        flex-wrap: wrap;
      }
      .item-return input[type='checkbox'] {
        width: 18px;
        height: 18px;
        min-height: 0;
        flex: none;
        accent-color: var(--blue);
      }
      .item-return img {
        width: 32px;
        height: 42px;
        object-fit: contain;
      }
      .item-return .name {
        flex: 1;
        overflow-wrap: anywhere;
      }
      .item-return .name small {
        font-weight: 400;
        margin-top: 3px;
      }
      .item-return.on {
        background: var(--pale);
      }
      .item-return.on label > b {
        color: var(--blue);
      }
      .item-return.disabled label {
        color: var(--muted);
        cursor: default;
      }
      .tools {
        padding: 0 12px 12px;
        justify-content: flex-end;
        gap: 10px;
      }
      .stepper {
        background: var(--surface);
        font-size: 16px;
      }
      .tools small {
        margin-right: auto;
      }
      footer {
        position: sticky;
        bottom: -24px;
        background: var(--surface);
        border-top: 1px solid var(--border);
        padding: 14px 0 16px;
        margin-bottom: -16px;
      }
      .return-parts {
        margin: 0 0 12px;
      }
      footer .primary {
        width: 100%;
      }
      footer .row {
        margin-bottom: 12px;
      }
      strong {
        font-size: 23px;
      }
      .completed {
        text-align: center;
        padding: 10px 6px;
      }
      .completed svg {
        width: 56px;
        margin-bottom: 12px;
      }
      .completed strong {
        display: block;
        font-size: 34px;
        margin: 16px 0;
      }
      .completed p {
        margin: 8px 0;
      }
      @media (max-width: 460px) {
        .item-return img {
          display: none;
        }
        .item-return label {
          padding: 10px;
        }
        .item-return label > b {
          font-size: 13px;
        }
      }
    `,
  ],
})
export class ReturnPanel {
  @Input({ required: true }) sale!: Sale;
  @Input({ required: true }) shop!: Branch;
  @Input({ required: true }) box!: Till;
  @Input() success?: Refund;
  @Output() confirm = new EventEmitter<{ picked: Map<number, number>; next?: Line[] }>();
  @Output() view = new EventEmitter<number>();
  @ViewChild('reader') reader?: ElementRef<HTMLInputElement>;
  swapping = false;
  scanning = false;
  next: Line[] = [];
  warning = '';
  query = '';
  settlement = settlement;
  absolute = Math.abs;
  private buffer = '';
  private last = 0;
  reset() {
    this.swapping = this.scanning = this.all = false;
    this.next = [];
    this.invalidReplacement.clear();
    this.invalidReturn.clear();
    this.picked.clear();
    this.buffer = this.query = this.warning = '';
  }
  get hasExchange() {
    return this.sale.refunds?.some((r) => r.replacement);
  }
  get summary() {
    return this.sale.lines
      .filter((l) => this.count(l))
      .map((l) => displayQty(l, this.count(l)) + ' × ' + l.name)
      .join(' · ');
  }
  get newSummary() {
    return this.next.map((l) => displayQty(l, l.qty) + ' × ' + l.name).join(' · ');
  }
  get newTotal() {
    return amount(this.next);
  }
  breakdown(total: number, difference?: number, event?: Refund) {
    if (difference === 0) return '';
    if (difference && difference > 0) return 'Cobrar en efectivo · ' + money(difference);
    const parts = allocate(event?.payments ?? netPayments(this.sale), difference ? -difference : total);
    return Object.entries(parts)
      .map(([m, v]) => m + ' ' + money(v))
      .join(' · ');
  }
  get difference() {
    return this.newTotal - this.total;
  }
  available = available;
  get matches() {
    return this.shop.products
      .filter((p) => !p.archived && normalized(p.name + ' ' + p.code).includes(normalized(this.query)))
      .slice(0, 8);
  }
  start() {
    this.scanning = true;
    this.buffer = this.warning = this.query = '';
    setTimeout(() => this.reader?.nativeElement.focus());
  }
  @HostListener('window:keydown', ['$event']) key(e: KeyboardEvent) {
    if (
      !this.scanning ||
      this.success ||
      e.target instanceof HTMLInputElement ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey
    )
      return;
    if (e.timeStamp - this.last > 180) this.buffer = '';
    this.last = e.timeStamp;
    if (e.key === 'Enter' && this.buffer) {
      e.preventDefault();
      this.addCode(this.buffer);
      this.buffer = '';
    } else if (e.key.length === 1) this.buffer += e.key;
  }
  productFor(l: Line) {
    return this.shop.products.find((p) => p.id === l.id)!;
  }
  addCode(raw: string) {
    const code = raw.trim();
    const other = /^0\d{12}$/.test(code) ? code.slice(1) : /^\d{12}$/.test(code) ? '0' + code : '';
    const active = (p: Product) => !!code && !p.archived;
    const p =
      this.shop.products.find((p) => active(p) && p.code === code) ??
      this.shop.products.find((p) => active(p) && other && p.code === other);
    return this.addProduct(p);
  }
  addProduct(p?: Product) {
    const existing = this.next.find((l) => l.id === p?.id);
    if (!existing && this.next.length >= maxTicketLines) {
      this.warning = lineLimitMessage;
      return { ok: false, message: this.warning };
    }
    this.query = '';
    if (this.reader) this.reader.nativeElement.value = '';
    this.reader?.nativeElement.focus();
    if (!p || (existing?.qty ?? 0) >= available(this.shop, p)) {
      this.warning = p
        ? 'Sin stock suficiente para ' + p.name
        : 'Código no registrado. Prueba con el nombre.';
      return { ok: false, message: this.warning };
    }
    this.warning = '';
    const qty = Math.min(available(this.shop, p), (existing?.qty ?? 0) + scale(p));
    if (existing) this.next[this.next.indexOf(existing)] = priced(this.shop, p, qty);
    else this.next.unshift(priced(this.shop, p, qty));
    return {
      ok: true,
      message: p.name,
      exchange: true,
      quantity: fromBase(p, qty),
      total: settlement(this.difference) + ' ' + money(Math.abs(this.difference)),
    };
  }
  removeOne(l: Line, all = false) {
    this.invalidReplacement.delete(l.id);
    if (all || l.qty === 1) this.next = this.next.filter((v) => v !== l);
    else
      this.next[this.next.indexOf(l)] = priced(
        this.shop,
        this.shop.products.find((p) => p.id === l.id)!,
        l.qty - 1,
      );
    this.warning = '';
    this.reader?.nativeElement.focus();
  }

  @Output() finish = new EventEmitter<void>();
  money = money;
  displayQty = displayQty;
  perUnit = perUnit;
  fromBase = fromBase;
  refundValue = refundValue;
  lineAmount = lineAmount;
  invalidReplacement = new Set<number>();
  invalidReturn = new Set<number>();
  replaceQuantity(l: Line, input: HTMLInputElement) {
    if (!input.validity.valid || !input.value) {
      this.invalidReplacement.add(l.id);
      return;
    }
    this.invalidReplacement.delete(l.id);
    this.next[this.next.indexOf(l)] = priced(
      this.shop,
      this.productFor(l),
      toBase(l, input.valueAsNumber),
    );
  }
  returnQuantity(l: Line, input: HTMLInputElement) {
    if (!input.validity.valid || !input.value) {
      this.invalidReturn.add(l.id);
      return;
    }
    this.set(l, toBase(l, input.valueAsNumber));
  }
  credited = credited;
  left = remaining;
  picked = new Map<number, number>();
  all = false;
  image(l: Line) {
    return this.shop.products.find((p) => p.id === l.id)?.image;
  }
  count(l: Line) {
    return this.picked.get(l.id) ?? 0;
  }
  choose(all: boolean) {
    if (all === this.all) return;
    this.invalidReturn.clear();
    this.all = all;
    this.picked.clear();
    if (all)
      for (const l of this.sale.lines) {
        const left = remaining(this.sale, l);
        if (left) this.picked.set(l.id, left);
      }
  }
  set(l: Line, n: number) {
    this.invalidReturn.delete(l.id);
    this.all = false;
    if (n <= 0) this.picked.delete(l.id);
    else if (n <= remaining(this.sale, l)) this.picked.set(l.id, n);
  }
  get total() {
    return this.sale.lines.reduce(
      (a, l) => a + refundValue(l, remaining(this.sale, l), this.count(l)),
      0,
    );
  }
  readonly packText=packText;
  get hasPack(){return this.sale.lines.some(l=>l.pack);}
  get specialSale(){return this.sale.paymentRef?.startsWith('MP-')||!!this.sale.containers?.length||this.sale.lines.some(l=>l.retail||l.pack);}
  get cashRefund() {
    return Math.max(0, this.total - this.debtReduction - (this.sale.credit?.waived ?? 0));
  }
  get debtReduction() {
    return Math.min(this.total, this.sale.credit?.outstanding ?? 0);
  }
  get measured() {
    return this.sale.lines.some((l) => l.unit && this.count(l));
  }
  get unitLabel() {
    if (this.measured) {
      if (this.picked.size > 1) return this.picked.size + ' productos';
      const line = this.sale.lines.find((l) => this.count(l))!;
      return displayQty(line, this.count(line));
    }
    return this.units + (this.units === 1 ? ' ud.' : ' uds.');
  }
  get units() {
    return [...this.picked.values()].reduce((a, n) => a + n, 0);
  }
}
