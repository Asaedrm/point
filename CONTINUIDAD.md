# Recuperar una venta después de un corte

**Si la terminal dejó de responder, evita cobrar de nuevo, incluso en efectivo.** Conserva el equipo, la cuenta y el ticket originales. Comprueba primero qué registraron la terminal y la caja. La integración con tarjeta de esta versión usa la terminal de prueba, sin cargos reales.

## Guía para caja

Para [ventas fiadas con cupo reservado y pagos externos](COBRO.md), conserva el equipo original y su almacenamiento. Sincroniza cada folio provisional en orden y libera la reserva antes del corte. Ante una referencia externa sin respuesta consulta el intento y coteja el comprobante antes de registrar cualquier corrección.

| Qué pasó | Qué hacer | Cómo saber que se resolvió |
| --- | --- | --- |
| Se fue internet con la caja abierta | Revisa el indicador de sincronización. En una sesión vigente puedes registrar efectivo si la caja está abierta y el equipo guarda los cambios. Evita vender la misma última unidad en dos dispositivos desconectados. | Al reconectar, abre **Sincronización**. Verifica que no queden operaciones pendientes y busca el ticket en Historial. |
| Se apagó la computadora o se cerró la app | Entra con la misma cuenta, sucursal y equipo. Revisa los productos, cantidades, descuentos y efectivo recibido. Vuelve a vincular Wallet si corresponde. | El ticket estará en Historial si ya se guardó la venta. Si solo recuperaste el carrito, confirma con el responsable si se recibió dinero antes del corte. |
| Hay un cobro sin confirmar | Abre **Revisar cobro** y consulta la misma orden. Compara el importe y la hora con la terminal. Si hay otro folio, una orden distinta o productos diferentes, pide ayuda. | Un rechazo explícito permite cambiar de medio de pago. Una aprobación debe quedar ligada a un único ticket. |
| Se aprobó la tarjeta y no aparece el ticket | Conserva el folio. Revisa espacio libre y conexión. Consulta la misma orden para guardar la venta. Si hay un ticket local, sincronízalo antes de volver a cobrar. | El historial muestra un único ticket con ese importe y referencia, sin pendiente de sincronización. |
| La terminal ya no muestra una orden activa | Revisa los movimientos del proveedor, el historial y los pendientes de la misma caja. Si hay un cargo sin resolver, contacta a soporte. Usa **Revisar conciliación** solo si ya comprobaste el resultado. | La app vuelve a preguntar al servidor. Si sigue sin haber orden, en web y escritorio la confirmación retira el aviso y vacía ese carrito. No cancela un cargo ni genera un ticket. |
| Falta espacio o se bloqueó el almacenamiento | Mantén abierta la pantalla y libera espacio fuera de la aplicación. Revisa los permisos del sitio. Usa **Guardar ticket** si aparece. | Desaparece el aviso de almacenamiento. Comprueba el ticket antes de entregar el producto. |
| Dos equipos vendieron las últimas existencias | Guarda una copia de los pendientes. Revisa en el servidor el inventario y los folios ya aplicados. Corrige la causa con el encargado y sincroniza otra vez. | La operación pendiente queda aceptada una vez. Si persiste el conflicto, pide ayuda antes de descartar datos. |
| La computadora de Caja local no confirmó el efectivo | Recupera el mismo turno en la computadora anfitriona. Comprueba los tickets recientes y usa el reintento de la venta original. | Hay un comprobante en el turno, con el mismo importe y efectivo recibido. Sincroniza el turno antes de cerrarlo. |

**No borres datos del sitio, no desinstales la aplicación y no cambies de portal mientras haya operaciones pendientes.** En web y escritorio puedes guardar una copia desde Sincronización. Es un archivo de diagnóstico que puede contener datos del negocio. Guárdalo en un lugar privado. No sustituye la copia de Caja ni se importa automáticamente.

Para pedir ayuda usa **F1 → Ayuda y soporte**. Indica sucursal, caja, hora aproximada, importe, referencia y el mensaje de pantalla. Omite contraseñas, códigos de acceso, datos de tarjeta y datos del comprador.

## Operaciones en revisión

- **Turno anterior.** Guarda la copia de pendientes y compara el ticket, la hora, el turno y el efectivo con el propietario. Una reapertura con el mismo nombre tiene otro identificador. En una venta independiente en efectivo o un último corte, usa **Revisar movimiento de otro turno** si está disponible. La aplicación comprobará la apertura actual y, para una venta, buscará el folio antes de descargar la copia y retirar solo esa operación. Conserva el archivo para el cotejo. Evita introducir el cobro de nuevo o descartar la cola completa.
- **Permiso retirado en móvil.** Revisa los movimientos pendientes desde la barra de sincronización. El propietario puede restablecer el permiso si corresponde. Vuelve a entrar con la cuenta y sucursal originales y verifica que solo aparezca un ticket con esa referencia.
- **Ticket rechazado por tamaño.** En web o escritorio, verifica primero el historial y el dinero recibido. Si aparece **Conciliar solo el ticket rechazado**, revisa el aviso y conserva el respaldo. Las ventas nuevas admiten hasta 500 líneas y 256 KiB por solicitud. Divide la compra antes de cobrar si rebasa el límite.
- **Cambio de importes durante el conteo.** Verifica la fecha y la caja, y vuelve a contar los medios afectados. En web o escritorio, si el servidor rechazó la comparación, abre **Sincronización → Retirar solo la conciliación rechazada**. Conserva la copia descargada. Vuelve a consultar los totales actualizados antes de confirmar.
- **Cambio de regalo.** Revisa producto, puntos y saldo con el cliente. Si perdiste la respuesta, consulta el intento original antes de entregar el producto.

## Otros portales

- En la tienda elegimos conservar cada carrito sin enviar hasta 24 horas. Al volver se revisan precios y existencias. Un pedido enviado conserva el folio pendiente sin ese límite. **Comprobar estado** lo consulta. El reenvío requiere una acción explícita y conserva ese folio. Dejar de seguir un pedido no lo cancela.
- Wallet y Admin vuelven a comprobar la sesión al recuperar la red. Una sesión vencida requiere volver a entrar. Antes de repetir un cambio administrativo, revisa el estado actual en el servidor.
- En una activación de prueba interrumpida, **Consultar plan vigente** solo lee el plan. Para repetir la solicitud en web, usa el mismo cupón si lo había. La activación conserva el identificador y los términos originales.
- Las actualizaciones web de Caja y Wallet esperan a que se cierren las pestañas de la versión anterior. Hazlo después de revisar los pendientes y con conexión disponible.

## Preparación del establecimiento

Antes de abrir, inicia sesión con internet en cada equipo y comprueba que la caja, los precios y el inventario correspondan a la sucursal. Revisa la apertura sin red en **Sincronización**. Una pestaña abierta puede funcionar cuando un arranque desde cero requiere internet. El escritorio y Flutter pueden necesitar autenticación en línea tras un reinicio. Consulta los [límites de Flutter](mobile/README.md).

El respaldo de carritos guarda productos y cantidades en el dispositivo. No conserva lo escrito en todos los formularios, el efectivo aún sin confirmar ni los datos de contacto de Wallet. El navegador o el sistema pueden perder la última escritura durante un apagón, borrar datos por falta de espacio o eliminar un perfil temporal. Para la computadora y el equipo de red conviene contar con respaldo eléctrico y una conexión alternativa. Antes de operar con pagos reales queda pendiente probar la terminal física, cortes de energía controlados y recuperación en los dispositivos que usará el negocio.

## Pruebas locales

Las pruebas de interrupción en navegador usan Chrome con un perfil temporal y respuestas simuladas. La prueba de caché sirve archivos locales por loopback. Los comandos de compilación generan archivos locales.

```sh
bun test tests
bun run build:point
node tests/register-resilience.cjs
node tests/lan-resilience.cjs
node tests/portal-resilience-sw.cjs
bun scripts/release.ts
node tests/portal-resilience.cjs
node tests/subscription-resilience.cjs
(cd mobile && flutter test --no-pub)
```

Las pruebas de integración con Rust usan una base de desarrollo desechable. Con la caja y el puente locales iniciados según la guía del proyecto, `node tests/rust-register.cjs` comprueba la recarga sin red, la pérdida de respuesta después de guardar y la recuperación de un conflicto de stock.

Sobre esa misma instalación local desechable, `bun run test:reports` genera 503 ventas y 101 gastos de prueba. Comprueba el resumen, la reposición, el CSV completo, la pérdida de conexión y una venta de otra caja durante el conteo. Con la caja en el puerto 4200, `node tests/keyboard-register.cjs` comprueba navegación, foco y atajos entre 320 y 1280 píxeles de ancho.

### Ensayo de efectivo, garantías y membresías

Ejecuta desde la raíz con Chrome disponible. Las pruebas crean sus propias bases y servicios temporales. La de garantías necesita Wallet local y la de membresías usa el paquete de Admin de lanzamiento. Estos comandos no publican los paquetes.

```sh
cargo build --manifest-path backend/Cargo.toml --locked --release
bun --no-env-file tests/pos-integrity-e2e.ts
bun --no-env-file tests/pilot-cash-live.ts --release
bun --no-env-file tests/pilot-cash-live.ts --release --wss
POINT_BINARY=backend/target/release/point-api bun --no-env-file backend/verify-memberships.ts
bun run build:wallet
bun --no-env-file tests/warranty-e2e.ts
bun --no-env-file scripts/release.ts
bun --no-env-file tests/settlement-e2e.ts
```

El ensayo de efectivo comprueba reenvíos, reconexiones, cortes y existencias de cuatro cajas. Mide una ráfaga local con clientes simulados. La variante `--wss` requiere OpenSSL, usa certificados temporales y mantiene doce conexiones sin actividad de venta durante 125 segundos antes de continuar. Para el piloto, repite la comprobación de saldo en los equipos físicos tras interrumpir y recuperar la red. La [conciliación de membresías](backend/MEMBERSHIPS.md) usa referencias ficticias en los ensayos.


## Incidentes del servidor

Si todas las cajas pierden acceso, conserva los pendientes de cada equipo. Soporte debe revisar primero la [salud del servicio y el volumen de datos](backend/README.md#arranque-protegido). Un proceso en ejecución puede haber perdido acceso al disco. Evita crear otra base para salir del paso.

Si hay que restaurar una copia, mantén las cajas sin sincronizar hasta comparar los tickets y movimientos posteriores al respaldo con los registros disponibles. Una operación que falta en una copia antigua puede haberse cobrado. Consulta la [guía de recuperación](backend/README.md#copia-y-recuperación) y el [procedimiento de terminal](backend/SALES.md#recuperar-un-pago-en-la-terminal-de-prueba).
