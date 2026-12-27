import { Component, EventEmitter, Input, Output } from '@angular/core';
import { Icon } from '../../src/app/icon';

const now = Date.now();
const minute = 60_000;
const time = new Intl.DateTimeFormat('es-MX', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const date = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short' });

export const initialAlerts = [
  {
    id: 'wallet',
    title: 'Demora en Cobrario Wallet',
    detail: 'La entrega de 12 tickets tardó más de 5 minutos. Todos llegaron en el segundo intento.',
    icon: 'wallet',
    at: now - 14 * minute,
  },
  {
    id: 'catalog',
    title: 'Conflicto de catálogo',
    detail:
      'Dos cajas de Mercado Oliva publicaron precios distintos. Se conservó la versión más reciente.',
    icon: 'store',
    at: now - 55 * minute,
  },
  {
    id: 'backup',
    title: 'Respaldo por verificar',
    detail: 'La copia diaria de SQLite se completó. Queda pendiente la prueba de restauración.',
    icon: 'shield',
    at: now - 150 * minute,
  },
];

const systemEvents = [
  {
    title: 'Reenvío de tickets',
    detail: 'Cobrario Wallet recibió los 12 tickets pendientes.',
    at: now - 9 * minute,
  },
  {
    title: 'Publicación de catálogo',
    detail: 'Mercado Oliva actualizó 86 productos.',
    at: now - 55 * minute,
  },
  {
    title: 'Respaldo automático',
    detail: 'Se guardó una copia de SQLite de 384 MB.',
    at: now - 150 * minute,
  },
  {
    title: 'Actualización de la API',
    detail: 'El servicio de Rust superó las pruebas de disponibilidad.',
    at: now - 370 * minute,
  },
  {
    title: 'Cierre de sesiones',
    detail: 'Se cerraron 34 sesiones de caja vencidas.',
    at: now - 420 * minute,
  },
];

function service(name: string, icon: string, outages: Record<number, number> = {}) {
  const history = Array.from({ length: 30 }, (_, i) => {
    const day = new Date(now);
    day.setDate(day.getDate() + i - 29);
    const minutes = outages[i] ?? 0;
    return {
      label: date.format(day) + ' · ' + (minutes ? minutes + ' min sin servicio' : 'Sin cortes'),
      minutes,
    };
  });
  const down = history.reduce((sum, day) => sum + day.minutes, 0);
  return { name, icon, history, uptime: (100 - (down * 100) / (30 * 1440)).toFixed(2) + '%' };
}

@Component({
  selector: 'admin-system',
  imports: [Icon],
  templateUrl: './system.html',
  styleUrl: './system.css',
})
export class SystemPanel {
  @Input({ required: true }) page!: 'sistema' | 'alertas' | 'auditoria';
  @Input({ required: true }) events: typeof systemEvents = [];
  @Input() alerts = initialAlerts;
  @Output() alertsChange = new EventEmitter<typeof initialAlerts>();

  services = [
    service('Cobrario POS', 'monitor'),
    service('Cobrario Wallet', 'wallet', { 8: 12, 19: 6 }),
    service('API de Cobrario', 'online', { 16: 8 }),
    service('SQLite', 'archive'),
  ];
  metrics = [
    { label: 'Solicitudes en 24 h', icon: 'arrow-left-right', value: '1,284,560' },
    { label: 'Tiempo de respuesta p95', icon: 'clock-3', value: '142 ms' },
    { label: 'Tasa de error en 24 h', icon: 'triangle-alert', value: '0.03%' },
  ];
  resources = [
    { label: 'CPU', value: '4 núcleos', usage: 28 },
    { label: 'Memoria', value: '4.6 de 8 GB', usage: 58 },
    { label: 'Disco', value: '42 de 128 GB', usage: 33 },
  ];
  latency = [
    74, 86, 62, 44, 55, 67, 98, 124, 119, 108, 115, 153, 178, 148, 126, 105, 84, 110, 131, 118, 112, 98,
    83, 79,
  ].map((ms, i) => ({ ms, hour: time.format(now - (23 - i) * 60 * minute) }));
  sample = 23;
  query = '';
  actor = '';

  stamp(at: number) {
    return date.format(at) + ' · ' + time.format(at);
  }

  get reviewed() {
    return initialAlerts.filter((a) => !this.alerts.some((pending) => pending.id === a.id));
  }

  review(id: string) {
    this.alertsChange.emit(this.alerts.filter((a) => a.id !== id));
  }

  get log() {
    const term = this.query.trim().toLocaleLowerCase('es-MX');
    return [
      ...this.events.map((e) => ({ ...e, actor: 'Superadmin' })),
      ...systemEvents.map((e) => ({ ...e, actor: 'Sistema' })),
    ]
      .filter(
        (e) =>
          (!this.actor || e.actor === this.actor) &&
          (e.title + ' ' + e.detail).toLocaleLowerCase('es-MX').includes(term),
      )
      .sort((a, b) => b.at - a.at);
  }
}
