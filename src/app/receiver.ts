import { Component, Input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { exampleReceiver } from './provider-model';
@Component({
  selector: 'pt-receiver',
  imports: [FormsModule],
  styleUrls: ['./counter.css', './providers.css'],
  template: ` <p>Usa solo los datos de ejemplo. El nombre debe empezar por «PRUEBA ».</p>
    <div class="fields">
      <label
        >RFC de prueba<select [(ngModel)]="value.rfc">
          <option>AAA010101AAA</option>
          <option>XAXX010101000</option>
          <option>XEXX010101000</option>
        </select></label
      >
      <label>Nombre fiscal<input autocomplete="off" maxlength="120" [(ngModel)]="value.name" /></label>
      <label
        >Código postal<input
          autocomplete="off"
          inputmode="numeric"
          maxlength="5"
          [(ngModel)]="value.zip"
      /></label>
      <label
        >Régimen fiscal<input
          autocomplete="off"
          inputmode="numeric"
          maxlength="3"
          [(ngModel)]="value.regime"
      /></label>
      <label>Uso del CFDI<input autocomplete="off" maxlength="4" [(ngModel)]="value.usage" /></label>
    </div>`,
})
export class Receiver {
  @Input({ required: true }) value!: ReturnType<typeof exampleReceiver>;
}
