# Tarifas y conciliación de membresías

**Las tarifas se mantienen.** Esencial es gratis. Pro cuesta $79 MXN y Plus $149 MXN por negocio al mes, con todas sus sucursales. La conciliación comercial es manual y está desactivada por defecto. La versión 9 de SQLite no activa suscripciones ni cambia el precio de las vigentes.

Cobrario registra un comprobante externo y permite que el titular de plataforma lo coteje. El sistema no consulta al banco, no inicia cargos o renovaciones automáticas y no devuelve dinero al pagador. Para comprobar la autenticidad del cobro o tramitar un reembolso se usa el proveedor de pago. Mantén fuera del registro los datos de tarjeta, credenciales y datos personales del pagador.

## Ambientes

| Configuración de la API | Resultado |
| --- | --- |
| `POINT_TRIALS=1` | Libro de pruebas separado, cupones y simulaciones. Nunca habilita derechos comerciales, aun con la bandera de conciliación. |
| `POINT_RELEASE=1`, sin pruebas ni Wallet demo | Libro comercial. El titular puede importar contabilidad. Con la conciliación apagada el plan efectivo es Esencial. |
| El mismo entorno de distribución con `POINT_MEMBERSHIP_SETTLEMENTS=1` y titular configurado en `POINT_SUPER_ADMIN` | El titular con segundo factor puede confirmar comprobantes en Admin. Se aplican únicamente las vigencias confirmadas y sin reembolso. |
| Sin release ni pruebas explícitas, con Wallet demo fuera de pruebas o con valores de configuración desconocidos en las banderas de pruebas | El acceso al libro comercial se rechaza. |

En distribución, deja `POINT_TRIALS` y `POINT_WALLET_DEMO` ausentes o en `0`. Al apagar la conciliación, las fechas siguen corriendo. Al volver a habilitarla se recupera solo el tiempo vigente. Los reembolsos importados mientras estaba apagada siguen aplicando.

Usa bases, credenciales y orígenes distintos en pruebas y distribución. Para ensayar la ruta comercial usa únicamente un proceso local con una base desechable y cuentas ficticias, como hace `verify-memberships.ts`. El servidor selecciona el libro. Una referencia idéntica en dos ambientes corresponde a dos registros independientes. Las activaciones y cupones de prueba permanecen en su propio registro.

## Cotejo del comprobante

En **Admin → Ventas de membresías**, abre las tarifas y localiza la versión por fecha UTC del cobro. El resumen de pendientes, reembolsos e importes fuera de tarifa abarca todo el historial. Las gráficas y el archivo CSV usan los filtros seleccionados. Los reembolsos corrigen el importe neto en el día del cobro original.

El portal usa `/api/pos/platform/membership-sales`. La ruta privada en Rust es `/v1/pos/platform/membership-sales`. Solo admite la sesión del titular de plataforma en Admin. `GET` devuelve totales agregados, `rates`, `reconciliationEnabled` y, en distribución, `review`. Los ejemplos usan referencias ficticias.

1. Registra el pago externo con **Importar CSV** o un `POST` con `payments`. Cada lote admite de 1 a 250 filas. El archivo usa pesos con punto decimal. La API usa centavos enteros. El servidor conserva el resumen SHA-256 de la referencia, asigna la versión aplicable al día del cobro y rechaza cambios de negocio, plan, fecha o importe original. Una importación por sí sola no concede acceso.

```json
{"payments":[{"reference":"banco:ejemplo-1","tenant":"tienda-ejemplo","plan":"Plus","day":"2026-01-31","gross":14900,"refunded":0}]}
```

2. Coteja el comprobante liquidado con la fuente externa. Verifica referencia, negocio, plan, fecha, moneda MXN, importe y devolución acumulada. Usa **Conciliar pago**, revisa la tarifa mostrada, marca la confirmación y envía una sola referencia. El `POST` de conciliación es independiente de la importación.

```json
{"reconciliation":{"reference":"banco:ejemplo-1","tenant":"tienda-ejemplo","plan":"Plus","paidAt":"2026-01-31","gross":14900,"refunded":0,"currency":"MXN","status":"paid","rateVersion":1,"confirmed":true}}
```

3. Comprueba la respuesta. `status` describe el pago. `starts` y `until` delimitan su vigencia en milisegundos Unix UTC. `active` se calcula al consultar. Este ejemplo corresponde a una confirmación durante febrero, antes del vencimiento.

```json
{"status":"paid","plan":"Plus","rateVersion":1,"starts":1769817600000,"until":1772236800000,"active":true,"unchanged":false}
```

4. Comprueba en **Planes y suscripción** del negocio el periodo actual y el último movimiento. `GET /v1/pos/subscription` requiere sesión del dueño. En modo comercial indica `commercial`, `plan`, `until`, y según corresponda `scheduled`, `lastPayment`, `paidThrough`, `throughId` y `cancelAtEnd`. El último movimiento puede ser de un periodo futuro, vencido o reembolsado. Los derechos se determinan por el plan efectivo. La pantalla omite referencias externas y datos del titular de plataforma.

## Vigencia y recuperación de una respuesta

- Confirma en orden cronológico por negocio. Cada pago comercial confirmado cubre un mes natural. Empieza a las 00:00 UTC del día contable o al vencer el último periodo ya pagado, lo que ocurra después. Las nuevas confirmaciones de Pro y Plus se encadenan para aprovechar cada mes completo. Las confirmaciones previas a la versión 9 conservan sus fechas, incluidos los solapamientos históricos en los que prevalece Plus.
- El inicio se incluye y el final se excluye. Para el 31 de enero de 2026, el final es el 28 de febrero a las 00:00 UTC. Se usa el último día del mes si el día original no existe. La app muestra la hora local del equipo. Un comprobante tardío de un periodo vencido no inicia un mes nuevo desde la fecha de confirmación.
- Al perder la respuesta, repite con la misma referencia y los mismos campos. Una conciliación idéntica devuelve `unchanged: true` y las fechas originales sin duplicar meses. `active` puede cambiar al cruzar una fecha límite. Un reembolso posterior invalida un reintento desactualizado.
- Una activación de prueba usa el `requestId` original, plan, meses, total y versión ofertados. La app conserva el intento pendiente fuera de la cola de ventas. Si usaste un cupón, vuelve a escribirlo tras reiniciar. Solo se guarda una huella del cupón junto al intento. Consultar el plan no activa otro periodo.

## Cancelación por el dueño y acceso a la cartera

En **Planes y suscripción → Volver a Esencial**, revisa la fecha y confirma. Se conserva **todo el tiempo ya pagado**, incluidas renovaciones y cambios de plan pendientes. Si hay un Pro programado al terminar Plus, ese Pro se mantiene hasta su vencimiento. Un pago nuevo, independiente y conciliado después de cancelar genera su propio periodo. La cancelación no devuelve dinero ni detiene domiciliaciones de un proveedor externo.

En distribución, `POST /v1/pos/subscription/cancel` toma el `throughId` y el valor de `paidThrough` recién consultados. Envía este último en `untilMs` y genera un UUID para el intento. Un ejemplo ficticio sería el siguiente.

```json
{"requestId":"de41ae24-8c59-42c7-9b0b-6fb58ca74b59","throughId":7,"untilMs":1772236800000}
```

Repite exactamente la misma solicitud si la respuesta se pierde. Si otra confirmación cambió la fecha o el último periodo, actualiza el plan antes de volver a confirmar. En pruebas se usa el cuerpo `{}`. Ninguno de los dos formatos puede cancelar la suscripción del otro ambiente.

Al vencer, el negocio vuelve a Esencial. **La cartera de fiado sigue disponible**. Los usuarios autorizados pueden consultar saldos y movimientos, registrar abonos con una caja abierta y conservar la relación con Wallet. Se siguen aplicando el alcance por sucursal y los permisos del operador. El vencimiento no borra deudas, ventas, existencias ni pedidos anteriores. Al terminar Plus se pausan el catálogo público y los pedidos nuevos, y se conserva la atención de pedidos existentes. Un turno LAN iniciado antes de vencer puede terminar de sincronizarse y cerrarse.

## Reembolsos y discrepancias

Vuelve a importar la fila original con el importe **acumulado** reembolsado en `refunded`. Una devolución parcial o total retira de inmediato la vigencia de esa referencia. Los periodos pagados por separado conservan sus fechas. Puede quedar un intervalo en Esencial hasta que empiece la siguiente vigencia. Para registrar la revisión, confirma con `status: "refunded"`, `confirmed: true` y el acumulado positivo exacto. La respuesta de conciliación tendrá `active: false`, `starts: null` y `until: null`. El acumulado no puede disminuir.

La primera confirmación y el primer reembolso notifican a las sucursales afectadas sin incluir importes, referencia ni identidad del operador. Un reintento idéntico no duplica esa notificación. Admin distingue los pagos pendientes, las devoluciones por revisar y los importes fuera de tarifa. Un importe distinto al de la tarifa del día puede quedar registrado para contabilidad, pero no concede derechos.

| HTTP | Qué revisar |
| --- | --- |
| 400 | Campos, moneda, estado, importes, fecha y confirmación explícita. |
| 403 | Ambiente, permisos del titular o del dueño y portal de origen. |
| 409 | Coincidencia con el registro, versión de tarifa, orden de fechas, titular activo, acumulado de devolución o periodo actualizado tras consultar el plan. |

## Migración y salida sin modificar precios

1. Sincroniza las cajas y verifica un respaldo antes de migrar. Conserva la copia original separada. El servidor anterior no puede abrir una base v9. Sigue la [guía de migración](README.md) para el resto del punto de venta.
2. Ensaya en una copia aislada. La migración `rates.sql` introduce `membership_rates`, `membership_payment_rates`, `membership_trial_rates` y `membership_cancellations`. La versión 1 conserva los 7 900 y 14 900 centavos vigentes en ambos ambientes. Los pagos, reembolsos y activaciones previos conservan sus derechos y fechas. Una importación antigua pendiente sigue sin conceder acceso.
3. Valida la copia con `point-api verify`. Verifica un pago anterior, su reintento, un pago pendiente, una devolución y el acceso a fiado en Esencial. Un respaldo restaurado obliga a iniciar sesión de nuevo. Si hace falta revertir, usa una copia anterior aislada y concilia todos los movimientos posteriores antes de reanudar el servicio.
4. Actualiza en conjunto API, Admin, Caja y app móvil. Conserva la conciliación desactivada si ya lo estaba y evita interrumpir el servicio de negocios con vigencias activas. Comprueba el perfil del servidor, segundo factor, respaldo y conciliación de prueba antes de cualquier activación autorizada. No se requiere editar los precios para esta actualización.
5. Para una decisión tarifaria futura, incorpora por migración una versión consecutiva por plan y ambiente con fecha UTC posterior a hoy y a la última versión. Las tarifas previas son inmutables. Ensaya antes y después de la fecha en pruebas. Los comprobantes se cotejan con la versión del día original. Los clientes que omiten `rateVersion` solo pueden confirmar la versión 1. No existe un editor de precios en el portal.

## Pruebas locales

Desde `backend/` se pueden ejecutar las comprobaciones con bases desechables.

```sh
cargo test --locked --offline membership
cargo build --locked --offline
bun --no-env-file verify-memberships.ts
```

El ensayo HTTP usa exclusivamente `127.0.0.1`. Verifica separación de ambientes, segundo factor, confirmación concurrente, cancelación, copia recuperada, sesiones revocadas, reembolsos y un abono de $40 sobre $100 tras volver a Esencial. Desde la raíz, con los clientes locales ya compilados, `tests/settlement-e2e.ts` y `tests/subscription-resilience.cjs` cubren Admin y Caja. Las pruebas de Flutter están en `mobile/test/subscription_test.dart` y `mobile/test/inventory_test.dart`.
