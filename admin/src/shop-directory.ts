import { Component, ElementRef, ViewChild, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { number } from './format';
import {
  normalizeShopName,
  plausibleShopName,
  statuses,
  type ShopStatus,
} from '../../src/app/shop-model';

type Action = 'suspend' | 'resume' | 'reserve' | 'release';
type Row = {
  tenant: string;
  branch: string;
  name: string;
  slug: string;
  plan: string;
  until?: number | null;
  status: ShopStatus;
  aliases: string[];
  visits: number;
  orders: number;
  bytes: number;
};
type Directory = {
  rows: Row[];
  total: number;
  reserved: string[];
  customReserved: string[];
  summary: { stores: number; active: number; visits: number; orders: number; bytes: number };
  audit: { at: number; action: Action; slug: string; reason: string }[];
};
const actions = {
  suspend: 'Suspender tienda',
  resume: 'Reactivar tienda',
  reserve: 'Reservar nombre',
  release: 'Liberar nombre',
};
const detail = {
  suspend:
    'El catálogo dejará de estar disponible y se bloquearán los nuevos pedidos. Los compradores podrán seguir pedidos anteriores.',
  resume:
    'Se levantará la suspensión. La tienda se mostrará solo si tiene Plus vigente y el catálogo está abierto.',
  reserve: 'Impedirá que un negocio elija este nombre para una dirección nueva.',
  release:
    'El nombre volverá a estar disponible. Esta operación no transfiere direcciones de tiendas anteriores.',
};
const timestamp = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' });
const display = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 1 });
@Component({
  selector: 'point-shop-directory',
  imports: [FormsModule],
  templateUrl: './shop-directory.html',
  styleUrl: './shop-directory.css',
})
export class ShopDirectory {
  request = input.required<(path: string, body?: object) => Promise<any>>();
  @ViewChild('dialog') modal!: ElementRef<HTMLDialogElement>;
  protected readonly number = number;
  protected readonly actions = actions;
  protected readonly detail = detail;
  protected readonly statuses = statuses;
  protected readonly stamp = (at: number) => timestamp.format(at);
  protected readonly bytes = (n: number) =>
    n < 1024
      ? n + ' B'
      : n < 1048576
        ? display.format(n / 1024) + ' KiB'
        : display.format(n / 1048576) + ' MiB';
  protected data = signal<Directory | null>(null);
  protected busy = signal(false);
  protected feedback = signal('');
  protected issue = signal('');
  protected modalError = signal('');
  protected view: 'shops' | 'names' | 'audit' = 'shops';
  protected selection: { action: Action; slug: string; name?: string; tenant?: string } | null = null;
  protected search = '';
  protected name = '';
  protected reason = '';
  protected offset = 0;
  protected builtins: string[] = [];
  private filter = '';
  private alive = true;
  protected get proposed() {
    return normalizeShopName(this.name);
  }
  protected get reservable() {
    return plausibleShopName(this.proposed) && !this.data()?.reserved.includes(this.proposed);
  }
  ngOnInit() {
    void this.load();
  }
  ngOnDestroy() {
    this.alive = false;
    this.modal?.nativeElement.close();
  }
  private async read(offset: number, search: string) {
    const result: Directory = await this.request()('shops/list', { search, offset });
    if (!this.alive) return;
    this.offset = offset;
    this.filter = search;
    this.search = search;
    const managed = new Set(result.customReserved);
    this.builtins = result.reserved.filter((name) => !managed.has(name));
    this.data.set(result);
  }
  protected async load(offset = 0, search = this.search.trim()) {
    if (this.busy()) return;
    this.busy.set(true);
    this.issue.set('');
    this.feedback.set('');
    try {
      await this.read(offset, search);
    } catch {
      this.issue.set('No se pudo actualizar el directorio. Revisa la conexión y vuelve a intentarlo.');
    } finally {
      this.busy.set(false);
    }
  }
  protected refresh(delta = 0) {
    void this.load(this.offset + delta, this.filter);
  }
  protected prepare(action: Action, slug: string, shop?: Row) {
    if (this.busy() || this.selection) return;
    this.selection = { action, slug, name: shop?.name, tenant: shop?.tenant };
    this.modalError.set('');
    this.reason = '';
    this.modal.nativeElement.showModal();
    requestAnimationFrame(() => this.modal?.nativeElement.querySelector('input')?.focus());
  }
  protected cancel() {
    if (this.busy()) return;
    this.modal.nativeElement.close();
    this.selection = null;
    this.reason = '';
  }
  protected async apply() {
    if (!this.selection || this.busy() || this.reason.trim().length < 8) return;
    this.busy.set(true);
    this.feedback.set('');
    this.issue.set('');
    const { action, slug } = this.selection;
    try {
      const response = await this.request()('shops/manage', {
        action,
        slug,
        reason: this.reason.trim(),
      });
      if (!response.ok || !this.alive) return;
      this.modal.nativeElement.close();
      this.selection = null;
      this.name = this.reason = '';
      this.feedback.set('Cambio registrado en el historial de administración.');
      try {
        await this.read(this.offset, this.filter);
      } catch {
        this.data.set(null);
        this.issue.set('Cambio confirmado. Actualiza para consultar el estado actual.');
      }
    } catch (e) {
      this.modalError.set(
        e === 409
          ? 'El nombre está ocupado, reservado o ya se modificó. Actualiza el directorio.'
          : e === 429
            ? 'Espera un minuto antes de volver a intentarlo.'
            : e === 400
              ? 'Revisa el nombre y el motivo.'
              : 'No se recibió confirmación. Consulta el historial antes de volver a intentarlo.',
      );
    } finally {
      this.busy.set(false);
    }
  }
}
