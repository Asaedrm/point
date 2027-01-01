import { bootstrapApplication } from '@angular/platform-browser';
import { registerLocaleData } from '@angular/common';
import es from '@angular/common/locales/es-MX';
import { LOCALE_ID } from '@angular/core';
import { App } from './app/app';
function startupFailure() {
  const root = document.querySelector('point-app') ?? document.body;
  const notice = document.createElement('section');
  notice.className = 'panel tile';
  notice.setAttribute('role', 'alert');
  const title = document.createElement('h1');
  title.textContent = 'No se pudo abrir Cobrario';
  const details = document.createElement('p');
  details.textContent =
    'Comprueba la conexión y el almacenamiento de este sitio. Conserva los datos de Caja. Si había un cobro en curso, revisa su estado antes de volver a cobrar.';
  const retry = document.createElement('button');
  retry.className = 'btn';
  retry.textContent = 'Volver a intentar';
  retry.onclick = () => location.reload();
  notice.append(title, details, retry);
  root.replaceChildren(notice);
}
if (location.hash.startsWith('#autofactura/')) {
  import('./app/self-invoice').then(m => bootstrapApplication(m.SelfInvoice)).catch(startupFailure);
} else if (location.hash.startsWith('#ticket/')) {
  import('./app/ticket-web').then((m) => m.displayReceipt()).catch(startupFailure);
} else {
  registerLocaleData(es);
  const config = { providers: [{ provide: LOCALE_ID, useValue: 'es-MX' }] };
  if (new URLSearchParams(location.search).get('local') === '1') {
    import('./app/essential').then(m => bootstrapApplication(m.Essential, config)).catch(startupFailure);
  } else {
    bootstrapApplication(App, config).catch(startupFailure);
  }
}
