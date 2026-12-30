import { Component, ChangeDetectorRef, inject } from '@angular/core';
import { posApi } from '../connection';
import { posProfileHeaders, setPageTitle } from '../build-profile';
import { Receiver } from './receiver';
import { exampleReceiver, saveXml } from './provider-model';
@Component({
  selector: 'point-app',
  imports: [Receiver],
  styleUrls: ['./counter.css', './providers.css'],
  template: ` <main class="guest panel">
    <small>Cobrario · Autofactura</small>
    <h1>Factura de prueba</h1>
    <p class="notice">Simulación sin timbrado ni valor fiscal. No ingreses datos personales.</p>
    @if (sale) {
      <h2>Ticket #{{ sale.ticket }} · $ {{ (sale.amount / 100).toFixed(2) }}</h2>
      @if (!submitted) {
        <pt-receiver [value]="receiver" />
        <button class="primary" [disabled]="busy" (click)="call('invoice')">
          Generar XML de prueba
        </button>
      } @else if (result?.xml) {
        <p>Documento de prueba listo. Guárdalo antes de cerrar esta página.</p>
        <button class="primary" (click)="download()">Descargar XML</button>
      } @else if (result?.state === 'rejected') {
        <p>Solicitud rechazada. Pide otro enlace en la tienda.</p>
      } @else {
        <p>Tu solicitud está por confirmar. Puedes consultar el resultado sin repetirla.</p>
        <button class="btn" [disabled]="busy" (click)="call('lookup')">Consultar resultado</button>
      }
    }
    @if (busy) {
      <p role="status">Consultando…</p>
    }
    @if (problem) {
      <p role="alert">{{ problem }}</p>
    }
  </main>`,
})
export class SelfInvoice {
  private cd = inject(ChangeDetectorRef);
  private token = location.hash.slice('#autofactura/'.length);
  private requestId = crypto.randomUUID().replaceAll('-', '');
  receiver = exampleReceiver();
  sale?: { ticket: number; amount: number };
  result?: { state: string; xml?: string };
  submitted = false;
  busy = false;
  problem = '';
  ngOnInit() {
    // Remove the bearer from history while keeping reloads out of the POS.
    history.replaceState(null, '', location.pathname + '#autofactura/');
    setPageTitle('Cobrario · Autofactura de prueba');
    this.call('preview');
  }
  download() {
    if (this.result?.xml && this.sale) saveXml(this.result.xml, this.sale.ticket);
  }
  async call(action: 'preview' | 'invoice' | 'lookup') {
    if (this.busy) return;
    this.problem = '';
    this.busy = true;
    try {
      if (!/^[a-f0-9]{64}$/.test(this.token)) throw Error();
      if (action === 'invoice') this.submitted = true;
      const response = await fetch(posApi + 'self-invoice', {
        method: 'POST',
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        headers: { 'Content-Type': 'application/json', ...posProfileHeaders },
        signal: AbortSignal.timeout(6500),
        body: JSON.stringify({
          action,
          token: this.token,
          requestId: this.requestId,
          ...(action === 'invoice' ? { receiver: this.receiver } : {}),
        }),
      });
      if (!response.ok) {
        if (action === 'invoice' && [400, 422].includes(response.status)) {
          this.submitted = false;
          this.problem = 'Revisa los datos de prueba del receptor.';
          return;
        }
        throw Error();
      }
      const body = await response.json();
      if (action === 'preview') this.sale = body;
      else this.result = body;
    } catch {
      this.problem =
        'No pudimos verificar el enlace. Revisa tu conexión o pide ayuda en la tienda. El enlace dura 15 minutos y se usa una sola vez.';
    } finally {
      this.busy = false;
      this.cd.markForCheck();
    }
  }
}
