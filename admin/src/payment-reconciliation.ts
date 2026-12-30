import { Component, input, output, signal } from '@angular/core';
import type { Rate, Reconciliation, SalesRequest } from './membership-report';
import { money } from './format';
import { readSettlement, settlementNotice } from './settlement';

@Component({
  selector: 'point-payment-reconciliation',
  templateUrl: './payment-reconciliation.html',
  styleUrls: ['./payment-import.css', './payment-reconciliation.css'],
})
export class PaymentReconciliation {
  request = input.required<SalesRequest>();
  today = input.required<string>();
  rates = input.required<Rate[]>();
  saved = output<void>();
  protected readonly money = money;
  protected readonly draft = signal<Omit<Reconciliation, 'confirmed'> | null>(null);
  protected readonly issue = signal('');
  protected readonly result = signal('');
  protected readonly verified = signal(false);
  protected readonly saving = signal(false);

  protected clear(form: HTMLFormElement) {
    form.reset();
    this.verified.set(false);
    this.draft.set(null);
    this.issue.set('');
    this.result.set('');
  }

  protected prepare(form: HTMLFormElement) {
    if (this.saving()) return;
    this.issue.set('');
    try {
      this.verified.set(false);
      this.draft.set(readSettlement(new FormData(form), this.today(), this.rates()));
    } catch (error) {
      this.issue.set((error as Error).message);
    }
  }

  protected async confirm(checked: boolean) {
    const row = this.draft();
    if (!row || !checked || this.saving()) return;
    this.saving.set(true);
    this.issue.set('');
    try {
      const result = await this.request()('platform/membership-sales', {
        reconciliation: { ...row, confirmed: true },
      });
      this.result.set(settlementNotice(row, result));
      this.draft.set(null);
      this.saved.emit();
    } catch (status) {
      this.issue.set(
        status === 401 || status === 403
          ? 'Se requiere la cuenta del titular con conciliación habilitada.'
          : [400, 404, 409, 422].includes(Number(status))
            ? 'Revisa la referencia, el negocio, la fecha y los importes del registro externo. No se confirmó la conciliación.'
            : 'No se pudo confirmar el resultado. Consulta el registro y reintenta con la misma referencia.',
      );
    } finally {
      this.saving.set(false);
    }
  }
}
