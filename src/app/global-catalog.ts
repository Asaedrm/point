import { Component, computed, input, output, signal } from '@angular/core';
import { commercialCode, communityRows, type Suggestion } from './catalog-search';
import { productNameLimit } from './product-label';

@Component({
  selector: 'pt-global-catalog',
  template: ` <details (toggle)="!panel.open && clear()" #panel>
    <summary>Buscar en el catálogo comunitario</summary>
    <p>
      Consulta productos confirmados por otros negocios. Revisa el código del envase antes de elegir.
    </p>
    <div class="search">
      <input
        type="search"
        #field
        aria-label="Nombre, presentación o código"
        placeholder="Ej. leche 1 L o código"
        [maxLength]="queryLimit"
        autocomplete="off"
        [value]="query()"
        [readOnly]="!!code()"
        (input)="clear(field.value)"
        (keydown.enter)="$event.preventDefault(); search()"
      />
      <button type="button" class="primary" (click)="search()" [disabled]="busy() || !valid()">
        Buscar
      </button>
    </div>
    @if (busy()) {
      <p role="status">Buscando…</p>
    } @else if (message()) {
      <p role="status">{{ message() }}</p>
    } @else if (rows().length) {
      @if (sizes().length > 1) {
        <div class="sizes" role="group" aria-label="Filtrar por presentación">
          <button type="button" [attr.aria-pressed]="!chosen()" (click)="chosen.set('')">Todas</button>
          @for (size of sizes(); track size) {
            <button
              type="button"
              [attr.aria-pressed]="chosen() === size"
              (click)="chosen.set(chosen() === size ? '' : size)"
            >
              {{ size }}
            </button>
          }
        </div>
      }
      <div class="results">
        @for (p of results(); track p.code) {
          <button type="button" (click)="pick.emit(p); panel.open = false">
            <strong>{{ p.name }}</strong>
            <span>{{ p.category }} · {{ p.code }}</span>
          </button>
        }
      </div>
    }
  </details>`,
  styles: [
    `
      :host {
        display: block;
        min-width: 0;
      }
      details {
        background: var(--pale);
        padding: 12px;
        border-radius: 10px;
      }
      summary {
        cursor: pointer;
        font-weight: 650;
        color: var(--blue);
      }
      p,
      span {
        display: block;
        color: var(--secondary);
        font-size: 13px;
        line-height: 1.4;
      }
      p {
        margin: 8px 0;
      }
      .search,
      .sizes {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      input {
        min-width: 0;
        width: 100%;
      }
      .sizes {
        padding: 8px 0;
        overflow-x: auto;
      }
      .sizes button {
        flex: none;
        min-height: 40px;
        padding: 6px 12px;
        border: 1px solid var(--border);
        border-radius: 20px;
        background: var(--surface);
        font-weight: 600;
        white-space: nowrap;
      }
      .sizes [aria-pressed='true'] {
        color: white;
        background: var(--action);
        border-color: transparent;
      }
      .results {
        max-height: 220px;
        overflow: auto;
        margin-top: 8px;
      }
      .results button {
        display: block;
        width: 100%;
        text-align: left;
        padding: 10px;
        background: var(--surface);
        border-bottom: 1px solid var(--border);
        overflow-wrap: anywhere;
      }
      .results button:hover {
        color: var(--blue);
      }
    `,
  ],
})
export class GlobalCatalog {
  readonly queryLimit = productNameLimit;
  code = input('');
  request = input.required<(query: string) => Promise<unknown>>();
  pick = output<Suggestion>();
  query = signal('');
  rows = signal<ReturnType<typeof communityRows>>([]);
  message = signal('');
  busy = signal(false);
  chosen = signal('');
  private sequence = 0;
  valid = computed(() => {
    const q = this.query().trim();
    return q.length >= 3 && q.length <= this.queryLimit && (!/^(?:\d{8}|\d{12,14})$/.test(q) || commercialCode(q));
  });
  sizes = computed(() => [
    ...new Set(
      this.rows()
        .map((p) => p.size)
        .filter(Boolean),
    ),
  ]);
  results = computed(() => this.rows().filter((p) => !this.chosen() || p.size === this.chosen()));

  ngOnChanges() {
    this.clear(this.code());
  }

  clear(value = this.code()) {
    this.sequence++;
    this.query.set(value);
    this.rows.set([]);
    this.chosen.set('');
    this.message.set('');
  }

  async search() {
    if (!this.valid() || this.busy()) return;
    const q = this.query().trim();
    const sequence = ++this.sequence;
    this.busy.set(true);
    this.rows.set([]);
    this.message.set('');
    this.chosen.set('');
    try {
      const data = await this.request()(q);
      if (sequence !== this.sequence) return;
      const results = communityRows(data, q);
      this.rows.set(results);
      if (!results.length)
        this.message.set('Sin coincidencias confirmadas. Puedes registrar el producto a mano.');
    } catch {
      if (sequence === this.sequence)
        this.message.set(
          'No se pudo consultar el catálogo. Revisa tu conexión o captura el producto a mano.',
        );
    } finally {
      this.busy.set(false);
    }
  }
}
