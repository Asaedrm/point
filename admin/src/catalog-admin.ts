import {
  ChangeDetectorRef,
  Component,
  ElementRef,
  ViewChild,
  inject,
  input,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Icon } from '../../src/app/icon';
import { composeLabel, previewLabel, productLabel, splitLabel } from '../../src/app/product-label';
import { number, stamp } from './format';

const filters = [
  {
    key: 'pending',
    label: 'Pendientes',
    empty: 'No hay fichas pendientes',
    hint: 'Aquí aparecerán los primeros aportes de cada código comercial.',
  },
  {
    key: 'conflict',
    label: 'Discrepancias',
    empty: 'No hay discrepancias',
    hint: 'Aquí podrás comparar las variantes cuando un mismo código tenga nombres, presentaciones o categorías diferentes.',
  },
  {
    key: 'published',
    label: 'Publicados',
    empty: 'Aún no hay productos publicados',
    hint: 'Las fichas compartidas estarán disponibles para los negocios que consulten el catálogo.',
  },
  {
    key: 'rejected',
    label: 'Rechazados',
    empty: 'No hay productos rechazados',
    hint: 'Las fichas que rechaces se podrán revisar de nuevo aquí.',
  },
] as const;
type Filter = (typeof filters)[number];
type Status = Filter['key'];
type Action = 'approve' | 'correct' | 'reject';
type Label = { name: string; category: string };
type Variant = Label & { code: string; businesses: number };
type Item = Variant & {
  gtin: string;
  version: string;
  status: Status;
  variants: Variant[];
  decision: { action: Action; at: number; reason: string } | null;
};
type Report = { counts: Record<Status, number>; total: number; items: Item[] };

@Component({
  selector: 'point-catalog-admin',
  imports: [FormsModule, Icon],
  templateUrl: './catalog-admin.html',
  styleUrl: './catalog-admin.css',
})
export class CatalogAdmin {
  request = input.required<(path: string, body?: object) => Promise<any>>();
  @ViewChild('review') private review!: ElementRef<HTMLDialogElement>;
  @ViewChild('heading') private heading!: ElementRef<HTMLHeadingElement>;
  private cd = inject(ChangeDetectorRef);
  readonly filters = filters;
  readonly decisions = { approve: 'Aprobado', correct: 'Corregido', reject: 'Rechazado' };
  readonly number = number;
  readonly stamp = stamp;
  readonly pageSize = 20;
  readonly busy = signal(false);
  readonly report = signal<Report | null>(null);
  readonly error = signal('');
  readonly notice = signal('');
  readonly sending = signal(false);
  readonly problem = signal('');
  filter: Filter = filters[0];
  search = '';
  query = '';
  page = 0;
  current?: Item;
  name = '';
  presentation = '';
  category = '';
  reason = '';
  confirmed?: { action: Action; label: Label; body: object; source?: string };
  readonly impact = signal<number | null>(null);
  readonly deferred = signal(0);
  get length() {
    return previewLabel(this.name, this.presentation).length;
  }
  get impactSummary() {
    const count = this.impact();
    if (!count) return 'No se cambiarán nombres ahora.';
    return count === 1
      ? 'Se corregirá un nombre en inventario.'
      : 'Se corregirán ' + number(count) + ' nombres en inventarios.';
  }
  private original?: Label;

  ngOnInit() {
    void this.load();
  }

  async load(filter: Filter = this.filter, page = this.page, query = this.query, notice = '') {
    if (this.busy()) return;
    this.busy.set(true);
    this.filter = filter;
    this.page = page;
    this.search = this.query = query.trim();
    this.error.set('');
    this.notice.set(notice);
    try {
      const fetchPage = (index: number): Promise<Report> =>
        this.request()('platform/catalog', { status: filter.key, query: this.query, page: index });
      let result = await fetchPage(page);
      // A decision can remove the last item of the last page.
      if (page && !result.items.length) {
        this.page = Math.max(0, Math.ceil(result.total / this.pageSize) - 1);
        result = await fetchPage(this.page);
      }
      this.report.set(result);
    } catch (e) {
      this.report.set(null);
      this.error.set(
        e === 400
          ? 'Busca por nombre o código.'
          : e === 403
            ? 'Se necesita una sesión de Superadmin.'
            : 'No se pudo cargar el catálogo. Revisa tu conexión y vuelve a intentar.',
      );
    } finally {
      this.busy.set(false);
    }
  }
  description(item: Item) {
    if (item.status === 'conflict') {
      const differentNames = new Set(item.variants.map((v) => v.name)).size > 1;
      const differentCategories = new Set(item.variants.map((v) => v.category)).size > 1;
      if (differentNames && differentCategories) return 'Nombre y categoría';
      return differentNames ? 'Nombre o presentación' : 'Categoría distinta';
    }
    if (item.decision) return this.decisions[item.decision.action];
    return item.status === 'pending' ? 'Sin revisar' : 'Por coincidencia';
  }
  truncated(item: Item) {
    return item.variants.reduce((n, v) => n + v.businesses, 0) < item.businesses;
  }

  open(item: Item) {
    if (this.busy()) return;
    this.current = item;
    this.reason = '';
    this.confirmed = undefined;
    this.choose(item);
    this.cd.detectChanges();
    this.review.nativeElement.showModal();
  }
  close() {
    if (this.sending()) return;
    this.review.nativeElement.close();
    this.current = undefined;
    this.confirmed = undefined;
    this.reason = '';
  }
  choose(label: Label) {
    this.original = label;
    const parts = splitLabel(label.name);
    this.name = parts.name;
    this.presentation = parts.presentation;
    this.category = label.category;
    this.problem.set('');
  }
  split() {
    try {
      const parts = composeLabel(this.name, this.presentation);
      if (parts.name !== this.name.trim()) {
        this.name = parts.name;
        this.presentation = parts.presentation;
      }
    } catch {
      // Leave the two inputs intact. The review step reports validation errors.
    }
  }
  private label(): Label {
    const previous = this.original && splitLabel(this.original.name);
    const same =
      previous &&
      previous.name === this.name.trim() &&
      previous.presentation === this.presentation.trim();
    return {
      name: same ? this.original!.name : productLabel(this.name, this.presentation),
      category: this.category.trim(),
    };
  }
  get selected() {
    try {
      const label = this.label();
      // Typing over a proposal is an explicit correction of that source,
      // even if the result is identical to another visible proposal.
      if (this.original?.name !== label.name) return undefined;
      return this.current?.variants.find((v) => v.name === label.name && v.category === label.category);
    } catch {
      return undefined;
    }
  }
  async prepare(reject = false) {
    const row = this.current;
    if (!row || this.sending()) return;
    this.problem.set('');
    try {
      if (reject && !this.reason.trim()) throw Error('Indica el motivo del rechazo.');
      const label = reject ? { name: row.name, category: row.category } : this.label();
      if (!reject && !label.category) throw Error('Escribe una categoría.');
      const action = reject ? 'reject' : this.selected ? 'approve' : 'correct';
      const source = action === 'correct' ? this.original?.name : undefined;
      const body = {
        gtin: row.gtin,
        version: row.version,
        action,
        reason: this.reason.trim(),
        ...(reject ? {} : label),
        ...(source ? { sourceName: source } : {}),
      };
      // Freeze the exact request that was previewed. The server checks the
      // revision again transactionally when the reviewer confirms.
      const choice = (this.confirmed = { action, label, source, body });
      this.impact.set(null);
      this.focusDialog();
      try {
        const result: { updated: number; deferred: number } = await this.request()(
          'platform/catalog-preview',
          body,
        );
        if (this.confirmed !== choice) return;
        if (!Number.isSafeInteger(result.updated) || result.updated < 0) throw Error();
        if (!Number.isSafeInteger(result.deferred) || result.deferred < 0) throw Error();
        this.deferred.set(result.deferred);
        this.impact.set(result.updated);
      } catch (e) {
        if (this.confirmed !== choice || !this.review.nativeElement.isConnected) return;
        if (e === 409) {
          this.close();
          await this.load(
            this.filter,
            this.page,
            this.query,
            'La ficha cambió. Revisa la versión actual.',
          );
          return;
        }
        this.back();
        this.problem.set(
          e === 400 || e === 422
            ? 'Revisa la ficha y el motivo. Evita precios, datos de contacto o enlaces.'
            : 'No se pudo comprobar qué productos cambiarían. Vuelve a intentarlo.',
        );
      }
    } catch (e) {
      this.problem.set((e as Error).message);
    }
  }
  back() {
    this.confirmed = undefined;
    this.problem.set('');
    this.focusDialog();
  }
  private focusDialog() {
    this.cd.detectChanges();
    const dialog = this.review.nativeElement;
    dialog.scrollTop = 0;
    dialog.querySelector<HTMLElement>('h2')?.focus();
  }
  async submit() {
    const row = this.current,
      choice = this.confirmed;
    if (!row || !choice || this.sending() || this.impact() === null) return;
    this.sending.set(true);
    this.problem.set('');
    const { action } = choice;
    let message: string;
    try {
      const result: { status: Status; updated: number; deferred: number } = await this.request()(
        'platform/catalog-review',
        choice.body,
      );
      message =
        row.code +
        ' · ' +
        this.decisions[action] +
        (result.status === 'pending'
          ? '. Falta la coincidencia de otro negocio.'
          : result.status === 'rejected'
            ? '. Ya no se ofrece en Caja.'
            : '. Disponible en el catálogo.');
      if (result.updated > 0) {
        message +=
          result.updated === 1
            ? ' Se corrigió un nombre en inventario.'
            : ' Se corrigieron ' + this.number(result.updated) + ' nombres en inventarios.';
      }
      if (result.deferred)
        message += ' Se revisarán ' + number(result.deferred) + ' al cerrar Caja en red local.';
    } catch (e) {
      if (e === 400 || e === 422) {
        this.back();
        this.problem.set(
          'Revisa el nombre, la categoría y el motivo. Evita datos de contacto, enlaces o precios.',
        );
        return;
      }
      message =
        e === 409
          ? 'La ficha cambió antes de guardar. Revisa los aportes actuales.'
          : 'No se pudo confirmar la operación. Comprueba el estado antes de volver a intentar.';
    } finally {
      this.sending.set(false);
    }
    if (!this.review.nativeElement.isConnected) return;
    this.close();
    this.heading.nativeElement.focus({ preventScroll: true });
    await this.load(this.filter, this.page, this.query, message);
  }
}
