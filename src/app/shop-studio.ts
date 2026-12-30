import {
  Component,
  ChangeDetectorRef,
  Input,
  Output,
  EventEmitter,
  SimpleChanges,
  inject,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Icon } from './icon';
import { release } from '../connection';
import { type Branch, type Product, money } from './model';
import { available, priced } from './phase3';
import { settings } from './growth-model';
import { RegisterSync, HttpFailure, remoteId } from './pos-sync';
import {
  blankProfile,
  contrastingText,
  normalizeShopName,
  plausibleShopName,
  publicShopUrl,
  type ShopSetup,
  type ShopProfile,
  type ShopStats,
  statuses,
} from './shop-model';
import type { Picture } from './shop-image';
import { ShopShare } from './shop-share';
import { ShopStatistics } from './shop-stats';

type Tab = 'overview' | 'edit' | 'stats' | 'share';
@Component({
  selector: 'point-shop-studio',
  imports: [FormsModule, Icon, ShopShare, ShopStatistics],
  templateUrl: './shop-studio.html',
  styleUrl: './shop-studio.css',
})
export class ShopStudio {
  @Input({ required: true }) pos!: RegisterSync;
  @Input({ required: true }) branch!: Branch;
  @Input({ required: true }) online!: Product[];
  @Input() revision = 0;
  @Input() catalogRevision = 0;
  @Output() catalog = new EventEmitter<void>();
  @Output() orders = new EventEmitter<void>();
  @Output() upgrade = new EventEmitter<void>();
  private readonly cd = inject(ChangeDetectorRef);
  private disposed = false;
  private pending?: number;
  private generation = 0;
  private expiration?: number;
  private requestNumber = 0;
  protected setup?: ShopSetup;
  protected draft = blankProfile();
  protected tab: Tab = 'overview';
  protected busy = false;
  protected uploading: Picture | '' = '';
  protected error = '';
  protected notice = '';
  protected dirty = false;
  protected checked: 'ready' | 'pending' | 'unavailable' | 'invalid' | 'failed' | 'unchanged' =
    'unchanged';
  protected slug = '';
  protected confirmRename = false;
  protected publishLocation = false;
  protected samples = ['#2859eb', '#14624b', '#853069', '#bc451a', '#34415e'];
  protected date = (ms: number) => new Date(ms).toLocaleDateString('es-MX', { dateStyle: 'long' });
  protected readonly money = money;
  protected readonly available = available;
  protected readonly priced = priced;
  protected readonly statuses = statuses;
  protected readonly stats = (days: number): Promise<ShopStats> => this.api('shop/stats', { days });
  protected get canReport() {
    return this.pos.permits('finance') && this.pos.permits('branchSales');
  }
  protected get owner() {
    return this.pos.scope?.role === 'owner';
  }
  protected get store() {
    return settings(this.branch);
  }
  protected get eligible() {
    return (
      this.setup?.plan === 'Plus' &&
      this.setup.status !== 'suspended' &&
      (!this.setup.until || this.setup.until > Date.now())
    );
  }
  protected get editable() {
    return this.owner && this.eligible;
  }
  protected get currentSlug() {
    return this.setup?.slug ?? '';
  }
  protected get previewSlug() {
    return this.normalized || normalizeShopName(this.branch.name).slice(0, 48) || 'mitienda';
  }
  protected get normalized() {
    return this.slug === this.currentSlug ? this.currentSlug : normalizeShopName(this.slug);
  }
  protected get renaming() {
    return !!this.currentSlug && this.currentSlug !== this.normalized;
  }
  protected get locked() {
    return !!this.setup?.renameAfter && this.setup.renameAfter > Date.now();
  }
  protected get link() {
    return this.eligible && this.setup?.status === 'active' && this.store.open
      ? publicShopUrl(this.setup, !release)
      : '';
  }
  protected get reserved() {
    return this.link && this.link.includes('#tienda/') && this.currentSlug
      ? this.currentSlug + '.cobrario.com'
      : '';
  }
  protected get profile(): ShopProfile {
    if (this.tab === 'edit' || !this.eligible) return this.draft;
    return this.setup?.profile || this.draft;
  }
  protected get color() {
    return this.profile.color || '#2859eb';
  }
  protected get foreground() {
    return contrastingText(this.color);
  }
  protected get initial() {
    return Array.from(this.branch.name.trim())[0]?.toLocaleUpperCase('es-MX') || 'C';
  }
  protected get canSave() {
    return (
      this.editable &&
      !this.busy &&
      !this.uploading &&
      ['unchanged', 'ready'].includes(this.checked) &&
      (!this.renaming || this.confirmRename) &&
      (!this.publishLocation || !!this.draft.location.trim())
    );
  }
  ngOnChanges(changes: SimpleChanges) {
    if (changes['revision'] || changes['pos']) void this.load();
    else if (changes['catalogRevision']) void this.load(true);
  }
  ngOnDestroy() {
    this.disposed = true;
    this.requestNumber++;
    this.generation++;
    clearTimeout(this.expiration);
    clearTimeout(this.pending);
  }
  private api(path: string, body?: object) {
    return this.pos.call(path, body, remoteId(this.branch));
  }
  private reset() {
    clearTimeout(this.pending);
    this.generation++;
    this.draft = { ...blankProfile(), ...this.setup?.profile };
    if (!this.draft.color) this.draft.color = '#2859eb';
    this.publishLocation = !!this.draft.location;
    this.slug = this.currentSlug;
    this.dirty = this.confirmRename = false;
    this.checked = 'unchanged';
  }
  private adopt(data: ShopSetup) {
    this.setup = data;
    this.reset();
    clearTimeout(this.expiration);
    if (data.until && this.eligible) {
      this.expiration = window.setTimeout(
        () => void this.load(),
        Math.min(2_147_000_000, data.until - Date.now() + 1000),
      );
    }
  }
  protected async load(syncCatalog = false) {
    await this.run(async () => {
      if (syncCatalog) {
        await this.pos.sync();
        if (this.disposed) return;
        if (!this.pos.online || this.pos.queue.length || this.pos.conflict) {
          this.error = 'Falta sincronizar el catálogo. Comprueba tu conexión y actualiza el estado.';
          return;
        }
      }
      const data: ShopSetup = await this.api('shop');
      if (this.disposed) return;
      this.adopt(data);
      this.tab = 'overview';
    });
  }
  private async run(fn: () => Promise<void>) {
    if (this.busy || this.disposed) return;
    this.busy = true;
    this.error = this.notice = '';
    const n = ++this.requestNumber;
    try {
      await fn();
    } catch (e) {
      if (this.disposed || n !== this.requestNumber) return;
      const status = e instanceof HttpFailure ? e.status : 0;
      if (status === 403) this.setup = undefined;
      this.error =
        status === 403
          ? 'Tu plan o tus permisos cambiaron. Actualiza esta sección.'
          : status === 409
            ? 'El nombre ya se reservó o hubo otro cambio. Revisa la dirección o vuelve a cargar la tienda.'
            : status === 429
              ? 'Espera un minuto antes de volver a intentarlo.'
              : status === 413
                ? 'Las imágenes son demasiado grandes. Prueba con archivos más pequeños.'
                : status === 400 || status === 422
                  ? 'Revisa la dirección, los textos y el formato de las imágenes.'
                  : 'No se recibió confirmación. Revisa la conexión y vuelve a cargar la tienda.';
    } finally {
      if (!this.disposed && n === this.requestNumber) {
        this.busy = false;
        this.cd.markForCheck();
      }
    }
  }
  protected choose(tab: Tab) {
    if (this.busy || this.uploading) return;
    if (this.dirty && tab !== this.tab) {
      if (!confirm('Hay cambios sin guardar. ¿Descartar los cambios de esta vista?')) return;
      this.reset();
    }
    this.tab = tab;
    this.notice = this.error = '';
  }
  protected reload() {
    if (!this.dirty || confirm('¿Descartar los cambios y volver a cargar la tienda?')) void this.load();
  }
  protected goToOrders() {
    if (!this.dirty || confirm('¿Descartar tus cambios sin guardar e ir a los pedidos?'))
      this.orders.emit();
  }
  protected jump(id: string) {
    const target = document.getElementById(id);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'start' });
  }
  protected changeSlug(value: string) {
    this.slug = value;
    this.confirmRename = false;
    this.dirty = true;
    clearTimeout(this.pending);
    const n = ++this.generation;
    const name = this.normalized;
    if ((name === this.currentSlug && name) || (!this.slug.trim() && !this.currentSlug)) {
      this.checked = 'unchanged';
      return;
    }
    if (!plausibleShopName(name) || this.locked) {
      this.checked = 'invalid';
      return;
    }
    this.checked = 'pending';
    this.pending = window.setTimeout(async () => {
      try {
        const result = await this.api('shop/check', { slug: name });
        if (n !== this.generation || this.disposed) return;
        this.checked = result.available && result.slug === name ? 'ready' : 'unavailable';
      } catch {
        if (n === this.generation) this.checked = 'failed';
      } finally {
        if (!this.disposed) this.cd.markForCheck();
      }
    }, 420);
  }
  protected changeColor(color: string) {
    this.draft.color = color;
    this.dirty = this.eligible;
  }
  protected async upload(field: HTMLInputElement, kind: Picture) {
    const file = field.files?.[0];
    field.value = '';
    if (!file || this.uploading || !this.editable) return;
    const initial = this.draft;
    this.error = this.notice = '';
    this.uploading = kind;
    try {
      const { preparePicture } = await import('./shop-image');
      const result = await preparePicture(file, kind);
      if (!this.disposed && this.draft === initial) {
        this.draft[kind] = result;
        this.dirty = true;
      }
    } catch (e) {
      this.error =
        e instanceof Error && e.message.length < 125
          ? e.message
          : 'No se pudo preparar el archivo. Elige otra foto.';
    } finally {
      this.uploading = '';
      if (!this.disposed) this.cd.markForCheck();
    }
  }
  protected save() {
    if (!this.canSave || !this.setup) return;
    const { description, color, hours, contact, location, logo, cover } = this.draft;
    const form = {
      version: this.setup.version,
      slug: this.normalized,
      profile: {
        description: description.trim(),
        color,
        hours: hours.trim(),
        contact: contact.trim(),
        location: this.publishLocation ? location.trim() : '',
        logo,
        cover,
      },
    };
    void this.run(async () => {
      const result = await this.api('shop/save', form);
      if (this.disposed) return;
      this.adopt(result);
      this.tab = 'overview';
      this.notice =
        result.status === 'unpublished'
          ? 'Diseño guardado y dirección reservada. Revisa el catálogo antes de publicar.'
          : 'Personalización guardada.';
    });
  }
  protected publish() {
    if (!this.eligible || !this.store.open || !this.online.length || this.busy) return;
    void this.run(async () => {
      await this.pos.sync();
      if (this.disposed) return;
      if (!this.pos.online || this.pos.queue.length || this.pos.conflict) {
        this.error = 'Espera a que termine la sincronización del inventario antes de publicar.';
        return;
      }
      await this.api('publish', {});
      if (this.disposed) return;
      const updated = await this.api('shop');
      if (this.disposed) return;
      this.adopt(updated);
      if (this.link) this.tab = 'share';
      else this.notice = 'Se actualizó la tienda. Revisa su estado antes de compartir el enlace.';
    });
  }
}
