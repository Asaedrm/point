import { displayQty, fromBase, perUnit } from './units';
import {
  Component,
  DestroyRef,
  inject,
  computed,
  input,
  model,
  output,
  signal,
  type OnChanges,
  type SimpleChanges,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { InventoryCategory } from './inventory-category';
import { categoryOptions, resolveCategory } from './inventory-categories';
import { Icon } from './icon';
import { saveDocument } from './save-document';
import { permits, type Permission } from './permissions';
import { dateKey } from './phase3';
import { money, type Branch, type Product, type Sale } from './model';
import { HttpFailure, remoteId, type RegisterSync } from './pos-sync';
import {
  demoTotals,
  periodBounds,
  hourRange,
  inventoryCatalog,
  inventoryReport,
  localInsights,
  weekdays,
  type InventoryInsights,
  type InventoryOrder,
} from './inventory-model';

const empty: InventoryInsights = { plan: 'Esencial', advanced: false, rows: [] };

@Component({
  selector: 'point-inventory',
  templateUrl: './inventory.html',
  styleUrl: './inventory.css',
  imports: [FormsModule, Icon, InventoryCategory],
})
export class Inventory implements OnChanges {
  readonly shop = input.required<Branch>();
  readonly history = input.required<Sale[]>();
  readonly today = input.required<Date>();
  readonly pos = input<RegisterSync>();
  readonly ready = input(true);
  readonly owner = input(false);
  readonly access = input.required<import('./phase3').Employee>();
  has(permission: Permission) {
    return permits(this.access(), permission);
  }
  get canReport() {
    return this.has('branchSales') && this.has('finance') && this.has('inventory');
  }
  readonly stock = model('');
  readonly edit = output<Product>();
  readonly adjust = output<Product>();
  readonly upgrade = output<void>();
  readonly assign = output<{ products: Product[]; category: string }>();
  readonly classifying = signal(false);
  readonly checked = signal(new Set<Product>());
  readonly batchName = signal('');
  readonly batchError = signal('');
  readonly visible = computed(() =>
    this.report()
      .items.slice(0, this.limit())
      .map((row) => row.product),
  );
  readonly selected = computed(() => this.visible().filter((p) => this.checked().has(p)));
  readonly money = money;
  readonly displayQty = displayQty;
  readonly perUnit = perUnit;
  readonly weekdays = weekdays;
  readonly hourRange = hourRange;
  readonly query = signal('');
  readonly category = signal('');
  readonly order = signal<InventoryOrder>('catalog');
  readonly weekday = signal<number | null>(null);
  readonly hour = signal<number | null>(null);
  readonly period = signal(30);
  readonly data = signal(empty);
  readonly loading = signal(false);
  readonly estimate = signal(false);
  readonly limit = signal(80);
  private request = 0;
  private readonly destroyRef = inject(DestroyRef);
  readonly generating = signal(false);
  readonly pdfError = signal('');
  readonly savedPdf = signal('');

  readonly catalog = computed(() => inventoryCatalog(this.shop(), this.today()));
  readonly categories = computed(() => categoryOptions(this.catalog().map((row) => row.product)));
  readonly low = computed(() => this.catalog().filter((i) => i.available <= i.product.min).length);
  readonly report = computed(() =>
    inventoryReport(this.catalog(), this.data(), {
      query: this.query(),
      category: this.category(),
      stock: this.stock(),
      order: this.order(),
      weekday: this.weekday(),
      hour: this.hour(),
    }),
  );
  readonly windowLabel = computed(() => {
    const weekday = this.weekday(),
      hour = this.hour();
    return [weekday === null ? '' : weekdays[weekday], hour === null ? '' : hourRange(hour)]
      .filter(Boolean)
      .join(' · ');
  });

  ngOnChanges(changes: SimpleChanges) {
    if (changes['history'] || changes['shop']) this.stopBatch();
    if (
      changes['shop'] &&
      changes['shop'].previousValue &&
      this.pos() &&
      remoteId(changes['shop'].previousValue) !== remoteId(this.shop())
    )
      this.clear();
    if (
      changes['shop'] ||
      changes['history'] ||
      changes['today'] ||
      changes['ready'] ||
      changes['pos']
    ) {
      if (this.category() && !this.categories().includes(this.category())) this.category.set('');
      void this.refresh();
    }
  }

  stopBatch() {
    this.classifying.set(false);
    this.checked.set(new Set());
    this.batchName.set('');
    this.batchError.set('');
  }
  choose(product?: Product) {
    if (!product) {
      this.checked.set(new Set(this.selected().length === this.visible().length ? [] : this.visible()));
      return;
    }
    const chosen = new Set(this.checked());
    if (chosen.has(product)) chosen.delete(product);
    else chosen.add(product);
    this.checked.set(chosen);
  }
  applyCategory() {
    const products = this.selected();
    if (!this.batchName().trim() || !products.length) return;
    try {
      const category = resolveCategory(this.batchName(), this.categories());
      this.assign.emit({ products, category });
      this.stopBatch();
    } catch (error) {
      this.batchError.set((error as Error).message);
    }
  }
  clearTime() {
    this.weekday.set(null);
    this.hour.set(null);
  }
  clear() {
    this.clearTime();
    this.query.set('');
    this.category.set('');
    this.order.set('catalog');
    this.limit.set(80);
    this.stopBatch();
  }
  narrow(axis: 'weekday' | 'hour', value: number) {
    this[axis].update((current) => (current === value ? null : value));
    if (this.order() === 'catalog') this.order.set('most');
  }

  async refresh(days = this.period()): Promise<void> {
    const request = ++this.request;
    const pos = this.pos();
    this.loading.set(true);
    this.period.set(days);
    if (!this.canReport) {
      this.data.set(empty);
      this.loading.set(false);
      this.estimate.set(false);
      return;
    }
    if (pos && this.ready()) {
      const offset = -new Date().getTimezoneOffset();
      try {
        const result: InventoryInsights = await pos.call(
          'inventory-insights?days=' + days + '&offsetMinutes=' + offset,
          undefined,
          remoteId(this.shop()),
        );
        if (request !== this.request) return;
        if (!result.advanced) this.clearTime();
        this.data.set(result);
        this.estimate.set(false);
        this.loading.set(false);
        return;
      } catch (error) {
        if (request !== this.request) return;
        if (days > 30 && error instanceof HttpFailure && error.status === 403) {
          // A subscription may have expired while the view was open.
          return this.refresh(30);
        }
      }
    }
    if (pos) {
      this.clearTime();
      this.period.set(Math.min(30, days));
    }
    this.data.set(localInsights(this.history(), this.period(), !pos));
    this.estimate.set(!!pos);
    this.loading.set(false);
  }

  async downloadReport() {
    if (!this.has('export') || !this.canReport) return;
    if (this.generating() || !this.data().advanced || this.loading() || this.estimate() || !this.ready())
      return;
    this.generating.set(true);
    this.savedPdf.set('');
    this.pdfError.set('');
    const pos = this.pos(),
      days = this.period(),
      now = new Date(),
      request = this.request;
    const { from, to, offset } = periodBounds(now, days);
    const shop = this.shop();
    const filters = {
      query: this.query(),
      category: this.category(),
      stock: this.stock(),
      weekday: this.weekday(),
      hour: this.hour(),
      order: this.order(),
    };
    const valid = () =>
      request === this.request && !this.destroyRef.destroyed && (!pos || pos.isCurrent);
    try {
      const { inventoryPdf } = await import('./inventory-pdf');
      if (!valid()) throw Error();
      const info: InventoryInsights = pos
        ? await pos.call(
            'inventory-insights?days=' + days + '&offsetMinutes=' + offset,
            undefined,
            remoteId(shop),
          )
        : localInsights(this.history(), days, true, now);
      if (!info.advanced) {
        if (valid()) {
          this.clearTime();
          this.data.set(info);
        }
        throw new HttpFailure(403);
      }
      const totals = pos
        ? await pos.call('summary', { from, to }, remoteId(shop))
        : demoTotals(this.history(), days, now);
      const bytes = await inventoryPdf({
        name: shop.name,
        now,
        days,
        totals,
        info,
        filters,
        catalog: this.catalog(),
        demo: !pos,
      });
      if (!valid() || !this.ready()) throw Error();
      if (bytes.length > 8_000_000) {
        this.pdfError.set('Filtra por categoría para crear un informe más pequeño.');
        return;
      }
      this.savedPdf.set(
        await saveDocument('inventario', Number(dateKey(now).replaceAll('-', '')), bytes),
      );
    } catch (error) {
      if (error instanceof HttpFailure && error.status === 403) {
        this.pdfError.set('Se necesita una suscripción Pro o Plus vigente para generar el informe.');
        if (valid() && days > 30) void this.refresh(30);
      } else this.pdfError.set('No se guardó el informe. Verifica la conexión y vuelve a intentarlo.');
    } finally {
      this.generating.set(false);
    }
  }

  csvRows() {
    if (!this.has('export')) return [];
    const label = [
      'Unidades netas',
      this.period() + ' días',
      this.windowLabel(),
      this.estimate() ? 'Estimación local' : '',
    ]
      .filter(Boolean)
      .join(' · ');
    return [
      ['Código', 'Producto', 'Categoría', 'Unidad', ...(this.has('finance') ? ['Costo'] : []), 'Precio', 'Stock', 'Mínimo', ...(this.canReport ? [label] : [])],
      ...this.report().items.map(({ product: p, sold }) => [
        p.code,
        p.name,
        p.category,
        p.unit || 'pieza',
        ...(this.has('finance') ? [p.cost / 100] : []),
        p.price / 100,
        fromBase(p, p.stock),
        fromBase(p, p.min),
        ...(this.canReport ? [fromBase(p, sold)] : []),
      ]),
    ];
  }
}
