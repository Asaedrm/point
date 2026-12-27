import { Component, computed, input, model } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { categoryKey } from './inventory-categories';

@Component({
  selector: 'point-category',
  imports: [FormsModule],
  template: `
    <label
      >{{ batch() ? 'Nueva categoría' : 'Categoría (opcional)' }}
      <input
        name="category"
        [attr.list]="listId()"
        [(ngModel)]="value"
        maxlength="100"
        autocomplete="off"
        placeholder="Elige una categoría o escribe otra"
      />
    </label>
    <datalist [id]="listId()">
      @for (category of options(); track category) {
        <option [value]="category"></option>
      }
    </datalist>
    @if (!value().trim() && !batch()) {
      <div class="suggestions">
        @if (suggestion()) {
          <button type="button" class="link" (click)="value.set(suggestion())">
            Usar {{ suggestion() }}
          </button>
        }
        <small>Si la dejas vacía, se guarda como Sin categoría.</small>
      </div>
    } @else if (value().trim() && match() && match() !== value()) {
      <small>Se usará la categoría existente {{ match() }}.</small>
    }
  `,
  styles: [
    `
      :host {
        display: grid;
        gap: 6px;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .suggestions {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 4px 12px;
      }
      small {
        font-size: 12px;
      }
      button {
        white-space: normal;
      }
    `,
  ],
})
export class InventoryCategory {
  options = input.required<string[]>();
  suggestion = input('');
  batch = input(false);
  listId = input('categories');
  value = model('');
  match = computed(() => this.options().find((c) => categoryKey(c) === categoryKey(this.value())));
}
