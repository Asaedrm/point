import { signal } from '@angular/core';
import { staging } from '../build-profile';
import { appOrigin, legacyPointOrigin } from '../wallet-origins';
import type { RegisterSync } from './pos-sync';
import { savedCarts } from './register-recovery';

const marker = 'point.app.transferred.v1';
const isReplica = (key: string) =>
  key.startsWith('point.pos.production.v1/') || key.startsWith('point.pos.release.v1/') || key.startsWith('point.pos.v1/');

export function unfinishedWork(storage: Storage): string {
  // Check every local account, including operators currently signed out.
  // Only inspect flags. Never copy snapshots, bindings or receipt data to App.
  try {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key?.startsWith('point.lan.ticket.v1/'))
        return 'Revisa el ticket pendiente en Caja local antes de continuar.';
      if (key?.startsWith('point.trial.v1/point.pos.'))
        return 'Revisa la activación pendiente en Planes y suscripción antes de continuar.';
      if (!key || !isReplica(key)) continue;
      const saved = JSON.parse(storage.getItem(key)!);
      if (!Array.isArray(saved.queue) || !Array.isArray(saved.state?.branches)) throw Error();
      if(saved.reserves?.length) return 'Sincroniza y libera los cupos de fiado de cada cuenta antes de cambiar de aplicación.';
      if (saved.queue.length || saved.conflict || saved.dirty || saved.creditPending || saved.counterPending)
        return 'Hay operaciones sin confirmar. Sincroniza cada cuenta pendiente desde Caja.';
      if (saved.state.recovery?.terminal)
        return 'Hay un cobro de tarjeta sin confirmar. Revisa la orden en la cuenta que la inició.';
      if (savedCarts(storage, key, saved.state).length)
        return 'Pausa o termina los tickets de cada cuenta antes de continuar.';
      for (const branch of saved.state.branches) {
        if (branch.pendingGift) return 'Termina el canje pendiente en su sucursal antes del cambio.';
        if (branch.lanActive)
          return 'Cierra y concilia el turno de Caja local desde el equipo que lo abrió.';
      }
    }
  } catch {
    return 'No pudimos verificar los datos de Caja. Consérvalos y pide ayuda antes de cambiar de equipo.';
  }
  return '';
}

export class TerminalTransition {
  readonly legacy = location.origin === legacyPointOrigin;
  readonly arrival = signal(location.origin === appOrigin && location.hash === '#bienvenida');
  readonly moved = signal(this.legacy && localStorage.getItem(marker) === '1');
  readonly recovery = signal(false);
  readonly busy = signal(false);
  readonly message = signal('');
  readonly destination = appOrigin;
  get continueAt() {
    // Preserve only public access routes, never a query, buyer QR or session fragment.
    return ['#registro', '#recuperar', '#vincular'].includes(location.hash)
      ? appOrigin + '/' + location.hash
      : appOrigin;
  }
  confirmed = false;

  reset() {
    this.confirmed = false;
    this.message.set('');
  }

  onStorage(event: StorageEvent) {
    if (this.legacy && event.key === marker && event.newValue === '1') this.moved.set(true);
  }

  resumeHere() {
    // This is a conscious rollback after the operator has reconciled and closed App.
    if (!this.moved() || !this.confirmed || this.busy()) return;
    localStorage.removeItem(marker);
    this.reset();
    this.moved.set(false);
    this.recovery.set(false);
  }

  private async checkApp() {
    const response = await fetch(appOrigin + '/manifest.webmanifest', {
      mode: 'cors',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(6500),
    });
    if (!response.ok) throw Error();
    const manifest = await response.json();
    if (manifest.id !== '/' || manifest.name !== (staging ? 'Cobrario App Staging' : 'Cobrario App'))
      throw Error();
  }

  async move(pos: RegisterSync, activeWork: () => boolean) {
    if (this.busy() || !this.legacy || !this.confirmed || this.moved() || !pos.connected) return;
    const scope = pos.scope;
    this.busy.set(true);
    this.message.set('');
    try {
      if (activeWork())
        return this.message.set('Termina o pausa los carritos y revisa los cambios locales.');
      if (!navigator.onLine) return this.message.set('Necesitas conexión para cambiar a App.');
      if (navigator.locks?.query) {
        const locks = await navigator.locks.query();
        if ((locks.held?.filter((lock) => isReplica(lock.name ?? '')).length ?? 0) > 1)
          return this.message.set(
            'Cierra las demás pestañas de Caja de este equipo y vuelve a intentar.',
          );
      }
      await pos.sync(true);
      const pending = unfinishedWork(localStorage);
      if (pending) return this.message.set(pending);
      if (!pos.online || pos.issue || pos.conflict || !pos.isCurrent || pos.scope !== scope)
        return this.message.set('Revisa la sincronización y vuelve a intentarlo en línea.');
      try {
        await this.checkApp();
      } catch {
        return this.message.set(
          'No pudimos comprobar que App esté disponible. Puedes seguir usando Caja.',
        );
      }
      // Recheck after both network calls. No forced navigation on a failed logout.
      if (
        activeWork() ||
        !navigator.onLine ||
        !pos.online ||
        !pos.isCurrent ||
        pos.scope !== scope ||
        pos.queue.length ||
        pos.pendingReview ||
        pos.pendingGift ||
        unfinishedWork(localStorage)
      )
        return this.message.set(
          'Algo cambió en Caja. Revisa los pendientes antes de volver a intentarlo.',
        );
      await pos.call('logout', {});
      if (pos.scope && pos.scope !== scope) return;
      await pos.logout('revoked');
      localStorage.setItem(marker, '1');
      this.moved.set(true);
      this.reset();
      location.assign(appOrigin + '/#bienvenida');
    } catch {
      this.message.set(
        'No se pudo confirmar el cambio. Verifica la sesión y la conexión antes de reintentar.',
      );
    } finally {
      this.busy.set(false);
    }
  }
}
