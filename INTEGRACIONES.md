# Fase 5 · Integraciones y recompra

Esta guía cubre las seis mejoras finales del [plan de 29 mejoras](PLAN-POS.md). Las pruebas usan comercios ficticios. No se activó ningún proveedor, no hubo cargos reales y el precio de la suscripción sigue igual.

## Qué puede usar cada persona

| Necesidad | Dónde empezar | Alcance y prueba |
|---|---|---|
| 24. Completar con tarjeta | Caja → Cobrar. En Flutter, **Resto en tarjeta**. | [Venta mixta](outputs/integraciones-fase-5/mixto-escritorio.png) y [cotejo](outputs/integraciones-fase-5/deposito.png). Conector por sucursal desactivado por defecto. Falta validación física. |
| 25. Pedir una factura | Historial → Ticket → **Facturar ticket** | [Enlace de autofactura](outputs/integraciones-fase-5/facturar-ticket.png), XML, abonos, cancelación y notas de devolución [en ensayo](PROVEEDORES.md). Los documentos carecen de valor fiscal. |
| 26. Volver a comprar | Wallet → **Mis pedidos y recompras** | [Revisar precio y sustituir faltantes](outputs/integraciones-fase-5/wallet-recompra.png), compartir y reservar una vez. El comprador elige horario y [paga al recoger](RECOMPRA.md). |
| 27. Recargar o pagar agua | Caja → **Recargas y servicios** | [Revisar referencia y margen](outputs/integraciones-fase-5/revisar-servicio.png), [recuperar un pendiente](outputs/integraciones-fase-5/recarga-pendiente.png). Solo [saldo y servicios simulados](PROVEEDORES.md). |
| 28. Apartar mercancía para otro canal | **Canales y entregas** | [Entregas locales](outputs/integraciones-fase-5/entrega-escritorio.png) de un SKU. Mercado Libre admite consulta autorizada, reserva previa y conciliación manual. [Límites de pedidos y devoluciones](CANALES.md). |
| 29. Autorizar a otra persona | Wallet → **Compras autorizadas** | [Aceptación, límite de compra, puntos y caducidad](outputs/integraciones-fase-5/wallet-autorizada.png). El autorizado paga en efectivo. El permiso se puede revocar, no da acceso a saldo bancario, fiado ni historial personal. [Reglas completas](RECOMPRA.md). |

En móvil el personal abre estas herramientas desde **Más**. Los compradores abren Wallet en el navegador del teléfono o del escritorio. Cada herramienta aparece según la conexión, el perfil y la configuración de la sucursal.

## Cobrar $40 con $15 en efectivo

1. Comprueba el turno, el total y la sucursal. Abre **Cobrar** y escribe **15** en efectivo.
2. Pulsa **Completar con tarjeta** en escritorio o **Resto en tarjeta** en la app. Confirma **Cobrar $25.00 con tarjeta**. [Ver pantalla](outputs/integraciones-fase-5/mixto.png).
3. Entrega el ticket al confirmar la venta. Debe mostrar $15 en efectivo, $25 en tarjeta y una referencia de Point. Solo los $15 entran al efectivo esperado del cajón.
4. Para revisar el depósito abre **Cajas → Cobros con Point** o **Más → Cobros con Point**. Entra en el ticket y compara el estado de cuenta. Si por esos $25 se cobró $1 de comisión y recibiste $24, captura los dos montos y el folio del movimiento. **Confirmar cotejo** comprueba la suma contra el cargo menos los reembolsos ya confirmados. Es una comprobación manual por operación. [Ver cotejo](outputs/integraciones-fase-5/deposito-escritorio.png).

Para una venta enteramente con tarjeta elige **Tarjeta**. La división integrada admite efectivo exacto y una tarjeta en el mismo turno. Requiere conexión. Usa ventas ordinarias de mostrador. Los pedidos para recoger, códigos delegados, fiado y las presentaciones o envases con tratamiento especial tienen flujos independientes.

## Si se interrumpe un cobro

- **La terminal no responde.** Conserva el carrito y vuelve a consultar la misma orden con la misma cuenta, sucursal y turno. Evita iniciar otra venta o pedir otro pago. Si la orden está aprobada, termina el ticket original.
- **Falta el número de orden.** Si aparece en Point, el cajero que inició la venta puede abrir el movimiento pendiente en **Cobros con Point** e introducir el identificador que empieza por `ORD`. **Verificar y vincular** consulta al proveedor y comprueba la referencia y el importe. Vuelve al ticket y consulta su estado. Si hay discrepancias conserva el intento y pide revisión.
- **Aprobación sin ticket.** Verifica en la caja original si falta sincronizar la venta. Si ya no se puede completar y se descartaron todos los pendientes, el propietario puede solicitar la devolución desde la orden. Vuelve a abrirla para enviarla y comprobar el resultado.
- **Devolución de productos.** Usa el ticket original. Reintegra en efectivo únicamente lo que indique ese medio. Desde **Cobros con Point** abre **Reembolso pendiente** y pulsa **Reembolsar o consultar**. La parte de tarjeta queda pendiente hasta verificarla con el proveedor. Si se pierde la respuesta, consulta el mismo movimiento. Una devolución posterior al cotejo requiere revisar también el estado de cuenta.

## Antes de un piloto

1. Sincroniza las cajas, revisa los movimientos externos, cierra los turnos y prueba una [copia de seguridad con SQLite v11](deploy/ci/README.md#actualizar-a-sqlite-v11). Al restaurar una copia se conservan los movimientos y se invalidan las autorizaciones delegadas, enlaces de autofactura y carritos sin confirmar.
2. Para Point usa un proceso de distribución y una cuenta autorizada por comercio. El lanzador de producción `deploy/ci/api.ts` lee `POINT_CARD_ACCOUNTS` solo en el servidor. Es la ruta absoluta a un archivo privado, con permisos 0600 fuera del repositorio. El archivo contiene un arreglo JSON de objetos con `enabled` en verdadero, `mode` igual a `live` y los campos de texto `tenant`, `branch`, `seller`, `terminal` y `token`. Cada sucursal tiene una terminal exclusiva. Sin ese archivo no se habilitan órdenes físicas. No copies credenciales en Caja, Flutter, Git, capturas o respaldos de prueba.
3. Valida cuenta y equipo, rechazo, espera, interrupción antes y después de aprobar, comisión, depósito, devolución parcial y total. Revisa los resultados contra la cuenta del comercio. Consulta las referencias de Mercado Pago para [crear](https://www.mercadopago.com.mx/developers/es/reference/in-person-payments/point/orders/create-order/post), [consultar](https://www.mercadopago.com.mx/developers/es/reference/in-person-payments/point/orders/get-order/get) y [reembolsar una orden](https://www.mercadopago.com.mx/developers/es/reference/in-person-payments/point/orders/refund-order/post).
4. Para facturación y servicios falta contratar e implementar los adaptadores reales, verificar los casos fiscales con el asesor y medir el costo por documento o transacción. El modo de prueba permanece cerrado en distribución.
5. Para Mercado Libre valida demanda y acceso de lectura. El piloto admite una unidad por orden externa, sin variantes ni Full. El dueño administra las publicaciones y confirma pagos, salidas y devoluciones. Para Wallet revisa el consentimiento, simula una revocación y mide pedidos repetidos y tiempos de recogida.

## Cómo reproducir las verificaciones

En una instalación de desarrollo con las dependencias del proyecto, Chrome, Rust y Flutter disponibles, ejecuta estos comandos desde la raíz.

```sh
cargo test --manifest-path backend/Cargo.toml --locked
bun --no-env-file test tests
bun --no-env-file run test:integrations
(cd mobile && flutter test --no-pub)
```

El recorrido integrado usa SQLite temporal, puertos locales, simulación de la API de Point y datos de prueba. Se comprueban los perfiles de ensayo y distribución con cuentas ficticias, la pérdida de respuesta al crear una orden y al reembolsar, los reinicios y la recuperación de un carrito de Wallet después de recargar la página.
