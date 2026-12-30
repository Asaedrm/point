import { Component, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { mexicoStates } from './mexico-states';
import { RegisterSync } from './pos-sync';

type MapPreference = {
  notice: { url: string; controller: string } | null;
  stateCode: string | null;
  current: boolean;
};

@Component({
  selector: 'point-business-profile',
  imports: [FormsModule],
  template: `
    <h2>Datos de la sucursal</h2>
    <p>
      La dirección y las coordenadas son privadas. La dirección de recogida se publica por separado en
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
    @if (map(); as info) {
      <section aria-labelledby="map-title">
        <h3 id="map-title">Mapa de negocios de México</h3>
        @if (info.notice; as notice) {
          <p>
            Participar es opcional y no afecta tu servicio. Cobrario usa solo el estado que elijas para
            su mapa interno de concentración de negocios. Muestra rangos por estado a partir de 5
            negocios distintos. La dirección y el GPS quedan fuera del mapa.
          </p>
          <p>
            <b>Responsable y domicilio</b><br />{{ notice.controller }}<br />
            <a [href]="notice.url" target="_blank" rel="noopener noreferrer">
              Consultar el aviso de privacidad integral
            </a>
          </p>
        }
        @if (info.stateCode; as code) {
          <p>
            <b>{{ states[code] }}</b> ·
            {{ info.current ? 'Participación activa' : 'Participación inactiva' }}
          </p>
          <p>
            Al retirar tu autorización se elimina el estado guardado para el mapa.
            @if (info.notice) {
              Para cambiarlo, retira la autorización y elige otro estado.
            }
          </p>
          <button type="button" class="btn" [disabled]="busy()" (click)="updateMap(false)">
            Retirar autorización
          </button>
        } @else if (info.notice) {
          @if (version) {
            <label>
              Estado de la sucursal
              <select
                name="mapState"
                [disabled]="busy()"
                [ngModel]="stateCode"
                (ngModelChange)="stateCode = $event; approved = false"
              >
                <option value="">Elige un estado</option>
                @for (entry of options; track entry[0]) {
                  <option [value]="entry[0]">{{ entry[1] }}</option>
                }
              </select>
            </label>
            <label class="permission">
              <input
                type="checkbox"
                name="mapConsent"
                [disabled]="!stateCode || busy()"
                [(ngModel)]="approved"
              />
              Autorizo el uso del estado elegido para el mapa interno de Cobrario.
            </label>
            <p>Puedes elegir «Retirar autorización» aquí en cualquier momento.</p>
            <button
              type="button"
              class="btn"
              [disabled]="busy() || !approved || !stateCode"
              (click)="updateMap(true)"
            >
              Confirmar participación
            </button>
          } @else {
            <p>Si quieres participar, primero guarda los datos de la sucursal.</p>
          }
        }
      </section>
    }
    @if (mapMessage()) {
      <p role="status">{{ mapMessage() }}</p>
    }
  `,
  styles: `
    :host,
    form,
    section,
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
    section {
      border-top: 1px solid var(--border);
      padding-top: 20px;
      overflow-wrap: anywhere;
    }
    section p {
      max-width: 72ch;
    }
    a {
      color: var(--blue);
      text-decoration: underline;
    }
    select {
      width: min(100%, 24rem);
      font-size: 16px;
    }
    .permission {
      grid-template-columns: 20px minmax(0, 1fr);
      align-items: center;
      gap: 10px;
      min-height: 44px;
      cursor: pointer;
    }
    input[type='checkbox'] {
      width: 20px;
      height: 20px;
      margin: 0;
      padding: 0;
      accent-color: var(--action);
    }
    button {
      min-height: 44px;
      justify-self: start;
      white-space: normal;
      height: auto;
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
  mapMessage = signal('');
  map = signal<MapPreference | null>(null);
  readonly states = mexicoStates;
  readonly options = Object.entries(mexicoStates).sort((a, b) => a[1].localeCompare(b[1], 'es-MX'));
  stateCode = '';
  approved = false;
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
      this.map.set(r.map ?? null);
      if (r.latitude != null) this.coords.set({ latitude: r.latitude, longitude: r.longitude });
      this.loaded.set(true);
    } catch {
      this.message.set('No se pudieron consultar los datos. Vuelve a abrir Configuración.');
    }
  }
  async updateMap(allow: boolean) {
    const info = this.map();
    if (!info || this.busy()) return;
    if (allow && (!info.notice || !this.approved || !this.stateCode)) return;
    this.busy.set(true);
    this.mapMessage.set('');
    const stateCode = allow ? this.stateCode : null;
    try {
      const { version } = await this.pos().call(
        'business',
        {
          version: this.version,
          mapConsent: allow,
          ...(allow ? { stateCode, notice: info.notice } : {}),
        },
        this.branch(),
      );
      this.version = version;
      this.map.set(info.notice ? { ...info, stateCode, current: allow } : null);
      this.approved = false;
      this.stateCode = '';
      this.mapMessage.set(allow ? 'Participación confirmada.' : 'Autorización retirada.');
    } catch {
      this.mapMessage.set('No se confirmó el cambio. Vuelve a abrir Configuración para comprobarlo.');
    } finally {
      this.busy.set(false);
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
