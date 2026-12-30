import { Component, input, signal } from '@angular/core';
import { isTauri } from '@tauri-apps/api/core';
import { HttpFailure, type RegisterSync } from './pos-sync';

type Settings = {
  enabled: boolean;
  used: number;
  limit: number;
  plan: string;
  clients?: { web?: WebConfig };
};
type WebConfig = {
  apiKey: string;
  appId: string;
  projectId: string;
  messagingSenderId: string;
  vapidKey: string;
};

// Keep the Firebase SDK outside the initial checkout bundle. No registration
// or push permission request occurs until the owner expressly opts in.
async function sdk(config: WebConfig) {
  const [{ initializeApp }, fcm] = await Promise.all([
    import('@firebase/app'),
    import('@firebase/messaging'),
  ]);
  if (!(await fcm.isSupported())) throw Error();
  const { vapidKey, ...options } = config;
  const messaging = fcm.getMessaging(initializeApp(options, 'cobrario-push'));
  return { fcm, messaging, vapidKey };
}

async function enroll(config: WebConfig) {
  const { fcm, messaging, vapidKey } = await sdk(config);
  let off: () => void = () => {};
  let timer: number | undefined;
  try {
    return await new Promise<string>((resolve, reject) => {
      timer = window.setTimeout(reject, 20000);
      off = fcm.onRegistered(messaging, resolve);
      void fcm.register(messaging, { vapidKey }).catch(reject);
    });
  } finally {
    off();
    window.clearTimeout(timer);
  }
}

@Component({
  selector: 'point-push',
  template: `
    @if (state(); as s) {
      <div>
        <b>Avisos del negocio</b><span>{{ s.used }} de {{ s.limit }} este mes</span>
      </div>
      <progress [max]="s.limit" [value]="s.used" aria-label="Avisos usados este mes"></progress>
      <small>
        @if (s.used >= s.limit) {
          Agotaste los avisos de este mes.
        }
        @if (s.plan === 'Esencial') {
          Recibe pedidos nuevos. Con Pro también sabrás cuándo reponer productos.
        } @else if (s.plan === 'Pro') {
          Recibe pedidos y alertas de stock bajo. Plus añade cortes y devoluciones.
        } @else {
          Recibe pedidos, alertas de stock bajo, cortes y devoluciones.
        }
      </small>
      @if (desktop) {
        <small
          >Para recibir avisos en esta computadora, abre Cobrario App en el navegador y actívalos en
          Suscripción.</small
        >
      } @else if (!supported) {
        <small>Usa un navegador compatible con notificaciones o la app móvil.</small>
      } @else if (!s.clients?.web) {
        <small>El servicio de avisos web aún no está disponible.</small>
      }
      @if (s.enabled || (!desktop && supported && s.clients?.web)) {
        <small
          >Cada envío a un dispositivo cuenta una vez. Los avisos terminan al cerrar o vencer la
          sesión.</small
        >
        <button type="button" class="btn" [disabled]="busy()" (click)="toggle(s)">
          {{ s.enabled ? 'Desactivar avisos en este equipo' : 'Activar avisos en este equipo' }}
        </button>
      }
    } @else if (!busy()) {
      <button type="button" class="btn" (click)="ngOnInit()">Consultar avisos</button>
    }
    @if (busy()) {
      <small role="status">Consultando avisos…</small>
    }
    @if (note()) {
      <small role="status">{{ note() }}</small>
    }
  `,
  styles: [
    `
      :host {
        display: grid;
        gap: 8px;
        border-top: 1px solid var(--border);
        padding-top: 14px;
      }
      div {
        display: flex;
        flex-wrap: wrap;
        justify-content: space-between;
        gap: 4px 12px;
      }
      span,
      small {
        line-height: 1.45;
        font-size: 13px;
        color: var(--secondary);
      }
      progress {
        width: 100%;
        height: 6px;
        accent-color: var(--blue);
      }
      button {
        white-space: normal;
        min-height: 44px;
      }
    `,
  ],
})
export class PushPreferences {
  pos = input.required<RegisterSync>();
  state = signal<Settings | null>(null);
  note = signal('');
  busy = signal(false);
  desktop = isTauri();
  supported =
    isSecureContext &&
    'serviceWorker' in navigator &&
    'Notification' in window &&
    'PushManager' in window;

  async ngOnInit() {
    this.busy.set(true);
    this.note.set('');
    try {
      this.state.set(await this.pos().call('push'));
    } catch {
      this.note.set('No se pudieron consultar tus avisos. Revisa la conexión.');
    } finally {
      this.busy.set(false);
    }
  }

  async toggle(s: Settings) {
    if (this.busy()) return;
    this.busy.set(true);
    this.note.set('');
    const session = this.pos().scope;
    const config = s.clients?.web;
    try {
      if (s.enabled) {
        const result = await this.pos().call('push/disable', {});
        this.state.set({ ...result, clients: s.clients });
        if (config) {
          await sdk(config)
            .then(({ fcm, messaging }) => fcm.unregister(messaging))
            .catch(() => {});
        }
        this.note.set('Avisos desactivados en este equipo.');
      } else if (config) {
        if ((await Notification.requestPermission()) !== 'granted') {
          this.note.set('Para activar los avisos, permite las notificaciones en los ajustes del sitio.');
          return;
        }
        const fid = await enroll(config);
        if (!session || this.pos().scope !== session) return;
        const result = await this.pos().call('push/enable', { fid, platform: 'web' });
        this.state.set({ ...result, clients: s.clients });
        this.note.set('Avisos activos durante esta sesión.');
      }
    } catch (err) {
      this.note.set(
        err instanceof HttpFailure && err.status === 409
          ? 'Este equipo tiene avisos de otra cuenta. Cierra esa sesión y vuelve a intentarlo.'
          : 'No se pudo guardar el cambio. Revisa tu conexión y vuelve a intentarlo.',
      );
    } finally {
      this.busy.set(false);
    }
  }
}
