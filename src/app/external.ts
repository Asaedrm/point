import { Component, ChangeDetectorRef, EventEmitter, Input, Output, inject } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Icon } from './icon';
import { money } from './model';
import { type RegisterSync } from './pos-sync';
import { type CatalogError } from './counter-catalog';
import {
  type ExternalMethod,
  type ExternalRow,
  type ExternalDraft,
  type ExternalRecord,
  type StatementPreview,
  validReference,
  methodLabel,
  parseStatement,
  validStatement,
  statementTemplate,
} from './external-model';

@Component({
  selector: 'pt-external-payment',
  imports: [FormsModule, Icon],
  template: `<form (ngSubmit)="submit()" autocomplete="off" ngNativeValidate>
    <button class="link" type="button" (click)="back.emit()">‹ Volver al cobro</button>
    <div class="total-count">
      <span>Pago recibido fuera de Caja</span><b>{{ money(total) }}</b>
    </div>
    <div class="buttons" aria-label="Medio de pago">
      @for (m of methods; track m) {
        <button
          type="button"
          class="btn"
          [class.active]="m === method"
          [attr.aria-pressed]="method === m"
          (click)="method = m; checked = false; reference = ''"
        >
          <pt-icon [name]="m === 'Tarjeta' ? 'credit-card' : 'landmark'" />{{ label(m) }}
        </button>
      }
    </div>
    <label
      >{{ method === 'Tarjeta' ? 'Folio de la terminal externa' : 'Referencia bancaria' }}
      <input
        name="externalReference"
        data-focus
        maxlength="80"
        minlength="3"
        autocapitalize="none"
        spellcheck="false"
        required
        [(ngModel)]="reference"
        (ngModelChange)="checked = false"
        placeholder="Referencia única"
      />
    </label>
    @if (reference && !valid(reference.trim())) {
      <small class="danger">Usa de 3 a 80 letras sin acentos, dígitos o . - _ /</small>
    }
    <p>
      {{
        method === 'Tarjeta'
          ? 'Consulta en la terminal que la operación esté aprobada.'
          : 'Verifica el depósito en la cuenta del negocio. Una captura del cliente no acredita el pago.'
      }}
    </p>
    <label class="confirmation"
      ><input name="verifiedExternal" type="checkbox" required [(ngModel)]="checked" />
      {{
        method === 'Tarjeta'
          ? 'Verifiqué en la terminal el cobro de '
          : 'Verifiqué en el banco el depósito de '
      }}{{ money(total) }}.
    </label>
    <small
      >Verificación manual. Caja registra la venta sin enviar un cargo al banco. El cotejo con el
      extracto queda pendiente.</small
    >
    <button type="submit" class="primary" [disabled]="!checked || !valid(reference.trim()) || !!blocked">
      Registrar {{ label(method).toLowerCase() }}
    </button>
    @if (blocked) {
      <p class="error" role="alert">{{ blocked }}</p>
    }
  </form>`,
  styleUrl: './counter.css',
  styles: `
    .confirmation {
      display: flex;
      gap: 10px;
      align-items: flex-start;
    }
    .confirmation input {
      width: 18px;
      flex-shrink: 0;
    }
    .buttons button {
      flex: 1 1 145px;
    }
    .link {
      justify-self: start;
    }
  `,
})
export class ExternalPayment {
  @Input({ required: true }) total!: number;
  @Input() blocked = '';
  @Output() accept = new EventEmitter<ExternalDraft>();
  @Output() back = new EventEmitter<void>();
  methods: ExternalMethod[] = ['Transferencia', 'Tarjeta'];
  method: ExternalMethod = 'Transferencia';
  label = methodLabel;
  money = money;
  valid = validReference;
  reference = '';
  checked = false;
  submit() {
    const reference = this.reference.trim();
    if (!this.checked || !this.valid(reference) || this.blocked) return;
    this.accept.emit({ method: this.method, reference, verified: true });
  }
}
@Component({
  selector: 'pt-statement',
  imports: [DatePipe, FormsModule],
  templateUrl: './statement.html',
  styleUrl: './counter.css',
})
export class Statement {
  @Input({ required: true }) pos!: RegisterSync;
  @Input({ required: true }) branch!: string;
  @Input({ required: true }) name!: string;
  @Input() blocked = '';
  @Output() confirmMatch = new EventEmitter<ExternalRow[]>();
  label = methodLabel;
  money = money;
  query = '';
  filter = 'open';
  data: ExternalRecord[] = [];
  rows: ExternalRow[] = [];
  errors: CatalogError[] = [];
  preview?: StatementPreview;
  busy = false;
  problem = '';
  can = false;
  private alive = true;
  private cd = inject(ChangeDetectorRef);
  ngOnDestroy() {
    this.alive = false;
  }
  ngOnInit() {
    void this.read();
  }
  get entries() {
    const q = this.query.trim().toUpperCase();
    return this.data.filter(
      (item) =>
        (!q || item.reference.toUpperCase().includes(q) || String(item.ticket).includes(q)) &&
        (this.filter === 'all' || (this.filter === 'open' ? !item.matchedAt : !!item.matchedAt)),
    );
  }
  async read(file?: File) {
    if (this.busy) return;
    this.busy = true;
    this.problem = '';
    this.rows = [];
    this.errors = [];
    this.preview = undefined;
    try {
      if (!navigator.onLine) throw Error('Conéctate para cotejar cobros.');
      if (!file) {
        const data = await this.pos.call('continuity-list', {}, this.branch);
        if (!data?.canReconcile || !Array.isArray(data.external))
          throw Error('Se requiere permiso de finanzas.');
        this.can = true;
        this.data = data.external;
      } else if (this.can) {
        if (file.size > 1024 * 1024) throw Error('Elige un CSV UTF-8 de hasta 1 MB.');
        const { rows, errors } = parseStatement(await file.text());
        if (!this.alive) return;
        this.rows = rows;
        this.errors = errors;
        if (errors.length) return;
        const result: StatementPreview = await this.pos.call('continuity-list', { rows }, this.branch);
        if (result?.errors?.length) this.errors = result.errors;
        else if (validStatement(rows, result)) this.preview = result;
        else throw Error('El extracto no coincide con los movimientos. Revisa referencias e importes.');
      }
    } catch (e) {
      this.problem =
        e instanceof Error && !(e instanceof TypeError)
          ? e.message
          : 'No se pudo verificar el extracto.';
    } finally {
      this.busy = false;
      if (this.alive) this.cd.markForCheck();
    }
  }
  template() {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([statementTemplate], { type: 'text/csv;charset=utf-8' }));
    link.download = 'extracto-cobrario.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }
}
