import { displayQty } from './units';
import { Component, Input, Output, EventEmitter } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Icon } from './icon';
import { PaymentDraft } from './payment-draft';
import { methods, money } from './model';

@Component({
  selector: 'pt-payment',
  imports: [Icon, FormsModule],
  templateUrl: './payment-panel.html',
  styleUrl: './payment-panel.css',
})
export class PaymentPanel {
  @Input({ required: true }) draft!: PaymentDraft;
  @Input({ required: true }) box!: string;
  @Input() disabled = false;
  @Input() card: 'demo' | 'sandbox' | 'live' | 'disabled' = 'demo';
  @Output() cancelPayment = new EventEmitter<void>();
  @Output() respond = new EventEmitter<boolean>();
  @Output() checkTerminal = new EventEmitter<void>();
  @Output() reconcileTerminal = new EventEmitter<void>();
  money = money;
  displayQty = displayQty;
  when = (time: number) =>
    new Date(time).toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'short' });
  get methods() {
    return this.card === 'demo'
      ? methods
      : this.card === 'sandbox' || this.card === 'live'
        ? ['Efectivo', 'Tarjeta']
        : ['Efectivo'];
  }
  labels: Record<string, string> = {
    Tarjeta: 'Mercado Pago Point',
    NFC: 'Cobro sin contacto',
    Transferencia: 'Transferencia SPEI',
  };
  prompts: Record<string, string> = {
    Tarjeta: 'Inserta o acerca la tarjeta a la terminal.',
    NFC: 'Acerca la tarjeta al teléfono del vendedor.',
    Transferencia: 'Esperando el depósito con esta referencia.',
  };
  icons: Record<string, string> = {
    Efectivo: 'banknote',
    Tarjeta: 'credit-card',
    Transferencia: 'landmark',
    NFC: 'contactless',
  };
  select(m: string) {
    const d = this.draft;
    if (
      m === 'Mixto' &&
      d.method === 'Efectivo' &&
      d.tender &&
      d.tender > 0 &&
      d.delta < 0 &&
      !Object.keys(d.parts).length
    ) {
      d.parts['Efectivo'] = d.tender;
    }
    d.method = m;
  }
  coverWithCard() {
    this.draft.parts = { Efectivo: this.draft.tender };
    this.draft.method = 'Mixto';
    this.draft.fillRemainder('Tarjeta');
  }
  get cashOptions() {
    const total = this.draft.total;
    const notes = [2000, 5000, 10000, 20000, 50000, 100000].filter((n) => n > total);
    if (!notes.length) notes.push(Math.ceil((total + 1) / 50000) * 50000);
    return notes.slice(0, 3);
  }
}
