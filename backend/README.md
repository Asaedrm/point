# Point API

Consulta el [plan de producción](../PRODUCCION.md) para el alta privada, la configuración cerrada y la prueba virtual de Mercado Pago. El puente usa `/api/pos/live` para avisar a caja, Admin, Wallet y tienda después de las escrituras confirmadas. El servidor comprueba la sesión y el ámbito antes de avisar.

Un binario de Rust con Axum, Tokio y SQLite gestiona las operaciones de un negocio con varias sucursales. Elegimos Axum por su integración con Tower, las rutas tipadas y las pruebas HTTP en memoria. La base está integrada en el proceso para evitar un servidor adicional en una instalación pequeña. No se realizó una comparativa con Salvo.

- [Plan, cobertura y trabajo pendiente](PLAN.md)
- [Caja, permisos de operación, inventario y primera venta](SALES.md)
- [Proveedores, apartados, garantías, finanzas, reportes y asistente](OPERATIONS.md)
- [Estado por sucursal, sincronización y límites de historial](SNAPSHOT.md)
- [Wallet, sesiones de comprador, canjes y sincronización](WALLET.md)

## Identidad de usuarios

El puente expone `/api/pos/identity` y `/mock/identity` y conserva las credenciales de proveedores en el servidor. Rust registra los contactos verificados y las claves públicas en SQLite y revoca sesiones en la misma transacción que el cambio de contraseña o PIN. Las rutas internas `/v1/identity/*` están reservadas al proceso de confianza. Consulta [Acceso y registro](../ACCESO.md).

## Probar Point en local

Usa Rust estable con Cargo, un compilador de C para SQLite y las [dependencias de Point](../README.md#arranque). Ejecuta los comandos desde la raíz del repositorio. Usa datos ficticios.

**Para probar la API de caja completa**, ejecuta `bun run test:backend`. Con una base temporal, crea un propietario, registra un producto, abre caja y cobra una venta vinculada a Wallet. Comprueba el ticket y los puntos, interrumpe el proceso, vuelve a enviar el mismo cobro y comprueba que existe una sola venta. [El cliente de prueba](verify.ts) muestra las llamadas HTTP.

**Para usar la caja conectada**, ejecuta `bun run start:rust`. En [Point](http://localhost:4301) crea un negocio, una primera sucursal y el propietario. El identificador de negocio y el de usuario tienen de 3 a 64 caracteres y la contraseña requiere al menos 15. Abre **Caja 01** en **Cajas** y registra artículos en **Inventario**. Usa **Equipo** para crear otras cuentas y **Sucursales** para agregar ubicaciones. Las cuentas y sucursales se administran en línea.

| Cliente | Acceso y almacenamiento |
| --- | --- |
| Web | [Caja](http://localhost:4301). El navegador instala los recursos de la aplicación para recargar sin red. La sesión usa una cookie HttpOnly con SameSite estricto y un identificador de pestaña. Solo una pestaña edita la misma cuenta en navegadores con Web Locks |
| Tauri | `bun run desktop:rust` inicia la aplicación y los dos servidores locales. La aplicación empaquetada usa el puente en el puerto 4303 y requiere iniciarlo por separado con `bun run start:rust`. Los recursos de la interfaz empaquetada viajan con la aplicación |
| Flutter | Con el servidor activo, ejecuta `bun run mobile:rust`. Consulta la [guía de conexión móvil](../mobile/README.md#caja-e-inventario-con-rust) para Android por USB, iOS y las pruebas |
| Wallet | [Registro del comprador](http://localhost:4303/#registro). El servidor vincula las ventas y las devoluciones confirmadas. Para publicar desde la caja, activa la tienda y elige **Compartir tienda** |
| Demostración | [Demo separada](http://localhost:4301/?demo=1#inicio) usa caja local con Wallet y pedidos en Rust. El arranque anterior `bun run start` y el despliegue existente conservan el simulador de Bun. No se importan sus datos |

El arranque integrado asigna un puerto y una credencial de servicio efímeros. El puente de Bun comprueba el origen y añade la credencial. Las pantallas usan `/api/pos/` en el puerto 4303 y las rutas de personal requieren sesión. El modo integrado habilita `POINT_WALLET_DEMO=1` para compatibilidad y queda limitado a pruebas locales. La caja autenticada obtiene la identidad de sucursal de la sesión. El visor por Wi-Fi queda fuera de este arranque.

## Operación sin conexión

1. **Antes de desconectar**, inicia sesión con red y espera la carga de la sucursal. Comprueba que indique **Al día**. La primera instalación de la web debe terminar de guardar sus recursos. Tauri conserva la sesión en memoria. Flutter permite protegerla también mediante biometría. Después de cerrar la aplicación vuelve a entrar en línea. En web se puede recargar la pestaña durante una sesión vigente.
2. **Durante el corte**, la caja trabaja con los precios, lotes y existencias de la última lectura. Al confirmar guarda el resultado local y las operaciones en orden, con identificadores para reintentos. Una venta tiene un folio local provisional. Conserva el QR, cuya referencia se mantiene al sincronizar. Pausa el carrito antes de cerrar la pantalla. El carrito en edición no equivale a una operación guardada.
3. **Al reconectar**, la web reintenta al volver la red, recuperar el foco y periódicamente. Flutter reintenta cada 30 segundos. También puedes pulsar **Actualizar**. Termina o pausa los carritos y cierra los formularios para que entren cambios de otras cajas. Rust valida de nuevo autorización, precios, estado de caja y existencias. Las operaciones siguientes usan los identificadores que asignó el servidor a las anteriores.
4. **Ante un conflicto**, la cola se detiene. Consulta los pendientes, revisa las operaciones y corrige la causa antes de reintentar. Si dos cajas vendieron la última unidad durante un corte, solo se confirma una hasta resolver la falta de stock. La web permite descargar una copia para revisión sin los tokens de Wallet. Descartar pendientes requiere confirmación y una nueva lectura correcta. Esto quita todo el trabajo local pendiente de esa cuenta y conserva las operaciones ya aceptadas en Rust.

Los permisos remotos se vuelven a verificar al reconectar. La sesión de personal dura hasta 12 horas. El inicio en frío, la vinculación de Wallet, el canje de regalos, la publicación y la consulta de pedidos nuevos requieren red. Los pagos electrónicos son registros de prueba. Las fechas contables y la vigencia de las promociones se validan en el servidor al procesar la operación.

La copia local incluye datos comerciales. Usa un perfil de dispositivo protegido. El almacenamiento del navegador y las preferencias privadas de Flutter carecen de cifrado adicional. Evita borrar los datos o cambiar de rol con operaciones pendientes. Un respaldo del servidor cubre solo lo ya confirmado. La cuota del dispositivo limita las operaciones locales. Los paneles locales y las exportaciones pueden cubrir solo el historial disponible. La web permite consultar ventas anteriores en línea. Los reportes del servidor consultan el período completo.

## API independiente

Para una base de prueba separada sin las rutas de caja de demostración, ejecuta lo siguiente.

```sh
export POINT_API_TOKEN="$(openssl rand -hex 32)"
export POINT_API_DB=privada.sqlite
bun run backend
```

El servicio escucha en `127.0.0.1:4300`. Configura otro puerto con `POINT_API_PORT`. El archivo predeterminado es `backend/point.sqlite`. Los comandos de Bun resuelven las rutas relativas de la base desde `backend/`. Al arrancar una base de la versión 1 se conservan sus catálogos y pedidos y se aplica la migración a la versión 2.

Comparte la variable secreta únicamente con el proceso de confianza que llama al servidor. Todas las solicitudes directas llevan `Authorization: Bearer <POINT_API_TOKEN>`. Se rechazan las que incluyen `Origin`. Usa JSON para los POST. Las rutas de `/v1/pos`, salvo registro, inicio de sesión y renovación mediante `/device-session`, requieren también `X-Point-Session`. Solo el propietario puede seleccionar otra sucursal del mismo negocio mediante `X-Point-Branch`.

### Personal y permisos

Para dar de alta un negocio, haz un POST a `/v1/pos/register` con `tenant`, `login`, `name`, `branchName` y una contraseña nueva en `password`. Usa identificadores de 3 a 64 caracteres ASCII con letras, dígitos, punto, guion, guion bajo o arroba. Se normalizan a minúsculas. La contraseña requiere al menos 15 caracteres sin contar espacios externos y hasta 256 bytes. Para volver a entrar usa `POST /v1/pos/login` con `tenant`, `login` y `password`.

Ambas operaciones devuelven `session`, `expires` en milisegundos Unix y `scope` con negocio, usuario, rol y sucursal. Una sesión de personal dura 12 horas y se conservan hasta ocho por cuenta. Usa la sesión para efectuar la [primera venta](SALES.md#primera-venta). Las rutas de la tabla están bajo `/v1/pos`.

En el inicio con contraseña, el puente móvil puede enviar `X-Point-Client: flutter` y `X-Point-Remember: 1`. En ese caso la respuesta añade `deviceToken` y `deviceExpires`. El cliente protege el secreto en la bóveda biométrica. Tras una nueva verificación, `POST /v1/pos/device-session` recibe `{"deviceToken":"…"}` y devuelve una sesión de 12 horas que sustituye a la anterior de ese dispositivo. El secreto no funciona como sesión de caja. Dura 30 días desde el alta, sin prórroga y con un máximo de ocho dispositivos por cuenta. La base guarda únicamente los resúmenes de los secretos y la copia de seguridad elimina las vinculaciones. El cierre revoca el acceso de ese dispositivo. Cambiar la contraseña o los permisos revoca todos los dispositivos de la cuenta.

| Ruta | Contrato |
| --- | --- |
| `GET /me`, `GET /branches` | Identidad, rol, sucursal seleccionada y lista de sucursales visibles con sus versiones |
| `POST /branches` | Propietario. Envía `name` para crear. Incluye `id` y `version` para renombrar |
| `GET /staff`, `POST /staff` | Propietario. Para crear envía `login, name, branch, active, role, password`. El rol es `cashier`, `manager` u `owner`. Para editar a otra persona incluye `id, version`. La contraseña es opcional al editar. Se revocan sesiones y autorizaciones pendientes |
| `POST /logout`, `POST /password` | Cierra la sesión actual o cambia la contraseña con `oldPassword, password` y cierra todas las sesiones de la cuenta |
| `GET /settings`, `POST /settings` | Para guardar se requiere encargado o propietario. Ejemplo inicial `{"version":0,"open":true,"pickup":"Mostrador","hidden":[],"receiptNote":""}`. Una versión obsoleta devuelve 409 |
| `GET /changes?after=0` | Hasta 100 eventos de la sucursal. Conserva `cursor` como próximo `after`, continúa mientras `more` sea verdadero y recarga los datos afectados. El cursor permite detectar cambios y no resuelve conflictos sin conexión |
| `GET /audit?after=0` | Solo propietario. Bitácora del negocio con actor, rol, sucursal, acción, fecha y referencia |

### Tienda y pedidos

1. El encargado o propietario configura `open`, el lugar de recogida y los IDs de productos ocultos en `/settings`. Después hace `POST /v1/pos/publish` con `{}`. El código de tienda es estable. El catálogo admite hasta 500 productos visibles disponibles. Se excluyen los archivados y las unidades vencidas.
2. El comprador usa `POST /v1/store` con `code` y `POST /v1/place` con `code, id, channel, lines`. Genera un `id` aleatorio de 32 dígitos hexadecimales en minúsculas. Cada línea lleva `id, qty, price` en centavos. El canal es `Tienda en línea` o `WhatsApp`. Si se recibe `{"changed":true}`, revisa el carrito. Un pedido no reserva inventario. Para el seguimiento usa `POST /v1/track` con `code, id`.
3. El personal consulta `GET /v1/pos/orders`. Puede capturar un pedido manual de WhatsApp por POST a esa ruta con `id, lines` aunque la tienda esté pausada. Para revisar un precio usa `POST /v1/pos/orders/reprice` con el mismo identificador, productos y cantidades en el orden original y los precios actualizados.
4. Envía `id, status` a `POST /v1/pos/order-status`. El paso de Nuevo a En preparación y luego a Listo vuelve a verificar precio y disponibilidad. Se puede cancelar mientras esté abierto. Para entregar, envía `orderId` con la venta a `/v1/pos/sales`. Solo el cobro confirmado cambia el pedido a Entregado. Entregado y Cancelado son definitivos.

La bandeja de cada tienda admite hasta 500 pedidos activos y 4 MiB de documentos. La caja de demostración usa las rutas de compatibilidad `/v1/publish`, `/v1/orders` y `/v1/order-status` con su propia clave de instalación y sucursal. En ese modo el catálogo procede de una copia publicada por el dispositivo.

## Fiabilidad y seguridad

- Los cambios de caja y gestión usan `requestId`. Guárdalo antes de enviar la operación. Ante un corte o un 503, reintenta con la misma clave, usuario, rol, sucursal y cuerpo. Para un pedido usa el mismo `id`. Reutilizar una clave con datos distintos produce 409. Al recibir 409 por versión o precio, recarga y revisa los datos. Un 429 indica límite de intentos o bandeja llena.
- Las contraseñas y los PIN se procesan con Argon2id y sal individual. Se ejecutan hasta dos cálculos simultáneos. Consulta la [guía de almacenamiento de contraseñas de OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html). La base conserva resúmenes de los tokens de sesión. El personal dispone de seis intentos fallidos por cuenta y minuto. Al ejecutar una operación en cola se vuelven a comprobar los permisos.
- El proceso admite cuerpos de 256 KiB, hasta 32 solicitudes en curso y cuatro segundos de espera por operación. El puente local permite en total por minuto 3.600 solicitudes, 30 intentos de acceso o registro y 180 cambios de demostración. El origen web y la cabecera de Flutter identifican clientes de prueba. Cualquier proceso local puede imitarlos.
- SQLite usa WAL, `synchronous=FULL` y `fullfsync=ON`. Hay una conexión de lectura y un escritor con colas limitadas. El escritor agrupa hasta 16 operaciones disponibles, cada una con su propio punto de restauración. Solo responde con éxito tras confirmar la transacción. Una respuesta perdida puede corresponder a una operación confirmada.
- `GET /health` devuelve 204 si la lectura funciona y el escritor tiene capacidad. `GET /metrics` ofrece contadores acumulados de respuestas y tiempo total en formato Prometheus. Ambas rutas requieren la credencial de servicio.

**Límite operativo.** La instalación local sigue dependiendo de un solo equipo y el archivo carece de cifrado propio. Los archivos nuevos se crean con permisos 0600 en Unix. Antes de procesar datos reales se requieren cuentas verificadas, recuperación de acceso, un punto de entrada con TLS, gestión de secretos, monitoreo, política de retención y copias externas cifradas. El registro de medios de pago, la factura interna y la entrada manual de WhatsApp no ejecutan operaciones con proveedores.

## Copia y recuperación

Ejecuta la copia con el mismo `POINT_API_DB` del servidor, incluso si está en uso. Elige un destino nuevo.

```sh
(cd backend && cargo run --release --locked -- backup respaldo.sqlite)
```

El comando crea una instantánea con `VACUUM INTO`, elimina de la copia las sesiones de personal y Wallet, comprueba integridad y claves externas y publica el archivo sin sobrescribir otro. Trata el respaldo como información sensible. Incluye teléfonos, resúmenes de contraseñas, movimientos y comprobantes. Evita copiar la base activa por separado del [WAL de SQLite](https://www.sqlite.org/wal.html#the_wal_file).

Para ensayar la restauración, detén el servidor y usa una ruta nueva sin archivos SQLite anteriores. Deja intactos el respaldo y la base de origen.

```sh
cp -n backend/respaldo.sqlite backend/recuperada.sqlite
POINT_API_DB=recuperada.sqlite POINT_API_TOKEN="$(openssl rand -hex 32)" bun run backend
```

Inicia una nueva sesión y comprueba folios, existencias y saldos. La instantánea solo incluye datos ya guardados en Rust. Los pendientes del dispositivo y el simulador de Bun se respaldan por separado.

## Verificación y rendimiento

`bun run test:backend` incluye las pruebas de contratos, concurrencia, permisos, migración, respaldo y recuperación tras SIGKILL. Para las pruebas de navegador inicia `POINT_API_DB=prueba-navegador.sqlite bun run start:rust` con una base desechable y ejecuta `bun run test:backend:browser` en otra terminal con Chrome instalado. El navegador crea cuentas y pedidos de prueba.

`bun run bench:backend` ejecuta el binario optimizado en un puerto temporal. Mide HTTP directo con credencial de servicio. Usa 20 productos, 100 lecturas de calentamiento por catálogo y operaciones de una línea. Comprueba las respuestas, el importe agregado de las ventas y la desaparición del producto agotado. Cada cifra es la mediana de tres ejecuciones cortas en macOS ARM64 con Rust 1.93 y Bun 1.4.3.

| Operación | Solicitudes | Concurrencia | Solicitudes/s | p50 | p95 | p99 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Leer catálogo de la demo | 20.000 | 16 | 65.999 | 0,23 ms | 0,38 ms | 0,67 ms |
| Leer catálogo generado desde inventario | 20.000 | 16 | 24.956 | 0,63 ms | 0,77 ms | 1,20 ms |
| Crear pedido sobre catálogo de la demo | 400 | 8 | 1.123 | 6,15 ms | 11,35 ms | 16,75 ms |
| Registrar venta en efectivo con sesión de personal | 1.000 | 8 | 675 | 11,23 ms | 18,54 ms | 24,84 ms |

La mediana de memoria residente del proceso Rust al final fue 30,5 MiB. La prueba excluye la interfaz, el puente de Bun, TLS, red externa y proveedores de pago. El inicio de sesión queda fuera del tiempo de venta. Para estimar capacidad y costos se necesitan pruebas sostenidas con el disco, los datos y el tráfico del entorno de destino.


La prueba de sincronización mide además el tiempo de lectura de una sucursal después de 1.000 ventas. En una ejecución local, el p95 fue 0,37 ms para 10.000 consultas sin cambios con 16 solicitudes concurrentes y 6,29 ms para 50 cargas completas con dos solicitudes concurrentes. La respuesta completa incluyó las 500 ventas recientes y el indicador de historial parcial. Estas cifras miden la API y excluyen el renderizado y la escritura local del cliente.
