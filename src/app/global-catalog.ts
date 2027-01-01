import { Component, computed, input, output, signal } from '@angular/core';

export type Suggestion = { code: string; name: string; brand: string; category: string; pack: string };
type Entry = Suggestion & { search: string };
export const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

export function productLabel(p: Suggestion) {
  let title = p.name;
  for (const field of [p.brand, p.pack]) {
    if (
      field &&
      !fold(title).replaceAll(' ', '').includes(fold(field).replaceAll(' ', '')) &&
      (title + ' ' + field).length <= 65
    )
      title += ' ' + field;
  }
  return title.slice(0, 65).trim();
}

export function lookup(rows: Entry[], value: string) {
  const q = fold(value);
  if (q.length < 3) return [];
  const parts = q.split(/\s+/);
  if (/^\d{8}$|^\d{12,14}$/.test(q)) {
    const exact = rows.find((r) => r.code.padStart(14, '0') === q.padStart(14, '0'));
    if (exact) return [exact];
  }
  const matches = [];
  for (const row of rows) {
    if (parts.every((t) => row.search.includes(t))) matches.push(row);
    if (matches.length === 12) break;
  }
  return matches;
}

let catalog: Promise<Entry[]> | undefined;
async function load() {
  const response = await fetch('catalogo-mx.txt', {
    credentials: 'omit',
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw Error();
  const { products } = await response.json();
  return products.map((p: Suggestion) => ({
    ...p,
    search: fold([p.name, p.brand, p.pack, p.code].join(' ')),
  }));
}

@Component({
  selector: 'pt-global-catalog',
  template: ` <details #panel (toggle)="panel.open && open()">
    <summary>Buscar en el catálogo mexicano</summary>
    <input
      type="search"
      #field
      aria-label="Buscar por nombre, marca o código"
      placeholder="Nombre, marca o código"
      [value]="query()"
      maxlength="90"
      (input)="query.set(field.value)"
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
      <div class="results">
        @for (p of results(); track p.code) {
          <button type="button" (click)="pick.emit(p); panel.open = false">
            <strong>{{ p.name }}</strong><span
              >{{ p.brand }} {{ p.pack }} · {{ p.category }} · {{ p.code }}</span
            >
          </button>
        } @empty {
          <p role="status">Sin coincidencias. Prueba otra marca o captura los datos a mano.</p>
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
  results = computed(() => lookup(this.rows(), this.query()));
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
