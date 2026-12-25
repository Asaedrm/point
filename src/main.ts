import { bootstrapApplication } from '@angular/platform-browser';
import { registerLocaleData } from '@angular/common';
import es from '@angular/common/locales/es-MX';
import { LOCALE_ID } from '@angular/core';
import { App } from './app/app';
if (location.hash.startsWith('#ticket/')) {
  import('./app/ticket-web').then((m) => m.displayReceipt());
} else {
  registerLocaleData(es);
  bootstrapApplication(App, { providers: [{ provide: LOCALE_ID, useValue: 'es-MX' }] }).catch(
    console.error,
  );
}
