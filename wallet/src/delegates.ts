import { ChangeDetectorRef, Component, HostListener, Input, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import QR from 'qrcode';
import { installationId, money } from '../../src/app/model';
import { isWalletCode } from './types';

type Grant = {
  id: string;
  mine: boolean;
  label?: string;
  shop: string;
  accepted: boolean;
  revoked: boolean;
  expires: number;
  limit: number;
  charged: number;
  points: number;
  spent: number;
};
type Kind = 'purchase' | 'gift';
type Use = { at: number; kind: Kind; amount: number; ticket?: number; refunded: number };
type Intent = 'accept' | 'revoke';
type SessionPass = { id: string; kind: Kind; qr: string; left: number };

@Component({
  selector: 'wallet-delegates',
  imports: [FormsModule],
  templateUrl: './delegates.html',
  styleUrl: './loyalty.css',
})
export class WalletDelegates {
  @Input({ required: true }) request!: (data: object) => Promise<any>;
  @Input({ required: true }) personal = '';
  readonly money = money;
  private cd = inject(ChangeDetectorRef);
  private clock = 0;
  private generation = 0;
  private offset = 0;
  private id = installationId();
  busy = false;
  loaded = false;
  editing = false;
  pending?: { id: string; action: Intent };
  pass?: SessionPass;
  history?: { id: string; uses: Use[] };
  shops: { scope: string; name: string }[] = [];
  grants: Grant[] = [];
  label = '';
  buyer = '';
  scope = '';
  amount = '';
  points = 0;
  days = 7;
  consent = false;
  error = '';
  message = '';
  ngOnInit() {
    void this.load();
  }
  @HostListener('window:pagehide') clear() {
    ++this.generation;
    this.hide();
    this.grants = [];
    this.shops = [];
    this.loaded = false;
    this.busy = false;
    this.history = this.pending = undefined;
    this.buyer = this.label = this.amount = this.error = this.message = '';
    this.editing = false;
  }
  @HostListener('window:pageshow', ['$event']) resume(e: PageTransitionEvent) {
    if (e.persisted) void this.load();
  }
  ngOnDestroy() {
    this.clear();
  }
  date = (at: number) =>
    new Date(at).toLocaleString('es-MX', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  active(g: Grant) {
    return !g.revoked && g.expires > Date.now() + this.offset;
  }
  state(g: Grant) {
    return g.revoked
      ? 'Cancelada'
      : !this.active(g)
        ? 'Vencida'
        : !g.accepted
          ? 'Por aceptar'
          : 'Activa';
  }
  get limit() {
    return /^\d{1,9}([.,]\d{1,2})?$/.test(this.amount)
      ? Math.round(+this.amount.replace(',', '.') * 100)
      : 0;
  }
  get valid() {
    return (
      !!this.scope &&
      this.label.trim() &&
      isWalletCode(this.buyer) &&
      this.personal !== this.buyer.trim().toUpperCase() &&
      this.limit > 0 &&
      Number.isInteger(this.points) &&
      this.points >= 0 &&
      this.points <= 999999 &&
      Number.isInteger(this.days) &&
      this.days >= 1 &&
      this.days <= 90 &&
      this.consent
    );
  }
  hide() {
    clearInterval(this.clock);
    this.pass = undefined;
  }
  async copy() {
    try {
      await navigator.clipboard.writeText(this.personal);
      this.message = 'Código personal copiado.';
    } catch {
      this.message = 'Selecciona y copia tu código.';
    }
    this.cd.markForCheck();
  }
  private async run(task: (v: number) => Promise<void>) {
    if (this.busy) return;
    this.busy = true;
    this.error = this.message = '';
    this.pending = undefined;
    this.hide();
    const v = ++this.generation;
    try {
      await task(v);
    } catch (s) {
      if (v !== this.generation || s === 401) return;
      this.error =
        s === 429
          ? 'Hay demasiados intentos o autorizaciones activas. Intenta más tarde.'
          : s === 404
            ? 'Revisa el código de Wallet o actualiza tus autorizaciones.'
            : s === 409
              ? 'Revisa si ya existe una autorización para esa persona, si venció o si agotó el cupo.'
              : 'No pudimos verificar el estado. Actualiza antes de continuar.';
    } finally {
      if (v === this.generation) {
        this.busy = false;
        this.cd.markForCheck();
      }
    }
  }
  private async read(v: number) {
    const data = await this.request({ action: 'list' });
    if (v !== this.generation) return;
    this.offset = data.now - Date.now();
    this.shops = data.shops;
    this.grants = data.grants;
    this.loaded = true;
    if (!this.shops.some((s) => s.scope === this.scope)) this.scope = this.shops[0]?.scope ?? '';
  }
  load() {
    this.history = undefined;
    return this.run((v) => this.read(v));
  }
  begin() {
    this.id = installationId();
    this.hide();
    this.pending = this.history = undefined;
    this.label = this.buyer = this.amount = this.message = this.error = '';
    this.points = 0;
    this.days = 7;
    this.consent = false;
    this.editing = true;
  }
  save() {
    if (!this.valid) return;
    return this.run(async (v) => {
      await this.request({
        action: 'grant',
        id: this.id,
        scope: this.scope,
        buyer: this.buyer.trim(),
        label: this.label.trim(),
        limit: this.limit,
        points: this.points,
        days: this.days,
      });
      if (v !== this.generation) return;
      this.editing = false;
      this.buyer = this.label = '';
      this.message = 'Autorización creada. Falta que la otra persona acepte en su Wallet.';
      await this.read(v);
    });
  }
  ask(g: Grant, action: Intent) {
    this.hide();
    this.pending = { id: g.id, action };
  }
  confirm(g: Grant) {
    if (this.pending?.id !== g.id) return;
    const action = this.pending.action;
    return this.run(async (v) => {
      await this.request({ action, id: g.id });
      if (v !== this.generation) return;
      this.message =
        action === 'accept'
          ? 'Autorización aceptada.'
          : 'Autorización cancelada. Los códigos anteriores ya no funcionan.';
      await this.read(v);
    });
  }
  activity(g: Grant) {
    if (this.history?.id === g.id) {
      this.history = undefined;
      return;
    }
    return this.run(async (v) => {
      const data = await this.request({ action: 'history', id: g.id });
      if (v === this.generation) this.history = { id: g.id, uses: data.uses };
    });
  }
  issue(g: Grant, kind: Kind) {
    this.history = undefined;
    return this.run(async (v) => {
      const start = performance.now();
      const data = await this.request({ action: 'pass', id: g.id, kind });
      const qr = await QR.toDataURL(data.code, { width: 480, margin: 4, errorCorrectionLevel: 'M' });
      if (v !== this.generation) return;
      const tick = () => {
        const left = Math.ceil((data.expires - data.now - (performance.now() - start)) / 1000);
        if (left <= 0) {
          this.hide();
          this.message = 'El código venció. Genera otro en caja.';
        } else this.pass = { id: g.id, kind, qr, left };
        this.cd.markForCheck();
      };
      this.clock = window.setInterval(tick, 1000);
      tick();
    });
  }
}
