# Point · Plan de ejecución del backend

Consulta también el [diagnóstico de producción](../PRODUCCION.md) para los cambios de WebSocket, el panel conectado, la app biométrica y la integración con Mercado Pago en pruebas.

El alcance funcional sale de la caja Angular/Tauri, Flutter y Wallet de este repositorio. El criterio de cierre de una función de servidor es que tenga contrato, persistencia cuando corresponda, verificación de permisos y una prueba de su resultado. Una ruta disponible no implica que las tres interfaces hayan migrado.

| Etapa | Entrega | Comprobación de aceptación |
| --- | --- | --- |
| 1. Persistencia | Rust, Axum, SQLite, migraciones incrementales, transacciones, límites y respaldo | Actualizar una base de la primera versión sin perder pedidos. Reabrir tras caída y restaurar un respaldo |
| 2. Identidad | Alta de negocio y sucursales, usuarios, credenciales, roles, revocación, bitácora y cursor de cambios | Impedir acceso entre negocios y sucursales. Invalidar sesiones al cambiar el acceso. Rechazar operaciones fuera del rol |
| 3. Caja | Productos, cajas, apertura, corte, pausas, pagos simples y mixtos, tickets, historial, devoluciones, cambios y autorizaciones | Cobrar una sola vez, conservar importes en centavos y evitar sobreventa o doble reembolso ante carreras |
| 4. Inventario | Altas, edición, archivo, códigos, movimientos, traspasos, conteos, lotes, caducidad, merma y promociones | Conservar unidades en traspasos, rechazar conteos desactualizados y validar precios y disponibilidad |
| 5. Gestión | Proveedores, compras, gastos, conciliación, rentabilidad, cotizaciones, apartados, abonos, facturación de ejemplo, garantías, recompensas y favoritos | Probar recepción y cancelación, abonos y devolución de stock. Reconciliar resultados con las operaciones de caja |
| 6. Tienda | Publicación de catálogo, WhatsApp simulado, pedidos, seguimiento y entrega | Publicar solo datos permitidos, verificar importes, mantener reintentos y estados terminales |
| 7. Wallet | Registro por PIN, acceso, cierre de sesión, vinculación, entrega y revisión de tickets, puntos y canjes | Aislar cuentas, impedir doble acreditación y doble canje, probar con el puente y la PWA |
| 8. Consultas e integración | Resumen, comparativas, alertas, reabastecimiento, exportación y datos para el asistente. Conexión de clientes y recuperación de cambios | Validar dos sesiones, permisos y recuperación después de perder una respuesta. Comprobar la caja real en navegador |
| 9. Operación | Integración continua, carga, copias, restauración y documentación | Ejecutar pruebas Rust, Bun, navegador y mediciones con datos temporales. Registrar qué requiere infraestructura externa |

## Resultado de la ejecución local

| Etapas | Estado y evidencia |
| --- | --- |
| 1 y 2 | Implementadas. Las [pruebas de acceso y migración](src/access_tests.rs) comprueban aislamiento, permisos, revocación y actualización de la base. Las [pruebas de persistencia](src/tests.rs) incluyen fallos de confirmación, respaldo y reintentos concurrentes |
| 3 y 4 | Implementadas en la [API de caja](SALES.md). Las [pruebas de caja](src/sales_tests.rs) cubren la última unidad ante cobros simultáneos, reembolsos, cambios, promociones, cierres, conteos, traspasos y exportación |
| 5 | Implementada en la [API de gestión](OPERATIONS.md). Las [pruebas de gestión](src/operations_tests.rs) comprueban compras, apartados, garantías, canjes y reportes después de devoluciones |
| 6 | Implementada. La tienda del POS publica desde inventario y revalida los pedidos al preparar y entregar. La [prueba de navegador](../tests/growth.cjs) usa el catálogo de la caja local |
| 7 | Implementada con PIN de prueba. Las [pruebas de Wallet](src/wallet_tests.rs) cubren paginación, sesiones y canjes concurrentes. La [prueba de Chrome](../tests/wallet.cjs) verificó registros, QR, tickets de dos comercios, PDF y consulta sin red |
| 8 | Web, Tauri y Flutter sincronizan caja e inventario por sucursal con el servidor Rust. La [prueba HTTP](verify.ts) une personal, venta, puntos y Wallet. En la aplicación de Tauri empaquetada para macOS se verificaron el acceso, la apertura de caja, la navegación a inventario, el alta de un producto y la consulta desde el servidor |
| 9 | Pruebas y mediciones locales ejecutadas. Se agregó la verificación de Rust al flujo de CI. La [guía de operación](README.md) incluye recuperación y resultados de carga. La ejecución remota y el despliegue quedan pendientes |

Pasaron 38 pruebas de Rust, 67 de Bun y 77 de Flutter con datos temporales. Los escenarios de [venta y corte de red](../tests/rust-register.cjs) y [control de existencias](../tests/rust-stock.cjs) usan dos sesiones en Chrome. [La integración Flutter](../mobile/test/pos_live_test.dart) ejecuta operaciones de dos sucursales contra el mismo puente. Las pruebas en teléfonos físicos y la validación de infraestructura remota quedan pendientes.

## Límites entre sistema y dispositivo

El lector USB/Bluetooth, la cámara, los PDF, la impresión, el cartel, los QR, el almacenamiento sin conexión y el lector vinculado por Tauri se ejecutan en los dispositivos. El servidor aporta los datos y valida las operaciones económicas. El asistente local puede clasificar la pregunta sin enviar texto libre. Los pagos, el canal WhatsApp y la factura del prototipo conservan su carácter de simulación. Para operar dinero real, timbrar, enviar mensajes o comprobar titularidad de un número se necesitan integraciones y credenciales de los proveedores elegidos.

## Orden de liberación

1. **Transición de datos.** Las pantallas tienen modo conectado. Los datos de demostración se mantienen separados. Si se requiere importar una instalación anterior, cotejar existencias, movimientos, saldos y folios antes de cambiar el origen de datos.
2. **Trabajo sin conexión.** Implementado y probado con cortes, reinicios, pérdida de respuesta y conflictos de existencias. Ensayar en los equipos físicos de cada comercio, dimensionar la cuota local y comprobar el procedimiento de conciliación con el personal.
3. **Cuentas e integraciones reales.** Verificar la titularidad de números y la recuperación de acceso. Para cada proveedor elegido, validar las operaciones y los reintentos en su entorno de pruebas y conciliar el resultado antes de habilitar transacciones reales.
4. **Producción.** Desactivar las rutas de demostración, aislar la API detrás de TLS, rotar secretos, probar restauraciones desde copias cifradas fuera del equipo y ensayar carga sostenida y caída del nodo. Medir latencia, errores, espacio en disco y tiempo de recuperación antes de dimensionar infraestructura. Los despliegues públicos existentes conservan su configuración de demostración.
