import { bootstrapApplication } from '@angular/platform-browser';
import { Owner } from './owner';

bootstrapApplication(Owner).catch(console.error);
if ('serviceWorker' in navigator && window.isSecureContext)
  navigator.serviceWorker.register('/sw.js').catch(() => {});
