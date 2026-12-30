import { Component, input, output, signal } from '@angular/core';
import { download, money } from './format';
import type { SalesRequest, ImportResult } from './membership-report';
import { parsePayments, paymentHeaders, type Payment } from './payment-csv';

@Component({
  selector: 'point-payment-import',
  templateUrl: './payment-import.html',
  styleUrl: './payment-import.css',
})
export class PaymentImport {
  request = input.required<SalesRequest>();
  today = input.required<string>();
  sandbox = input.required<boolean>();
  opened = output<void>();
  saved = output<ImportResult>();
  protected readonly money = money;
  protected readonly issue = signal('');
  protected readonly preview = signal<{ rows: Payment[]; gross: number; refunded: number } | null>(null);
  protected readonly saving = signal(false);
  private revision = 0;

  protected template() {
    download('plantilla-membresias', [paymentHeaders]);
  }

  protected clear() {
    this.revision++;
    this.issue.set('');
    this.preview.set(null);
  }

  protected async select(file?: File) {
    this.clear();
    if (!file) return;
    const token = this.revision;
    try {
      if (file.size > 128 * 1024) throw Error('Elige un CSV de hasta 128 KB y 250 pagos.');
      const text = await file.text();
      if (token !== this.revision) return;
      const rows = parsePayments(text, this.today());
      const gross = rows.reduce((total, p) => total + p.gross, 0);
      const refunded = rows.reduce((total, p) => total + p.refunded, 0);
      this.preview.set({ rows, gross, refunded });
    } catch (error) {
      if (token === this.revision)
        this.issue.set(
          error instanceof DOMException
            ? 'No se pudo leer el archivo. Vuelve a elegirlo.'
            : (error as Error).message,
        );
    }
  }

  protected async confirm(dialog: HTMLDialogElement) {
    const batch = this.preview();
    if (!batch || this.saving()) return;
    this.saving.set(true);
    this.issue.set('');
    try {
      const result = await this.request()('platform/membership-sales', { payments: batch.rows });
      dialog.close();
      this.saved.emit(result);
    } catch (status) {
      this.issue.set(
        status === 409
          ? 'Una referencia ya tiene otros datos o un reembolso mayor. Revisa el archivo. No se guardó ningún cambio.'
          : status === 400
            ? 'Revisa los identificadores de negocio y los datos de cada pago. No se guardó ningún cambio.'
            : status === 401 || status === 403
              ? 'Vuelve a iniciar sesión con la cuenta de plataforma.'
              : 'No se pudo confirmar el resultado. Puedes reintentar con el mismo archivo sin duplicar pagos.',
      );
    } finally {
      this.saving.set(false);
    }
  }
}
