import { Component, Input, inject, ChangeDetectorRef } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DatePipe } from '@angular/common';
import { RegisterSync } from './pos-sync';
import { installationId, money, normalized } from './model';
import { creditAmount } from './credit-model';

type CardRow = {
  order: string | null;
  card: number;
  total: number;
  state: string;
  at: number;
  ticket: number | null;
  box: string;
  reference?: string;
  net?: number;
  fee?: number;
  returnedAtMatch?: number;
  returned: number;
  next: number | null;
  due: number | null;
};

@Component({
  selector: 'pt-card-ledger',
  imports: [FormsModule, DatePipe],
  styleUrl: './counter.css',
  template: `
    <div class="row">
      <strong>{{ test ? 'Terminal de prueba' : 'Mercado Pago Point' }}</strong>
      <button class="link" type="button" (click)="reload()" [disabled]="busy">Actualizar</button>
    </div>
    @if (test) {
      <small>Prueba sin movimientos de dinero real.</small>
    }
    @if (notice) {
      <p role="status">{{ notice }}</p>
    }
    @if (error) {
      <p class="error" role="alert">{{ error }}</p>
    }
    @if (selected; as r) {
      <button class="link" type="button" [disabled]="busy" (click)="selected = undefined; error = ''">
        ‹ Volver a cobros
      </button>
      <p>
        {{ r.ticket ? 'Ticket #' + r.ticket : 'Autorización sin ticket' }} · {{ r.box }} ·
        {{ r.at | date: 'dd/MM HH:mm' }}
      </p>
      <small>{{ r.order }}</small>
      <div class="row">
        Tarjeta <strong>{{ money(r.card) }}</strong>
      </div>
      @if (r.total > r.card) {
        <div class="row">
          Efectivo <strong>{{ money(r.total - r.card) }}</strong>
        </div>
      }
      @if (r.returned) {
        <div class="row">
          Ya reembolsado <strong>{{ money(r.returned) }}</strong>
        </div>
      }
      @if (r.next) {
        <p>
          El cliente recibirá {{ money(r.due!) }} en la tarjeta original. No entregues esta parte en
          efectivo. Si ya la solicitaste, revisaremos la misma devolución.
        </p>
        @if (pos.permits('refunds')) {
          <button type="button" class="primary" [disabled]="busy" (click)="submit(r)">
            Reembolsar o consultar {{ money(r.due!) }}
          </button>
        } @else {
          <p>Pide la devolución al responsable de la caja.</p>
        }
      } @else if (!r.ticket) {
        <p>Revisa la orden en la caja original. Si ya cobraron, termina la venta antes de salir.</p>
        @if (!r.order) {
          <p>
            Si el cobro aparece en Point, el cajero que lo inició puede recuperar la orden sin volver a
            cobrar.
          </p>
          <label
            >Orden de Point<input
              name="pointOrder"
              [(ngModel)]="reference"
              maxlength="51"
              placeholder="ORD…"
              autocomplete="off"
          /></label>
          <button
            type="button"
            class="primary"
            [disabled]="busy || reference.trim().length < 13"
            (click)="submit(r)"
          >
            Verificar y vincular
          </button>
        }
        @if (r.state === 'approved' && pos.scope?.role === 'owner') {
          <label
            ><input type="checkbox" name="checked" [(ngModel)]="checked" /> Revisé todas las cajas, no
            hay tickets pendientes de sincronizar y quiero cancelar el cobro.</label
          >
          <button type="button" class="btn" [disabled]="!checked || busy" (click)="submit(r)">
            Solicitar devolución de {{ money(r.card) }}
          </button>
        }
      } @else if (r.reference) {
        <p>Depósito {{ r.reference }} · Comisión {{ money(r.fee!) }} · Neto {{ money(r.net!) }}</p>
        @if (r.returned !== (r.returnedAtMatch ?? 0)) {
          <p>Revisa el cargo posterior por devolución en tu estado de cuenta.</p>
        }
      } @else if (r.returned === r.card) {
        <p>Tarjeta reembolsada por completo.</p>
      } @else if (pos.permits('finance') && pos.permits('branchSales')) {
        <p>
          Compara los {{ money(r.card - r.returned) }} de tarjeta con el movimiento confirmado en tu
          cuenta.
        </p>
        <label
          >Folio del depósito<input
            name="statement"
            [(ngModel)]="reference"
            maxlength="80"
            autocomplete="off"
        /></label>
        <label
          >Comisión total en pesos<input
            name="fee"
            [(ngModel)]="fee"
            type="number"
            min="0"
            step=".01"
            inputmode="decimal"
        /></label>
        <label
          >Neto depositado en pesos<input
            name="net"
            [(ngModel)]="net"
            type="number"
            min="0"
            step=".01"
            inputmode="decimal"
        /></label>
        <button type="button" class="primary" [disabled]="busy || !matches(r)" (click)="submit(r)">
          Confirmar cotejo
        </button>
      }
    } @else {
      <label
        >Buscar por ticket, orden o folio<input name="searchCard" type="search" [(ngModel)]="search"
      /></label>
      @for (r of rows; track r.order ?? r.at) {
        <button type="button" class="row entry" [disabled]="busy" (click)="choose(r)">
          <span
            >{{ r.ticket ? 'Ticket #' + r.ticket : r.box }} · {{ r.at | date: 'dd/MM HH:mm' }}
            <small>{{
              r.next
                ? 'Reembolso pendiente ' + money(r.due!)
                : !r.ticket
                  ? r.state === 'approved'
                    ? 'Aprobado sin ticket'
                    : 'Por confirmar'
                  : r.reference
                    ? 'Cotejado · ' + r.reference
                    : r.returned === r.card
                      ? 'Devuelto'
                      : 'Sin cotejar'
            }}</small></span
          >
          <strong>{{ money(r.card) }} ›</strong>
        </button>
      } @empty {
        <p>{{ busy ? 'Consultando…' : 'Sin cobros de tarjeta para mostrar.' }}</p>
      }
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: 12px;
      overflow-wrap: anywhere;
      min-width: 0;
    }
    .entry {
      text-align: left;
      min-height: 54px;
      width: 100%;
      gap: 12px;
    }
    .entry small {
      display: block;
    }
    .entry strong {
      white-space: nowrap;
    }
    label {
      display: grid;
      gap: 6px;
    }
    label:has(input[type='checkbox']) {
      display: flex;
      align-items: center;
    }
    input[type='checkbox'] {
      width: 24px;
      flex: none;
    }
  `,
})
export class CardLedger {
  @Input({ required: true }) pos!: RegisterSync;
  @Input({ required: true }) branch!: string;
  @Input() test = false;
  private readonly cd = inject(ChangeDetectorRef);
  readonly money = money;
  data: CardRow[] = [];
  selected?: CardRow;
  search = '';
  busy = false;
  notice = '';
  error = '';
  reference = '';
  fee: number | null = null;
  net: number | null = null;
  checked = false;
  get rows() {
    const q = normalized(this.search);
    return this.data.filter((r) =>
      normalized('#' + (r.ticket ?? '') + ' ' + (r.order ?? '') + ' ' + (r.reference ?? '')).includes(q),
    );
  }
  ngOnInit() {
    void this.reload();
  }
  choose(row: CardRow) {
    this.selected = row;
    this.notice = this.error = this.reference = '';
    this.fee = this.net = null;
    this.checked = false;
  }
  matches(r: CardRow) {
    return (
      /^[A-Za-z0-9._/-]{3,80}$/.test(this.reference.trim()) &&
      creditAmount(this.fee) >= 0 &&
      creditAmount(this.net) >= 0 &&
      creditAmount(this.fee) + creditAmount(this.net) + r.returned === r.card
    );
  }
  async reload() {
    if (this.busy) return;
    this.error = '';
    this.busy = true;
    try {
      const result = await this.pos.call('card-list', {}, this.branch);
      if (!Array.isArray(result.orders)) throw Error();
      this.data = result.orders;
      this.selected = undefined;
    } catch {
      this.error = 'No se pudieron cargar los cobros. Vuelve a consultar.';
    } finally {
      this.busy = false;
      this.cd.markForCheck();
    }
  }
  async submit(r: CardRow) {
    if (this.busy) return;
    this.error = this.notice = '';
    this.busy = true;
    try {
      if (!r.order) {
        const order = this.reference.trim().toUpperCase();
        const res = await this.pos.call('terminal/recover', { at: r.at, order }, this.branch);
        if (res.linked !== true || res.order !== order) throw Error();
        this.notice = 'Orden vinculada. Vuelve al ticket y consulta el cobro pendiente.';
      } else if (r.next) {
        const res = await this.pos.call('terminal/refund', { id: r.next }, this.branch);
        this.notice =
          res.confirmed === true && res.id === r.next
            ? 'Reembolso confirmado en tarjeta.'
            : 'Reembolso por confirmar. Consulta la misma operación.';
      } else {
        if (r.ticket ? !this.matches(r) : !this.checked) throw Error();
        await this.pos.call(
          'card-settlement',
          {
            requestId: installationId(),
            order: r.order,
            ...(r.ticket
              ? {
                  action: 'match',
                  ticket: r.ticket,
                  reference: this.reference.trim(),
                  net: creditAmount(this.net),
                  fee: creditAmount(this.fee),
                  returned: r.returned,
                }
              : { action: 'void', amount: r.card, checked: this.checked }),
          },
          this.branch,
        );
        this.notice = r.ticket
          ? 'Depósito cotejado.'
          : 'Reembolso pendiente. Abre el movimiento para enviarlo a la tarjeta.';
      }
    } catch {
      this.error =
        'No se confirmó. Vuelve a consultar este movimiento antes de intentar otra operación.';
      return;
    } finally {
      this.busy = false;
      this.cd.markForCheck();
    }
    await this.reload();
  }
}
