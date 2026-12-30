# Point API

Consulta el [plan de producción](../PRODUCCION.md) para el alta privada, la configuración cerrada y la prueba virtual de Mercado Pago. El puente usa `/api/pos/live` para avisar a caja, Admin, Wallet y tienda después de las escrituras confirmadas. El servidor comprueba la sesión y el ámbito antes de avisar.

Un binario de Rust con Axum, Tokio y SQLite gestiona las operaciones de un negocio con varias sucursales. Elegimos Axum por su integración con Tower, las rutas tipadas y las pruebas HTTP en memoria. La base está integrada en el proceso para evitar un servidor adicional en una instalación pequeña. No se realizó una comparativa con Salvo.

- [Plan, cobertura y trabajo pendiente](PLAN.md)
- [Caja, permisos de operación, inventario y primera venta](SALES.md)
- [Proveedores, apartados, garantías, finanzas, reportes y asistente](OPERATIONS.md)
- [Estado por sucursal, sincronización y límites de historial](SNAPSHOT.md)
- [Wallet, sesiones de comprador, canjes y sincronización](WALLET.md)
- [Membresías, conciliación manual y reembolsos](MEMBERSHIPS.md)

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
2. **Durante el corte**, la caja trabaja con los precios, lotes y existencias de la última lectura. Al confirmar guarda el resultado local y las operaciones en orden, con identificadores para reintentos. Una venta tiene un folio local provisional. Conserva el QR, cuya referencia se mantiene al sincronizar. La caja intenta recuperar los productos del carrito después de un cierre. Revisa cantidades y precios antes de continuar. El borrador nunca confirma el cobro. Consulta la [guía de continuidad](../CONTINUIDAD.md).
3. **Al reconectar**, la web reintenta al volver la red, recuperar el foco y periódicamente. Flutter reintenta cada 30 segundos. También puedes pulsar **Actualizar**. Termina o pausa los carritos y cierra los formularios para que entren cambios de otras cajas. Rust valida de nuevo autorización, precios, estado de caja y existencias. Las operaciones siguientes usan los identificadores que asignó el servidor a las anteriores.
4. **Ante un conflicto**, la cola se detiene. Consulta los pendientes, revisa las operaciones y corrige la causa antes de reintentar. Si dos cajas vendieron la última unidad durante un corte, solo se confirma una hasta resolver la falta de stock. La web permite descargar una copia para revisión sin los tokens de Wallet. Descartar pendientes requiere confirmación y una nueva lectura correcta. Esto quita todo el trabajo local pendiente de esa cuenta y conserva las operaciones ya aceptadas en Rust.

Los permisos remotos se vuelven a verificar al reconectar. La sesión de personal dura hasta 12 horas. El inicio en frío, la vinculación de Wallet, el canje de regalos, la publicación y la consulta de pedidos nuevos requieren red. Para fiar sin red prepara y guarda un [cupo reservado](../COBRO.md) antes del corte de internet. Sincroniza y libera las reservas al reconectar. El registro de transferencias y terminales externas requiere conexión y verificación manual. Las fechas contables y la vigencia de las promociones se validan en el servidor al procesar la operación.

La copia local incluye datos comerciales. Usa un perfil de dispositivo protegido. El almacenamiento del navegador y las preferencias privadas de Flutter carecen de cifrado adicional. Evita borrar los datos o cambiar de rol con operaciones pendientes. Un respaldo del servidor cubre solo lo ya confirmado. La cuota del dispositivo limita las operaciones locales. Los paneles locales y las exportaciones pueden cubrir solo el historial disponible. La web permite consultar ventas anteriores en línea. Los reportes del servidor consultan el período completo.

## API independiente

Para una base de prueba separada sin las rutas de caja de demostración, ejecuta lo siguiente.

```sh
export POINT_API_TOKEN="$(openssl rand -hex 32)"
export POINT_API_DB=privada.sqlite
bun run backend
```

El servicio escucha en `127.0.0.1:4300`. Configura otro puerto con `POINT_API_PORT`. El archivo predeterminado es `backend/point.sqlite`. Los comandos de Bun resuelven las rutas relativas de la base desde `backend/`. Al abrir una base de las versiones 1 a 10, la API migra su esquema a la versión 11. El [procedimiento de actualización](../deploy/ci/README.md#actualizar-a-sqlite-v11) incluye [integraciones y recompra](../INTEGRACIONES.md), [inventario y compras](../INVENTARIO.md), [cobros y continuidad](../COBRO.md) y tarifas versionadas. Se mantienen los registros de [mostrador y cierre](../MOSTRADOR.md). Se preservan las cuentas de [fiado](../FIADO.md) de la versión 7. Las conciliaciones de membresías existentes se conservan. Antes de actualizar, sincroniza los dispositivos, concilia las colas, cierra los turnos ordinarios y LAN y verifica un respaldo. Actualiza los clientes al contrato de [turnos identificados](SALES.md#primera-venta). Las operaciones pendientes sin turno que aún no se hayan registrado requieren revisión. La versión anterior del servidor rechaza el esquema 11. Para revertir, usa una copia previa aislada y concilia primero las ventas posteriores o emplea un servidor compatible con la versión 11. Se conservan los catálogos y pedidos. Las cantidades de productos anteriores continúan en piezas.

Comparte la variable secreta únicamente con el proceso de confianza que llama al servidor. Todas las solicitudes directas llevan `Authorization: Bearer <POINT_API_TOKEN>`. Se rechazan las que incluyen `Origin`. Usa JSON para los POST. Las rutas de `/v1/pos`, salvo registro, inicio de sesión y renovación mediante `/device-session`, requieren también `X-Point-Session`. Solo el propietario puede seleccionar otra sucursal del mismo negocio mediante `X-Point-Branch`.

### Personal y permisos

Para dar de alta un negocio, haz un POST a `/v1/pos/register` con `tenant`, `login`, `name`, `branchName` y una contraseña nueva en `password`. Usa identificadores de 3 a 64 caracteres ASCII con letras, dígitos, punto, guion, guion bajo o arroba. Se normalizan a minúsculas. La contraseña requiere al menos 15 caracteres sin contar espacios externos y hasta 256 bytes. Para volver a entrar usa `POST /v1/pos/login` con `tenant`, `login` y `password`.

Ambas operaciones devuelven `session`, `expires` en milisegundos Unix y `scope` con negocio, usuario, rol, sucursal y `permissions`. Una sesión de personal dura 12 horas y se conservan hasta ocho por cuenta. Usa la sesión para efectuar la [primera venta](SALES.md#primera-venta). Las rutas de la tabla están bajo `/v1/pos`.

En el inicio con contraseña, el puente móvil puede enviar `X-Point-Client: flutter` y `X-Point-Remember: 1`. En ese caso la respuesta añade `deviceToken` y `deviceExpires`. El cliente protege el secreto en la bóveda biométrica. Tras una nueva verificación, `POST /v1/pos/device-session` recibe `{"deviceToken":"…"}` y devuelve una sesión de 12 horas que sustituye a la anterior de ese dispositivo. El secreto no funciona como sesión de caja. Dura 30 días desde el alta, sin prórroga y con un máximo de ocho dispositivos por cuenta. La base guarda únicamente los resúmenes de los secretos y la copia de seguridad elimina las vinculaciones. El cierre revoca el acceso de ese dispositivo. Cambiar la contraseña o los permisos revoca todos los dispositivos de la cuenta.

| Ruta | Contrato |
| --- | --- |
| `GET /me`, `GET /branches` | Identidad, rol, sucursal seleccionada y lista de sucursales visibles con sus versiones |
| `POST /branches` | Propietario. Envía `name` para crear. Incluye `id` y `version` para renombrar |
| `GET /staff`, `POST /staff` | Propietario. Para crear envía `login, name, branch, active, role, password`. El rol es `cashier`, `manager` u `owner`. Para editar a otra persona incluye `id, version`. La contraseña es opcional al editar. Se revocan sesiones y autorizaciones pendientes |
| `POST /logout`, `POST /password` | Cierra la sesión actual o cambia la contraseña con `oldPassword, password` y cierra todas las sesiones de la cuenta |
| `POST /recovery-key` | Personal del negocio con sesión. Envía `action` igual a `generate` o `revoke`, `password` y, si usa autenticador, un `otp` nuevo. La respuesta de generación muestra `recoveryKey` una sola vez. En `GET /me` el campo solo indica si hay una clave activa. El canje pasa por el puente de identidad con `action: "reset-key"`, `tenant`, `login`, `recoveryKey` y `password`. |
| `GET /settings`, `POST /settings` | Para consultar y guardar se requiere `store`. Ejemplo inicial `{"version":0,"open":true,"pickup":"Mostrador","hidden":[],"receiptNote":""}`. Una versión obsoleta devuelve 409 |
| `GET /changes?after=0` | Hasta 100 eventos de la sucursal. Sin `branchSales`, los cambios de otras personas se indican como `branch.changed`. Conserva `cursor` como próximo `after`, continúa mientras `more` sea verdadero y recarga los datos afectados |
| `GET /audit?after=0` | Solo propietario. Bitácora del negocio con actor, rol, sucursal, acción, fecha y referencia |

### Permisos individuales

El propietario envía en `POST /staff` una lista completa `permissions`. Tanto `GET /staff` como `scope.permissions` devuelven los permisos efectivos. Una lista vacía quita todos los permisos opcionales. Omitirla al crear o cambiar de rol usa sus valores predeterminados. Al editar el mismo rol sin incluirla, se conserva la personalización. Las claves desconocidas o repetidas se rechazan.

| Permiso | Alcance |
| --- | --- |
| `sell` | Cobrar, pausar, abrir apartados, cotizar, canjear y solicitar devoluciones |
| `orders` | Atender pedidos. El cobro también requiere `sell` |
| `branchSales` | Incluir ventas de otros empleados. El cajero nunca puede obtener este permiso |
| `discounts` | Descuento manual por línea en venta directa |
| `refunds` | Con `sell`, devolver sin autorización o cancelar un apartado |
| `prices` | Crear productos y editar precios. Cambiar costo requiere `finance` y asignar stock requiere `inventory` |
| `inventory` | Ajustar existencias, lotes y conteos |
| `finance` | Costos, proveedores, compras y gastos. Los reportes de sucursal también exigen `branchSales` |
| `tills` | Administrar cajas, contar por denominación y consultar movimientos y cortes propios. El propietario consulta todas las cajas y sus saldos. |
| `export` | Exportar datos dentro de los límites de visibilidad |
| `store` | Guardar el catálogo, ajustar la recogida y publicar la tienda si el plan lo permite |
| `promotions` | Configurar promociones, recompensas y garantías |
| `favorites` | Cambiar los favoritos compartidos de la sucursal |
| `credit` | Consultar la libreta de la sucursal. Con `sell` permite fiar y abonar. Las excepciones y la vinculación con Wallet corresponden al propietario |

Un cajero empieza con `sell` y `orders`. Un encargado empieza con todos los permisos salvo `discounts` y `credit`. El propietario tiene acceso completo y conserva la administración de cuentas, sucursales, perfil privado, suscripción, auditoría, traspasos y autorizaciones.

El servidor toma el vendedor de la sesión. La migración atribuye los tickets antiguos solo si coinciden los registros de auditoría y operaciones disponibles. Ante evidencia contradictoria o ausente, quedan visibles únicamente con `branchSales`. Se conservan los importes, saldos y folios. Los clientes deben renovar la copia local al cambiar permisos sin perder las claves de las operaciones pendientes.

Para probar con dos usuarios y una caja compartida, compila la API de distribución y la app web, y ejecuta `bun run test:permissions:connected`. La prueba usa una base temporal.

### Tienda y pedidos

1. Una cuenta con `store` configura `open`, el lugar de recogida y los IDs de productos ocultos en `/settings`. Después hace `POST /v1/pos/publish` con `{}`. El código de tienda es estable. El catálogo admite hasta 500 productos visibles disponibles. Se excluyen los archivados y las unidades vencidas.
2. El comprador usa `POST /v1/store` con `code` y `POST /v1/place` con `code, id, channel, lines`. Genera un `id` aleatorio de 32 dígitos hexadecimales en minúsculas. Cada línea lleva `id, qty, price` en centavos. El canal es `Tienda en línea` o `WhatsApp`. Si se recibe `{"changed":true}`, revisa el carrito. En una tienda publicada desde el POS, cada pedido de Tienda en línea reserva disponibilidad web durante 15 minutos, incluso si se capturó desde la caja. Una vez confirmado protege también la venta física. WhatsApp queda fuera de esa reserva. Para el seguimiento usa `POST /v1/track` con `code, id`.
3. El personal con `orders` consulta `GET /v1/pos/orders`. Puede capturar un pedido manual de WhatsApp por POST a esa ruta con `id, lines` aunque la tienda esté pausada. Para revisar un precio usa `POST /v1/pos/orders/reprice` con el mismo identificador, productos y cantidades en el orden original y los precios actualizados.
4. Envía `id, status` a `POST /v1/pos/order-status`. El paso de Nuevo a En preparación y luego a Listo vuelve a verificar precio y disponibilidad. Se puede cancelar mientras esté abierto. Para entregar, envía `orderId` con la venta a `/v1/pos/sales`. Solo el cobro confirmado cambia el pedido a Entregado. Entregado y Cancelado son definitivos.

La bandeja de cada tienda admite hasta 500 pedidos activos y 4 MiB de documentos. La caja de demostración usa las rutas de compatibilidad `/v1/publish`, `/v1/orders` y `/v1/order-status` con su propia clave de instalación y sucursal. En ese modo el catálogo procede de una copia publicada por el dispositivo.

## Fiabilidad y seguridad

- Los cambios de caja y gestión usan `requestId`. Guárdalo antes de enviar la operación. Ante un corte o un 503, reintenta con la misma clave, usuario, rol, sucursal y cuerpo. Para un pedido usa el mismo `id`. Reutilizar una clave con datos distintos produce 409. Al recibir 409 por versión o precio, recarga y revisa los datos. Un 429 indica límite de intentos o bandeja llena.
- Las contraseñas y los PIN se procesan con Argon2id y sal individual. Se ejecutan hasta dos cálculos simultáneos. Consulta la [guía de almacenamiento de contraseñas de OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html). La base conserva resúmenes de los tokens de sesión. El personal dispone de seis intentos fallidos por cuenta y minuto. Al ejecutar una operación en cola se vuelven a comprobar los permisos.
- El proceso admite cuerpos de 256 KiB, hasta 32 solicitudes en curso y cuatro segundos de espera por operación. El puente local permite en total por minuto 3.600 solicitudes, 30 intentos de acceso o registro y 180 cambios de demostración. El origen web y la cabecera de Flutter identifican clientes de prueba. Cualquier proceso local puede imitarlos.
- SQLite usa WAL, `synchronous=FULL` y `fullfsync=ON`. Caja y tienda tienen lectores separados y comparten un escritor con colas limitadas. El escritor agrupa hasta 16 operaciones disponibles, cada una con su propio punto de restauración. Solo responde con éxito tras confirmar la transacción. Una respuesta perdida puede corresponder a una operación confirmada.
- Una operación que falla dentro del trabajador revierte sus cambios. Un fallo de confirmación de SQLite descarta todas las respuestas del grupo. El cliente debe guardar el cuerpo original hasta recibir y validar el comprobante. Las respuestas 503 de la API privada incluyen `Retry-After`. Reintenta solo lecturas o escrituras con su clave original.
- `GET /health` espera a ambos lectores y la confirmación del escritor hasta 1,5 segundos. Actualiza una fila técnica como máximo cada 10 segundos sin avisar a los clientes. El resultado es 204 o 503. La pasarela publica `/readyz` con 200 o 503 y agrupa comprobaciones simultáneas.
- `GET /metrics` incluye contadores HTTP y `point_db_errors_total` con motivos `queue`, `panic`, `batch` y `detached`. Un aumento de los tres últimos requiere revisar la base, el montaje y los registros. Un aumento sostenido de `queue` indica saturación o un trabajador detenido. Las métricas son privadas y vuelven a cero al reiniciar.
- Ante un apagado programado, la pasarela cierra las conexiones en tiempo real y espera hasta cinco segundos a las solicitudes en curso antes de señalizar a Rust. La pérdida del proceso padre también cierra la API privada. Conserva las claves de las solicitudes interrumpidas.
- Actualiza juntos el servidor Rust y la pasarela de Bun. En el [piloto de terminal](SALES.md#recuperar-un-pago-en-la-terminal-de-prueba) intercambian la hora de consulta y el folio antes de validar una aprobación.

**Límite operativo.** La instalación local sigue dependiendo de un solo equipo y el archivo carece de cifrado propio. Los archivos nuevos se crean con permisos 0600 en Unix. Antes de procesar datos reales se requieren cuentas verificadas, recuperación de acceso, un punto de entrada con TLS, gestión de secretos, monitoreo, política de retención y copias externas cifradas. El registro de medios de pago, la factura interna y la entrada manual de WhatsApp no ejecutan operaciones con proveedores.

## Arranque protegido

Los servidores de producción, staging y candidato local exigen una base existente, privada y con esquema compatible. Si falta el volumen o se ha truncado el archivo, el proceso se detiene. En Unix, una sustitución del archivo abierto también impide que el trabajador siga confirmando operaciones sobre el archivo anterior. No reemplaces la base con el servicio en ejecución.

Para un **entorno independiente nuevo**, utiliza una ruta privada, absoluta y sin archivos auxiliares. El aprovisionamiento automatizado de [CI](../deploy/ci/README.md) ya distingue el primer arranque. Los entornos de demostración y las pruebas admiten la creación de su propia base desechable.

```sh
export POINT_API_DB=/ruta/privada/nueva.sqlite
backend/target/release/point-api init
backend/target/release/point-api verify
export POINT_REQUIRE_EXISTING=1
```

Si una instalación anterior dejó de encontrar su base, **no ejecutes `init`**. Detén las escrituras, confirma ruta y montaje, espacio y permisos. Conserva juntos el archivo original y sus auxiliares `-wal`, `-shm` o `-journal`. Revisa una réplica privada. Un archivo de negocio que falte requiere recuperar el volumen o restaurar.

## Copia y recuperación

Ejecuta la copia con el mismo `POINT_API_DB` del servidor, incluso si está en uso. Elige un destino nuevo.

```sh
(cd backend && cargo run --release --locked -- backup respaldo.sqlite)
POINT_API_DB="$PWD/backend/respaldo.sqlite" backend/target/release/point-api verify
```

El comando crea una instantánea con `VACUUM INTO`, elimina de la copia las sesiones de personal, Admin y Wallet, comprueba integridad y claves externas y publica el archivo sin sobrescribir otro. Trata el respaldo como información sensible. Incluye teléfonos, resúmenes de contraseñas, movimientos y comprobantes. Evita copiar la base activa por separado del [WAL de SQLite](https://www.sqlite.org/wal.html#the_wal_file).

La copia excluye también la configuración pendiente de Admin, sus códigos de recuperación y las huellas de las claves de recuperación del personal. Así se evita reactivar credenciales ya consumidas. Tras una restauración, pide a cada persona del negocio que [genere otra clave](../ACCESO.md#recuperar-la-contraseña-sin-correo). La copia conserva el autenticador confirmado en la fecha del respaldo, cifrado con `POINT_TOTP_KEY`. Mantén esa clave separada de la base. Antes de reabrir, comprueba el acceso del titular con el autenticador correspondiente a la copia y [renueva los códigos de recuperación](../ACCESO.md#recuperar-o-renovar-el-acceso-del-titular). Revisa cualquier cambio de titular, de autenticador o de autorización del mapa posterior al respaldo.

El comando `verify` comprueba en lectura el esquema compatible, la integridad de SQLite y sus relaciones. Para probar una copia cifrada consulta [copias periódicas y recuperación](../deploy/ci/README.md#copias-periódicas-y-recuperación). Las tareas horarias son optativas. Hace falta habilitarlas y replicar las copias y sus manifiestos fuera del servidor. Guarda y comprueba por separado las claves de recuperación.

Ensaya en un entorno aislado con una ruta completamente nueva. Deja intactos el respaldo y la base de origen. Para sustituir el volumen real primero detén las escrituras y conserva el estado anterior.

```sh
(
  set -eu
  umask 077
  destino="$(mktemp -d "$PWD/backend/ensayo.XXXXXXXX")"
  export POINT_API_DB="$destino/recuperada.sqlite"
  cp backend/respaldo.sqlite "$POINT_API_DB"
  backend/target/release/point-api verify
  POINT_REQUIRE_EXISTING=1 POINT_API_TOKEN="$(openssl rand -hex 32)" bun run backend
)
```

Inicia una nueva sesión y comprueba folios, existencias, saldos y turnos LAN. Antes de reconectar las cajas, identifica la hora de la última copia y concilia las operaciones posteriores con tickets, cortes, pendientes y movimientos del proveedor. Una restauración también puede perder las claves de reintento posteriores a la copia. Durante esa revisión mantén las cajas aisladas para evitar que se sincronice automáticamente una operación ya cobrada. Nunca vuelvas a cobrar por el solo hecho de que falte una venta. Protege el directorio temporal como dato sensible. Los pendientes del dispositivo y el simulador de Bun se respaldan por separado.

## Verificación y rendimiento

`bun run test:backend` incluye las pruebas de contratos, concurrencia, permisos, migración, disco lleno, bloqueo, restauración, recuperación tras SIGKILL y reinicio de terminal con proveedor simulado. Usa bases temporales. Para las pruebas de navegador inicia `POINT_API_DB=prueba-navegador.sqlite bun run start:rust` con una base desechable y ejecuta `bun run test:backend:browser` en otra terminal con Chrome instalado. El navegador crea cuentas y pedidos de prueba.

`bun run bench:backend` ejecuta el binario optimizado en un puerto temporal. Mide HTTP directo con credencial de servicio. Usa 20 productos, 100 lecturas de calentamiento por catálogo y operaciones de una línea. Comprueba las respuestas, el importe agregado de las ventas y la desaparición del producto agotado. Cada cifra es la mediana de tres ejecuciones cortas en macOS ARM64 con Rust 1.93 y Bun 1.4.3.

| Operación | Solicitudes | Concurrencia | Solicitudes/s | p50 | p95 | p99 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Leer catálogo de la demo | 20.000 | 16 | 65.999 | 0,23 ms | 0,38 ms | 0,67 ms |
| Leer catálogo generado desde inventario | 20.000 | 16 | 24.956 | 0,63 ms | 0,77 ms | 1,20 ms |
| Crear pedido sobre catálogo de la demo | 400 | 8 | 1.123 | 6,15 ms | 11,35 ms | 16,75 ms |
| Registrar venta en efectivo con sesión de personal | 1.000 | 8 | 675 | 11,23 ms | 18,54 ms | 24,84 ms |

La mediana de memoria residente del proceso Rust al final fue 30,5 MiB. La prueba excluye la interfaz, el puente de Bun, TLS, red externa y proveedores de pago. El inicio de sesión queda fuera del tiempo de venta. Para estimar capacidad y costos se necesitan pruebas sostenidas con el disco, los datos y el tráfico del entorno de destino.


La prueba de sincronización mide además el tiempo de lectura de una sucursal después de 1.000 ventas. En una ejecución local, el p95 fue 0,37 ms para 10.000 consultas sin cambios con 16 solicitudes concurrentes y 6,29 ms para 50 cargas completas con dos solicitudes concurrentes. La respuesta completa incluyó las 500 ventas recientes y el indicador de historial parcial. Estas cifras miden la API y excluyen el renderizado y la escritura local del cliente.
