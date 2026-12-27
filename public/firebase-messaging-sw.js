// Dedicated Firebase worker. Leave Caja's offline cache and fetch handler alone.
const copy = {
  order: 'Nuevo pedido en tu tienda. Abre Caja para prepararlo.',
  stock: 'Un producto llegó al mínimo. Revisa el inventario.',
  cut: 'Se registró un corte de caja. Revisa el cierre.',
  refund: 'Se registró una devolución. Consulta el historial.',
};

self.addEventListener('push', (event) => {
  let data;
  try {
    data = event.data.json()?.data;
  } catch {
    return;
  }
  if (!Object.hasOwn(copy, data?.kind) || !/^\d{1,20}$/.test(data?.delivery)) return;
  event.waitUntil(
    self.registration.showNotification('Cobrario', {
      body: copy[data.kind],
      icon: '/caja-192.png',
      tag: 'cobrario-' + data.delivery,
    }),
  );
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const caja = windows.find((c) => new URL(c.url).origin === self.location.origin);
      if (caja) return caja.focus();
      return self.clients.openWindow('/');
    })(),
  );
});
