import { Component, computed, input, output, signal } from '@angular/core';

import {
  availableSizes,
  findProducts,
  indexProduct,
  type Entry,
  type Suggestion,
} from './catalog-search';
export { fold, lookup, productLabel, type Suggestion } from './catalog-search';

let catalog: Promise<Entry[]> | undefined;
async function load() {
  const response = await fetch('catalogo-mx.txt', {
    credentials: 'omit',
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw Error();
  const { products } = await response.json();
  return products.map(indexProduct);
}

@Component({
  selector: 'pt-global-catalog',
  template: ` <details #panel (toggle)="panel.open && open()">
    <summary>Buscar en el catálogo mexicano</summary>
    <input
      type="search"
      #field
      aria-label="Buscar por nombre, marca o código"
      placeholder="Ej. coca cola 500 ml o código"
      [value]="query()"
      maxlength="90"
      (input)="search(field.value)"
      (keydown.enter)="$event.preventDefault()"
      autocomplete="off"
    />
    @if (error()) {
      <p role="status">No se pudo cargar el catálogo. Puedes capturar el producto a mano.</p>
      <button type="button" (click)="open()">Reintentar</button>
    } @else if (!rows().length) {
      <p role="status">Cargando catálogo…</p>
    } @else if (query().trim().length < 3) {
      <p>Escribe al menos tres caracteres o escanea un código.</p>
    } @else {
      @if (sizes().length > 1) {
        <div class="sizes" role="group" aria-label="Filtrar por presentación">
          <button type="button" [attr.aria-pressed]="!chosen()" (click)="filter('')">Todas</button>
          @for (label of sizes(); track label) {
            <button type="button" [attr.aria-pressed]="chosen() === label" (click)="filter(label)">
              {{ label }}
            </button>
          }
        </div>
      }
      <div class="results">
        @for (p of results(); track p.code) {
          <button type="button" (click)="pick.emit(p); panel.open = false">
            <strong>{{ p.label }}</strong>
            <span>{{ p.category }} · {{ p.code }}</span>
            @if (p.conflict) {
              <span>Revisa la presentación en el envase</span>
            } @else if (!p.size && !p.pack) {
              <span>Sin presentación</span>
            }
          </button>
        } @empty {
          <p role="status">Sin coincidencias. Prueba otra marca o captura los datos a mano.</p>
        }
        @if (filtered().length > limit()) {
          <button class="more" type="button" (click)="limit.set(limit() + 12)">
            Ver más resultados
          </button>
        }
      </div>
    }
    <small
      >Contiene información de
      <a href="https://world.openfoodfacts.org/" target="_blank" rel="noopener">Open Food Facts</a>,
      disponible bajo la
      <a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noopener"
        >Open Database License (ODbL)</a
      >. Adaptación de
      <a href="https://github.com/Minepacman/codigos-barras-mx" target="_blank" rel="noopener"
        >Códigos de Barras MX</a
      >. <a href="catalogo-mx.txt" download="catalogo-mx.json">Descargar datos</a></small
    >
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
      input {
        width: 100%;
        margin: 10px 0;
      }
      .sizes {
        display: flex;
        gap: 6px;
        padding: 2px 0 8px;
        overflow-x: auto;
      }
      .sizes button {
        flex: none;
        width: auto;
        min-height: 40px;
        padding: 6px 12px;
        border: 1px solid var(--border);
        border-radius: 20px;
        font-size: 14px;
        font-weight: 600;
        white-space: nowrap;
      }
      .sizes [aria-pressed='true'] {
        background: var(--action);
        color: white;
        border-color: transparent;
      }
      .more {
        color: var(--blue);
        text-align: center;
      }
      .results {
        max-height: 220px;
        overflow: auto;
      }
      button {
        display: block;
        width: 100%;
        text-align: left;
        padding: 10px;
        background: var(--surface);
        border-bottom: 1px solid var(--line);
        overflow-wrap: anywhere;
      }
      button:hover {
        color: var(--blue);
      }
      span,
      small {
        display: block;
        color: var(--secondary);
        font-size: 12px;
      }
      small {
        margin-top: 10px;
      }
      a {
        text-decoration: underline;
      }
    `,
  ],
})
export class GlobalCatalog {
  initial = input('');
  pick = output<Suggestion>();
  query = signal('');
  rows = signal<Entry[]>([]);
  error = signal(false);
  chosen = signal('');
  limit = signal(12);
  matches = computed(() => findProducts(this.rows(), this.query()));
  sizes = computed(() => availableSizes(this.matches()));
  filtered = computed(() => {
    const size = this.chosen();
    return size ? this.matches().filter((p) => p.size?.label === size) : this.matches();
  });
  results = computed(() => this.filtered().slice(0, this.limit()));

  search(value: string) {
    this.query.set(value);
    this.chosen.set('');
    this.limit.set(12);
  }

  filter(size: string) {
    this.chosen.set(this.chosen() === size ? '' : size);
    this.limit.set(12);
  }

  async open() {
    this.error.set(false);
    if (!this.query()) this.query.set(this.initial());
    try {
      this.rows.set(await (catalog ??= load()));
    } catch {
      catalog = undefined;
      this.error.set(true);
    }
  }
}
