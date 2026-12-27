import { Component, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RegisterSync } from './pos-sync';

@Component({
  selector: 'point-business-profile',
  imports: [FormsModule],
  template: `
    <h2>Datos de la sucursal</h2>
    <p>
      Solo el propietario puede ver estos datos. La dirección de recogida se publica por separado en
      Tienda en línea.
    </p>
    @if (loaded()) {
      <form ngNativeValidate (ngSubmit)="save()">
        <label
          >Nombre del negocio<input
            name="businessName"
            autocomplete="organization"
            required
            maxlength="100"
            [(ngModel)]="businessName"
        /></label>
        <label
          >Dirección de la sucursal<input
            name="address"
            autocomplete="street-address"
            required
            maxlength="240"
            [(ngModel)]="address"
        /></label>
        <div>
          <b>Ubicación opcional</b>
          <p>
            Si estás en tu sucursal, puedes guardar su ubicación aproximada. Solo se consultará una vez y
            se enviará al guardar.
          </p>
          @if (coords(); as point) {
            <output>{{ point.latitude }}, {{ point.longitude }}</output>
            <button
              type="button"
              class="link"
              (click)="coords.set(null); message.set('Guarda para eliminar la ubicación.')"
            >
              Quitar ubicación
            </button>
          } @else {
            <button type="button" class="btn" [disabled]="busy()" (click)="locate()">
              Usar ubicación actual
            </button>
          }
        </div>
        <button class="btn primary" [disabled]="busy()">Guardar datos de la sucursal</button>
      </form>
    }
    @if (message()) {
      <p role="status">{{ message() }}</p>
    }
  `,
  styles: `
    :host,
    form,
    label {
      display: grid;
      min-width: 0;
      gap: 12px;
    }
    label {
      font-weight: 600;
      gap: 6px;
    }
    input {
      padding: 10px 12px;
      font-size: 16px;
      border: 1px solid var(--border);
      border-radius: 8px;
      width: 100%;
      min-width: 0;
    }
    button {
      min-height: 44px;
      justify-self: start;
    }
    p {
      color: var(--secondary);
      line-height: 1.5;
    }
    output {
      display: block;
      font-variant-numeric: tabular-nums;
    }
  `,
})
export class BusinessProfile {
  pos = input.required<RegisterSync>();
  branch = input.required<string>();
  busy = signal(false);
  loaded = signal(false);
  message = signal('');
  businessName = '';
  address = '';
  coords = signal<{ latitude: number; longitude: number } | null>(null);
  version = 0;
  async ngOnInit() {
    try {
      const r = await this.pos().call('business', undefined, this.branch());
      this.businessName = r.businessName ?? '';
      this.address = r.address ?? '';
      this.version = r.version;
      if (r.latitude != null) this.coords.set({ latitude: r.latitude, longitude: r.longitude });
      this.loaded.set(true);
    } catch {
      this.message.set('No se pudieron consultar los datos. Vuelve a abrir Configuración.');
    }
  }
  locate() {
    this.message.set('');
    const fail = () => {
      this.busy.set(false);
      this.message.set('No se obtuvo la ubicación. Puedes guardar solo la dirección.');
    };
    if (!navigator.geolocation || !isSecureContext) return fail();
    this.busy.set(true);
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        this.busy.set(false);
        this.coords.set({
          latitude: +coords.latitude.toFixed(4),
          longitude: +coords.longitude.toFixed(4),
        });
        this.message.set('Revisa las coordenadas antes de guardar.');
      },
      fail,
      { maximumAge: 0, enableHighAccuracy: false, timeout: 10000 },
    );
  }
  async save() {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      const { version } = await this.pos().call(
        'business',
        {
          businessName: this.businessName.trim(),
          address: this.address.trim(),
          consent: !!this.coords(),
          ...this.coords(),
          version: this.version,
        },
        this.branch(),
      );
      this.version = version;
      this.message.set('Datos guardados.');
    } catch {
      this.message.set('No se guardó el cambio. Comprueba los datos y vuelve a abrir Configuración.');
    } finally {
      this.busy.set(false);
    }
  }
}
