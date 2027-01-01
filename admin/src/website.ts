import { Component, input, signal } from '@angular/core';
import { money, number } from './format';

type Offer = { code: string; title: string; discount: number; due: number; ends: number };
type Period = {
  days: number;
  views: number;
  sessions: number;
  clicks: number;
  buttons: { key: string; hits: number }[];
};
type Report = {
  periods: Period[];
  now: number;
  enabled: boolean;
  sandbox: boolean;
  templates: Offer[];
  active: Offer | null;
  history: (Offer & { starts: number; stopped: number | null; uses: number })[];
};

@Component({
  selector: 'point-website',
  templateUrl: './website.html',
  styleUrl: './website.css',
})
export class Website {
  request = input.required<(path: string, body?: object) => Promise<any>>();
  report = signal<Report | null>(null);
  preview = signal<Offer | null>(null);
  busy = signal(false);
  message = signal('');
  index = 1;
  money = money;
  number = number;
  labels: Record<string, string> = {
    plans: 'Ver planes',
    demo: 'Probar una venta',
    login: 'Iniciar sesión',
    app: 'Abrir Caja',
    wallet: 'Abrir Wallet',
    local: 'Abrir Esencial local',
    pro: 'Explorar Pro',
    plus: 'Explorar Plus',
    charge: 'Simular cobro',
    install: 'Instalar',
    features: 'Funciones',
    coupon: 'Copiar cupón',
    settings: 'Configuración de Caja',
    product: 'Cómo funciona',
    guide: 'Preguntas',
  };
  alreadyUsed(code: string) {
    return (o: Offer) => o.code === code;
  }
  date(ms: number) {
    return new Date(ms).toISOString().slice(0, 10);
  }
  ngOnInit() {
    void this.refresh();
  }
  async refresh(offer?: Offer, publish = false) {
    if (this.busy()) return;
    this.busy.set(true);
    this.message.set('');
    this.preview.set(null);
    try {
      if (offer) await this.request()('platform/website', { code: offer.code, due: offer.due, publish });
      this.report.set(await this.request()('platform/website'));
      if (offer) this.message.set(publish ? 'Campaña publicada.' : 'Campaña detenida.');
    } catch {
      this.report.set(null);
      this.message.set(
        'No se pudo verificar el estado de la web. Actualiza antes de volver a intentar.',
      );
    } finally {
      this.busy.set(false);
    }
  }
}
