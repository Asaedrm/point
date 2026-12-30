# Cobrario móvil

Cliente Flutter para Android e iOS. En desarrollo, sin `POINT_POS_URL` abre la demostración con catálogo y perfiles locales. Para operar sobre los datos de Rust usa el modo conectado.

## Integraciones y recompra

En **Cobrar**, ingresa el efectivo y pulsa **Resto en tarjeta** cuando la sucursal tenga Point. **Más** reúne los cobros de Point, canales y las herramientas de prueba habilitadas. Consulta la [guía de la fase 5](../INTEGRACIONES.md) para distinguir las operaciones de prueba, las pendientes y las confirmadas. El cliente usa [Wallet](../RECOMPRA.md) en el navegador móvil.

## Mostrador y corte

La [guía de mostrador](../MOSTRADOR.md) incluye alta desde el escáner, vista rápida, plantilla CSV, retiros, gastos de caja, conteo por denominación y equipo compartido. Para probar con la API de Rust y datos temporales ejecuta `bun run test:counter:mobile` desde la raíz. En Flutter se prueban las pantallas con `flutter test --no-pub test/counter_test.dart test/thermal_test.dart`.

## Inventario y resurtido

En **Más → Operación** abre **Presentaciones** para configurar una pieza, sus paquetes o el PLU de un artículo a granel. Usa **Envases** para recibir vacíos y devolver depósitos con el folio de la compra. En **Compras y proveedores** revisa faltantes y pagos. Consulta [inventario y báscula](../INVENTARIO.md) y [compras](../COMPRAS.md).

## Cobro y continuidad

Entra en **Cobrar → Transferencia o terminal externa** para anotar un pago ya verificado. El dueño puede reservar un cupo en Fiado y revisar avisos o aclaraciones desde la cuenta del cliente. Consulta la [guía](../COBRO.md) y el [extracto de ejemplo](../outputs/cobro-fase-3/extracto-ejemplo.csv). Ejecuta `bun run test:continuity:mobile` en la raíz para la integración local.

## Apariencia

En teléfono y tablet, abre **Más** y pulsa la luna junto a **Mi negocio** para usar el tema oscuro. El sol vuelve al tema claro. En modo conectado también puedes hacerlo antes de entrar. La preferencia se guarda en este dispositivo.

## Caja e inventario con Rust

### Pruebas con el VPS

Ejecuta `bun run mobile:pilot` desde la raíz para el piloto anterior. La app instalada usa `https://api.cobrario.com` por Wi-Fi o datos móviles. Puedes desconectar el cable y apagar la Mac. El negocio `point-staging` aparece precargado. Usa únicamente [cuentas y datos de prueba](../deploy/staging/README.md). Tras cambiar de servidor, inicia sesión con la contraseña del nuevo entorno antes de activar la biometría.

Para los [entornos de CI/CD](../deploy/ci/README.md) usa `bun run mobile:staging` o `bun run mobile:production`. El lanzador comprueba el entorno declarado en `/readyz` antes de instalar. En los dominios de Cobrario, la app vuelve a comprobarlo antes de enviar credenciales o pendientes e identifica el entorno de cada solicitud con `X-Point-Environment`. Staging aislado usa `api.staging.cobrario.com`. La nueva compilación de producción define `POINT_ENVIRONMENT=production` además de `POINT_POS_URL=https://api.cobrario.com`, con una clave local distinta a la del piloto para la sesión y la cola de ventas. Sincroniza todas las operaciones antes de cambiar de entorno. Utiliza dispositivos de prueba separados.

### Servidor local

Inicia `bun run start:rust` en la raíz. Con Android conectado por USB ejecuta en otra terminal desde la raíz los siguientes comandos. Omite el primero en el simulador de iOS.

```sh
adb reverse tcp:4303 tcp:4303
bun run mobile --dart-define=POINT_POS_URL=http://127.0.0.1:4303
```

Puedes abreviar el segundo comando con `bun run mobile:rust`. En otro entorno indica un origen HTTPS sin ruta, credenciales ni parámetros. El cliente solo admite HTTP en loopback. El servidor debe exponer `/api/pos/` y admitir el cliente nativo. El puente añade la credencial privada del servicio. La aplicación envía `X-Point-Client: flutter`, la sesión del empleado y la sucursal seleccionada. Las solicitudes no siguen redirecciones. Este modo ignora `POINT_WALLET_URL` y mantiene los datos separados de la demostración.

1. Pulsa **Registrar un negocio** o inicia sesión con tu identificador de negocio, usuario y contraseña. La contraseña nueva necesita al menos 15 caracteres. Selecciona una sucursal si hay varias.
2. La sucursal nueva comienza sin catálogo y con una caja cerrada. Toca la cabecera para crear o seleccionar cajas, abrir con un fondo, cerrar con el efectivo contado, cambiar de sucursal o cambiar de contraseña.
3. Usa **Inventario → Producto** para registrar un artículo con código, precio, costo y unidades. Toca un producto para editarlo. El propietario puede traspasar unidades sin lote a otra sucursal. En **Más → Equipo y permisos** puede crear sucursales y administrar las cuentas. Los cambios de cuenta y contraseña requieren conexión y cierran las sesiones afectadas.
4. Registra una venta en **Vender**. Si no tienes permiso de devolución directa, solicita autorización en el historial de tus ventas. El propietario actualiza la misma sucursal y decide desde **Más → Modo propietario**. Actualiza la caja original para recoger la aprobación.
5. El WebSocket avisa de cambios de otras cajas. La flecha circular también permite actualizar manualmente. Pausa o termina el carrito y desvincula la Wallet antes de reemplazar los datos. Usa el icono de salida para cerrar sesión.

### Permisos por empleado

En **Más → Equipo y permisos**, el propietario puede crear o editar una cuenta y marcar las acciones que necesita cada empleado. Los permisos del negocio, el equipo, las sucursales, el plan, la auditoría y la aprobación de devoluciones quedan reservados al propietario. Los cambios requieren conexión y cierran las sesiones de la cuenta afectada. Al volver a entrar se renueva la vista local si los permisos cambiaron y se conservan los identificadores de las operaciones pendientes.

Un cajero empieza con permisos de venta y pedidos. En **Mis ventas** solo puede consultar sus tickets y devoluciones, incluso al compartir caja. Las ventas en pausa también se separan por vendedor. En un encargado se puede desactivar **Ver ventas de otros empleados de la sucursal**. Los tickets antiguos sin vendedor solo aparecen con acceso a todas las ventas de la sucursal. Los informes financieros requieren ese acceso y el permiso de finanzas.

Con permiso de descuentos, toca **Descuento** en una línea del ticket para aplicar entre 1 y 99 % sobre el precio vigente con promociones. Se conserva al pausar la venta. Para cotizar o apartar, quita el descuento manual.

### Casos de soporte

Con la sesión de caja conectada, abre **Más → Ayuda → Casos de soporte**. El propietario puede consultar los casos del negocio y elegir la sucursal al abrir uno nuevo. Los encargados y cajeros solo ven los casos que abrieron en su sucursal actual. El propietario y el equipo de soporte también pueden leerlos. Esta bandeja requiere conexión y no está disponible en la demo ni durante un turno local con la PC.

En **Nuevo caso**, elige el tema y describe el paso donde ocurrió el problema. Marca **La operación está bloqueada** si no puedes continuar trabajando. Omite datos personales o bancarios, contraseñas, códigos y comprobantes completos.

Busca por asunto o filtra por estado. Al abrir una conversación, sus respuestas se marcan como leídas para tu cuenta. Toca **Actualizar** para consultar nuevos mensajes. Responder a un caso resuelto vuelve a abrirlo.

Si se pierde la confirmación, reintenta con el mismo texto sin salir de la pantalla. Si el caso cambió, actualiza antes de responder. Los borradores se mantienen en memoria mientras la conversación siga abierta. Si ya se confirmó el envío, vuelve a cargar la conversación para revisarla. Ningún mensaje se añade a la cola de ventas.

Desde `mobile`, ejecuta `flutter test --no-pub -j 1 test/support_test.dart` para probar la bandeja con cuentas y conversaciones ficticias. Con la API Rust compilada en modo release, ejecuta `bun --no-env-file tests/bulk-e2e.ts --mobile` desde la raíz para comprobar el aislamiento entre propietario y cajero, así como los conflictos de versión. Esta prueba usa una base temporal y una pasarela local.

### Informes y reabastecimiento

En **Mi negocio**, el propietario puede consultar las ventas de hoy de todas las sucursales y el desglose por establecimiento de esta semana y este mes. Si el servidor no confirma el resumen, revisa el aviso y el nombre de la sucursal que aparece en pantalla antes de usar la cifra.

En **Reabastecimiento**, elige los días de cobertura. El cálculo del servidor incluye las ventas del periodo, aunque el historial descargado solo muestre los tickets más recientes. Descuenta existencias y pedidos pendientes. El listado muestra hasta 500 productos prioritarios. Si aparece **Pronóstico parcial**, sincroniza los cambios y pulsa **Actualizar pronóstico** antes de generar un pedido.

Los comprobantes nuevos llevan la fecha de vencimiento de cada garantía según el calendario del servidor de la tienda. La cobertura incluye el último día indicado. Los recibos anteriores y las ventas pendientes de sincronizar pueden usar la fecha local del dispositivo hasta que exista un vencimiento confirmado.

### Inventario y suscripción en staging

En **Inventario**, busca por nombre, código o categoría y filtra por categoría o stock bajo. Cambia **Catálogo** a **Más vendidos** o **Menos vendidos**. Las cifras cuentan unidades vendidas en la sucursal, descontando devoluciones en la fecha de la venta original e incluyendo productos sin ventas. Toca el nombre para editar o el número de unidades vendidas para ver un solo artículo.

Con permiso para editar precios puedes escribir o elegir la **Categoría** al crear o editar un producto. Las sugerencias dan prioridad a las clasificaciones de tu sucursal y solo se aplican si las tocas. Deja el campo vacío para indicar **Sin categoría**.

Para clasificar varios artículos, aplica primero los filtros, toca **Categorías**, marca los productos o elige **Seleccionar visibles** y toca **Asignar**. Revisa la selección, indica la categoría y confirma con **Aplicar**. Cambiar la búsqueda o el filtro borra la selección. El teléfono conserva los cambios sin conexión y los sincroniza por producto con su versión. Si otra caja modificó un artículo, revisa el conflicto y los cambios ya confirmados antes de reintentar.

- **Esencial** incluye periodos de 7 y 30 días, escaneo, ventas sin red durante la sesión y el lector para PC.
- **Pro** permite consultar 90 días y abrir **Días y horas**. Elige un día y después una hora para ver los cinco productos con más unidades en ese tramo. Usa el botón de PDF para compartir el ranking del filtro y sus totales por día y hora. La API usa el desplazamiento UTC actual del teléfono para todo el periodo.
- **Plus** amplía el periodo a 365 días e incluye caja por red local con la computadora y **Tienda personalizada** por sucursal. Solo Plus puede mostrar un catálogo público y recibir pedidos en línea nuevos.

Si la API no responde o hay cambios pendientes, el ranking se calcula con la copia del teléfono y se marca como parcial. En ese estado se oculta el desglose por hora. La demo sin servidor permite explorar las gráficas con datos ficticios.

Como propietario, abre **Más → Suscripción**, elige Pro o Plus, ingresa un cupón opcional y toca **Revisar total**. El servidor valida el importe, los meses y la vigencia al confirmar. La simulación se aplica a todas las sucursales, sin cargos ni renovación automática. Si se pierde la respuesta, **Reintentar confirmación** reutiliza la misma solicitud. Al ampliar un plan, el periodo se suma al actual. Si cancelas o pasas de Plus a Pro, mantienes el plan hasta que termine la vigencia. Al activar Plus desde otro plan, el cambio es inmediato. Se necesita conexión para cambiar de plan.

### Acceso, registro y recuperación

Cuando Cobrario valida el usuario y la contraseña, el gestor de contraseñas del dispositivo puede ofrecer guardarlos. Acepta para poder autocompletar ambos campos al volver. Cobrario no guarda la contraseña en sus preferencias.

En una caja conectada, **Registrar un negocio** abre una página con tres pasos. Cuando el servidor usa verificación por correo, elige el identificador, escribe el nombre del negocio y la dirección, y nombra tu primera sucursal. Introduce los datos de la persona propietaria con su correo y termina con la contraseña y el código de seis dígitos. El propietario da de alta a sus empleados desde **Equipo y permisos**.

- **Verificar correo** vincula por primera vez una cuenta existente. Necesitas la contraseña actual y el código del correo. Los servidores configurados con dos canales piden también el teléfono y el código SMS.
- En **Más → Mi cuenta → Clave de recuperación** genera una clave de un solo uso antes de perder el acceso. Confirma tu contraseña y, si está activo, el autenticador. Guárdala fuera del teléfono. Se oculta a los tres minutos o al salir de la aplicación.
- **Olvidé mi contraseña** permite usar los contactos verificados o elegir **Usar clave de recuperación** sin pedir correo. Si elegiste el correo, usa el código de cada canal antes de que pasen diez minutos. Tras cambiar la contraseña, vuelve a entrar y genera otra clave. Se invalidan la clave anterior, las sesiones y el acceso por dispositivo. El autenticador sigue activo.
- **Continuar con Google** o **Continuar con Apple** abre el navegador del sistema para autorizar la cuenta con el correo verificado. Vuelve a Cobrario y escribe el código de ocho dígitos antes de que pasen dos minutos. La app solo admite los dominios HTTPS de esos proveedores. Las credenciales de integración se configuran en el servidor.
- El servidor comunica qué opciones están habilitadas. En HTTPS el registro público requiere la verificación configurada. El modo local sin verificación permite el registro de desarrollo solo en loopback. Si falla la carga de opciones puedes reintentar sin perder el acceso por contraseña o biometría.

Para probar el registro verificado sin enviar correos ni SMS reales, inicia el servidor con una base desechable desde la raíz del repositorio.

```sh
umask 077
POINT_API_DB="$(mktemp -d)/point.sqlite" POINT_IDENTITY_LOCAL=1 bun run start:rust
```

Los códigos locales se escriben en `.tools/identity-codes.jsonl` en la raíz. Usa únicamente datos ficticios. En otra terminal, desde `mobile`, ejecuta `flutter test --no-pub --dart-define=POINT_IDENTITY_E2E=true test/identity_live_test.dart` para verificar el alta, el rechazo de códigos reutilizados, el cierre y el siguiente inicio de sesión. Para probar las pantallas sin red, ejecuta `flutter test --no-pub test/access_pages_test.dart`.

### Perfil, ubicación y verificación en dos pasos

Con una sesión de propietario, abre **Más → Datos del negocio**. El nombre y la dirección son obligatorios. **Usar mi ubicación** solicita una única lectura aproximada en primer plano. Si la rechazas puedes guardar el domicilio escrito. Para guardar coordenadas revisa la vista previa, marca la autorización y pulsa **Guardar datos**. Para eliminarlas, usa **Quitar ubicación** y guarda. La tienda web muestra las indicaciones de recogida configuradas por separado.

En **Más → Verificación en dos pasos**, termina las operaciones pendientes, introduce la contraseña y configura el autenticador. Escanea el QR privado desde otro equipo o introduce la clave manualmente en tu aplicación de autenticación. La configuración caduca en tres minutos. Confirma con un código de seis dígitos. Tanto la activación como la desactivación cierran las sesiones de la cuenta. Tras activar, espera al siguiente código para entrar. No compartas capturas del QR o la clave con soporte.

Para las pruebas de interfaz, ejecuta desde `mobile` la orden `flutter test --no-pub test/access_pages_test.dart test/account_settings_test.dart`. La simulación de permisos y códigos se complementa con una prueba en Android e iOS reales antes de distribuir.

### Acceso biométrico

La primera vez, ingresa el negocio, usuario y contraseña. En equipos compatibles **Usar huella o rostro** aparece activado. Desactívalo si compartes el equipo. Si lo dejas activo, confirma con el sensor del sistema y elige la sucursal cuando haya varias.

Al regresar, pulsa **Entrar** y confirma con huella o rostro. Cobrario recuerda la última sucursal si sigues teniendo acceso. Tras reiniciar la app se requiere conexión. Si cancelas puedes reintentar o elegir **Usar contraseña**. **Cerrar sesión** retira el acceso rápido del equipo.

Cada sesión de caja dura hasta 12 horas. Con la API y el puente actualizados, el inicio con contraseña permite obtener nuevas sesiones durante 30 días desde el alta del dispositivo, previa verificación biométrica. Al vencer ese plazo o si cambian la contraseña o los permisos, vuelve a ingresar tus credenciales. Con un servidor anterior, registro o acceso social, la biometría solo reabre la sesión vigente. Consulta [compatibilidad y pruebas](../PRODUCCION.md). La compilación de distribución requiere un origen HTTPS.

### Caja por red local con Plus

1. Entra con una cuenta autorizada de la misma sucursal en ambos equipos. Sincroniza los pendientes, termina o pausa el ticket y desvincula cualquier Wallet. Con internet, abre el turno local en Cobrario de escritorio y genera el QR.
2. En **Resumen** o **Vender**, pulsa **Vincular con PC**. El QR indica automáticamente si el celular será lector o venderá en el turno de la PC. Escanea el QR de tu computadora dentro de dos minutos. El móvil verifica la huella TLS, el negocio y la sucursal. No envía la contraseña ni la sesión del empleado al escritorio.
3. Mantén ambos equipos en la misma red privada. Escanea productos o búscalos por nombre o código. El catálogo consulta cambios cada tres segundos. La computadora valida las existencias y los descuentos por cantidad para los dos equipos. En **Vender**, usa **Venta exprés** o **Catálogo**. Elige **Cobrar**, verifica el cambio y toca **Confirmar cobro**. Espera el aviso **Venta confirmada**. El historial local muestra los últimos 25 tickets confirmados desde este celular en el turno.
4. Si la conexión cae antes de la confirmación, evita cobrar otra vez. Genera otro QR en el mismo turno y toca **Confirmar solicitud original**. El móvil conserva el identificador, los importes y las cantidades para recuperar el ticket. La caja normal no reenvía las ventas locales. Si ya cerraste el turno, coteja el efectivo y los tickets originales antes de conciliar manualmente. Un cambio de turno impide reenviar la solicitud anterior.
5. Para salir, toca **Desconectar PC**. Mientras el turno siga abierto, el inventario es de consulta y la venta independiente permanece bloqueada. Sincroniza y cierra el turno en escritorio con internet y actualiza el celular. Tras reiniciar el teléfono, se necesita volver a autenticar en línea.

### Operación sin red

Si solo necesitas el lector de escritorio, pulsa **Vincular con PC** en la pantalla de acceso. Esta opción aparece cuando el teléfono no tiene una sesión biométrica guardada para ese servidor. En una sesión abierta usa el mismo botón en **Resumen** o **Vender**. En ambos casos usa la misma red local y el QR temporal de la computadora. El teléfono envía códigos al ticket de la computadora, que gestiona el cobro. El enlace funciona sin internet y no replica la base de datos entre equipos.

Durante una sesión válida, la aplicación registra los cambios en el dispositivo. Guarda la vista local, las operaciones en orden, sus identificadores de reintento y las correspondencias con los ID del servidor bajo una clave por origen, negocio, usuario, rol y sucursal. Una venta, cambio o liquidación conserva su referencia QR al sincronizar. Los folios numéricos locales son provisionales hasta actualizar. Las acciones dependientes esperan la confirmación de las anteriores. La barra superior muestra los pendientes y los errores. Tócala para consultar el detalle.

Ante un corte de red, la aplicación reintenta los envíos cada 30 segundos con la caja abierta en la aplicación o al pulsar **Actualizar y reintentar**. Tras reiniciar es necesario entrar en línea con la misma cuenta, rol y sucursal. Sin biometría, la sesión permanece en memoria. El servidor determina su vencimiento en todos los casos. Sin conexión, los cambios remotos de permisos se detectan al reconectar.

### Turnos y conciliación

Cada apertura de caja genera un identificador de turno. Las ventas, devoluciones, solicitudes de aprobación, apartados y cierres conservan el turno original al sincronizar. Una operación de un turno anterior queda **en revisión**. Toca la barra de sincronización para consultar la referencia, el importe y el turno. Verifica los movimientos físicos con el propietario antes de registrar una corrección. Las operaciones dependientes conservan sus datos y sus identificadores en este equipo. La cola de una caja vinculada a PC se mantiene separada.

Si el servidor rechaza una operación por falta de permiso, las funciones autorizadas siguen disponibles. El propietario debe revisar los permisos. Al recuperarlos, entra con la misma cuenta y sucursal para reintentar con el identificador original. Una venta independiente admite hasta 500 productos distintos y 256 KiB por solicitud. Divide las ventas mayores antes de cobrar.

**Resumen**, **Gastos y rentabilidad** y **Conciliación de pagos** consultan los totales de la sucursal con las fechas del servidor, incluso cuando el teléfono solo conserva los tickets o gastos recientes. Sin conexión o con operaciones por sincronizar, los importes locales se indican como parciales. La conciliación requiere una consulta completa antes de copiar o guardar importes. Si otra caja cambia el total mientras se captura el conteo, revisa la comparación y vuelve a confirmar.

Para canjear puntos, comprueba el producto y la cantidad antes de confirmar. Si la regla cambia, vuelve a consultar el saldo y revisa el regalo. Ante una respuesta perdida, consulta el intento original antes de entregar mercancía.

### Recuperación de una venta interrumpida

En la caja conectada, el teléfono guarda el orden y las cantidades de los productos al modificar el carrito. La venta, la pausa o la cotización actualizan el borrador en la misma escritura que la cola. Un apagón puede interrumpir la última escritura. El modo de demostración y la caja vinculada a una PC siguen sus propios flujos.

- Si ves **Ticket recuperado**, revisa la caja, los precios, las cantidades y el dinero recibido antes de cobrar. La app intenta actualizar los datos de los productos al entrar. Con una orden de terminal pendiente conserva el ticket original. Vuelve a vincular la Wallet si corresponde. El borrador del carrito no incluye teléfonos ni credenciales de Wallet.
- Si ya hay un ticket en **Historial** o una venta pendiente de sincronizar, verifica su referencia y pulsa **Actualizar y reintentar**. Evita registrar la venta por segunda vez.
- Si aparece **El ticket recibido no coincide** o **Falta confirmar la devolución**, la app conserva la solicitud original y detiene las operaciones siguientes. Sincroniza sin volver a cobrar ni devolver dinero. Si el aviso persiste, conserva la referencia del ticket para que el responsable pueda verificarlo.
- Si ves **Cambios sin guardar**, mantén abierta la aplicación, libera espacio sin borrar sus datos y pulsa **Actualizar y reintentar**. Si la terminal ya aprobó el pago, consulta la orden original tras liberar espacio.

Un rechazo de validación o conflicto detiene los envíos siguientes. Revisa los movimientos y corrige la causa antes de reintentar. **Resolver conflicto → Descartar pendientes** solicita confirmación y recupera los datos del servidor antes de sustituir todo el trabajo local pendiente. Comprueba primero los cobros y entregas que necesites registrar de nuevo. Esta opción no revierte movimientos ya aceptados por el servidor.

El almacenamiento local usa las preferencias privadas de la aplicación, sin cifrado adicional ni garantías de recuperación tras daños del dispositivo. En Android se deshabilitó la copia de seguridad automática de la aplicación con `android:allowBackup="false"`. Protege el acceso al teléfono y confirma la sincronización antes de borrar datos o cambiar cuentas y roles. El historial reciente del servidor tiene límites de tamaño y cantidad. Si aparece **totales parciales**, los paneles y las recomendaciones del teléfono solo reflejan los documentos recibidos. La emisión de facturas es una simulación sin timbrado y registrar un medio de pago electrónico no realiza un cargo bancario. La consulta de Wallet, el canje y la publicación del enlace de tienda requieren conexión.

### Verificación

Desde `mobile`, ejecuta `flutter test --no-pub test/inventory_test.dart` para comprobar filtros, permisos, devoluciones, modo local y canje tras una respuesta perdida. Para regenerar capturas utiliza `flutter test --no-pub tool/marketing_test.dart`. Las imágenes quedan en `build/marketing/`. La app usa un catálogo ficticio y la cámara de prueba muestra un código de barras generado.

Desde `mobile`, `flutter test --no-pub test/pos_test.dart test/staff_permissions_test.dart test/team_test.dart test/payments_test.dart` cubre aislamiento de roles, respuestas perdidas, reinicio, revalidación del carrito, almacenamiento lleno antes y después de una aprobación, conflicto y navegación.

Desde la raíz, con las dependencias de Flutter instaladas y la API de Rust compilada en modo release, ejecuta `bun run test:permissions:mobile`. La prueba abre el puente local en un puerto libre y crea un negocio con dos sucursales en una base temporal. Comprueba el historial por vendedor, las devoluciones, los descuentos y la revocación de acceso. Al terminar elimina esa base. Para comprobar la interfaz compartida de web y escritorio, compila Caja y ejecuta `bun run test:permissions:connected`.

Las siguientes secciones describen las funciones de la demostración local.

## Tablets

La misma app adapta la caja al espacio disponible en Android y iPad. Con al menos 600 píxeles lógicos en el lado corto, **Vender** mantiene el ticket y **Cobrar** a la derecha. A la izquierda puedes alternar entre **Venta exprés** y **Catálogo**. La lista de productos del ticket se desplaza por separado. Cambiar de orientación conserva la venta.

En ventanas anchas, **Resumen** y **Más** agrupan los paneles en columnas. En **Inventario** e **Historial**, los controles se colocan junto al buscador si hay espacio. Para verificar las rotaciones, el teclado y los tickets largos, ejecuta `flutter test test/tablet_test.dart` desde `mobile`.

## Fase 5

**Vender** ocupa el centro de la barra inferior para todos los perfiles y muestra cuántas unidades quedan en el ticket al cambiar de sección. Abre **Catálogo** para marcar favoritos con la estrella. En venta exprés puedes **Cotizar** desde el ticket. En el catálogo del teléfono, abre primero el detalle del ticket. En tablet puedes cotizar directamente. Consulta el PDF y recupera los productos desde **Más → Cotizaciones**. Para repetir una compra, elige **Historial → Ticket → Repetir venta**.

En **Inventario** abre las herramientas de la barra superior. También puedes entrar por **Más**. **Conteo físico → Escanear** usa la cámara y guarda un borrador por sucursal. **Etiquetas de barras** permite elegir copias y abrir el PDF para imprimir o compartir. Consulta el [recorrido de la fase 5](../README.md#fase-5--caja-e-inventario).

## Fase 4

En una sesión conectada, abre **Más → Tienda en línea**. La app consulta el plan y el estado de la sucursal en el servidor. Con Esencial o Pro puedes ver una tienda de ejemplo. El propietario puede consultar la oferta de Plus desde allí. El modo local sin servidor conserva una simulación independiente.

1. Como propietario Plus abre **Personalizar tienda**. Deja el nombre de la dirección en blanco para asignación automática o comprueba la disponibilidad de uno propio. El primer cambio de dirección se permite en cualquier momento. Los cambios siguientes requieren que hayan pasado 30 días. Las direcciones anteriores siguen reservadas.
2. Elige un logotipo y una portada JPEG o PNG de hasta 8 MB mediante el selector del sistema. El teléfono quita los metadatos y genera JPEG de hasta 24 KiB y 90 KiB respectivamente. El límite de entrada es de 24 megapíxeles para JPEG y 6 para PNG, hasta 8192 píxeles por lado. Elige el color, escribe la descripción y los horarios e indica solo la ubicación y los datos de contacto que quieres hacer públicos. Revisa la vista previa antes de guardar. Guardar en una tienda activa modifica inmediatamente su diseño público.
3. Selecciona los productos, activa la tienda y comparte el catálogo. Copia la dirección o comparte y guarda el QR como PDF. Una dirección reservada requiere DNS y certificado activos. Mientras se habilitan, comparte el enlace de Wallet que aparece en pantalla.
4. En **Estadísticas de tienda**, compara los últimos 7, 30 o 90 días con el periodo anterior. Consulta visitas, productos más vistos, pedidos, conversión y ventas. Los datos diarios se agrupan en UTC. El propietario puede desplegar la comparación de otras sucursales del mismo negocio.
5. En **Pedidos**, acepta la solicitud y márcala como lista. Cuando llegue el comprador coteja el folio, escanea cada unidad, confirma el efectivo y espera la sincronización antes de entregar. Consulta la [guía de tienda, reservas y recogida](../deploy/staging/SHOPS.md).

Cuando vence Plus, el catálogo y los nuevos pedidos se pausan. La dirección muestra el aviso de pausa durante los 30 días de gracia. Después dirige a Wallet, que mantiene la pausa si el negocio sigue sin Plus. Los compradores que ya tenían un pedido en ese navegador pueden seguir consultándolo en su dirección original. Al reactivar Plus se recupera el diseño sin modificar la selección de inventario. Las cuentas conservan el historial y seguimiento de pedidos en cualquier plan.

En **Garantías → Productos** elige la cobertura antes de vender. En **Ticket** escanea el QR del comprobante o busca el folio. Para probar los puntos, vincula una venta de $100 a la Wallet de prueba y abre **Recompensas**. El cobro exprés también funciona sin Wallet.

En **Planificación** encontrarás **Reabastecimiento** y **Asistente de negocio**. Las recomendaciones se calculan en el teléfono. Consulta el [recorrido completo](../README.md#fase-4--ventas-y-fidelización) para probar cada módulo con datos ficticios.

## Fase 3

En **Más** puedes cambiar de operador, revisar **Modo propietario**, configurar **Equipo y permisos** y consultar **Auditoría**. El menú se adapta a cada perfil. Para probar las autorizaciones usa a Sofía Cruz en caja y a Ana Martínez para aprobar en el mismo teléfono. Son perfiles locales de demostración.

**Vender → Cobrar → Apartar** registra un anticipo en efectivo. Usa **Más → Apartados** para abonar, entregar o cancelar. El cobro ordinario conserva el atajo de efectivo exacto. En **Más** también están las promociones por cantidad, el control de lotes y mermas y las facturas de prueba sin validez fiscal. Consulta el [recorrido de la fase 3](../README.md#fase-3--control-de-la-tienda).

## Fase 2

**Vender → Cobrar** mantiene el efectivo exacto en dos toques después de escanear. Tarjeta abre una terminal simulada de Mercado Pago Point. SPEI permite confirmar un depósito ficticio y NFC simula una tarjeta sin contacto. En **Mixto**, escribe una parte y usa **Resto** para completar el importe con otro medio. Elige **Pausar** si necesitas atender otra venta antes de terminar. Los folios en pausa se guardan en el teléfono por sucursal.

En **Más** encontrarás **Compras y proveedores**, **Gastos y rentabilidad** y **Conciliación de pagos**. Las instrucciones de la [prueba completa](../README.md#fase-2--operación-comercial) incluyen ejemplos y criterios para los reembolsos. Todos los cobros son simulados.

En la cuenta piloto de staging con terminal virtual de Mercado Pago, al abrir **Cobrar** se comprueba si el mismo operador dejó un cargo pendiente en esta sucursal. El teléfono guarda el intento antes de enviarlo. Si el ticket coincide, usa **Consultar estado** para concluir el cobro con el intento original. Si cambió, vuelve a armar los productos en el orden, cantidades y precios mostrados. Si ya se guardó la venta en este teléfono, sincroniza antes de volver a cobrar.

Si aparece **Cobro sin confirmar**, evita cobrar por otro medio o entregar la mercancía hasta verificar el pago. Tras recuperar la conexión pulsa **Volver a consultar**. Si la API no encuentra una orden activa, revisa la terminal y el historial antes de usar **Revisar conciliación**. Quitar el aviso requiere otra consulta en línea y confirmación del operador. No cancela el cargo ni genera un ticket. Si existe un cargo sin ticket, conserva la referencia y pide ayuda al responsable de caja.

## Cobrario Wallet

Inicia `bun run start` en la raíz de Cobrario. Con Android conectado por USB, ejecuta `adb reverse tcp:4203 tcp:4203` y deja el cable conectado. El simulador de iOS utiliza el puerto local de la Mac. Para configurar otra dirección durante el desarrollo usa `flutter run --dart-define=POINT_WALLET_URL=http://IP_DE_LA_MAC:4203` en una red privada de prueba que admita HTTP local.

- Abre [Wallet](http://localhost:4203) en la Mac y muestra el QR de Valeria. En **Vender → Venta exprés**, lee el QR personal y después los productos. Pulsa **Quitar** si se equivocaron de cuenta. También puedes usar **Cobrar → Asignar por celular** con **55 1234 5678**.
- Desde **Resumen** o **Vender** abre el icono de QR de Cobrario Wallet. El comprador se registra en su propio dispositivo con un celular ficticio, nombre y PIN de seis dígitos. El código **123456** está reservado a la cuenta de ejemplo. El personal de caja nunca solicita el PIN.
- Los tickets se envían al guardar la venta. Un envío pendiente se reintenta automáticamente mientras Cobrario está abierto. El lector de PC envía el QR a la caja vinculada y deja intacto el carrito móvil.

Consulta la [guía de Wallet](../README.md#point-wallet) para instalar la PWA y probar dos tiendas.

### Wallet con el backend Rust

Para probar Wallet y pedidos con la API local, ejecuta `bun run start:rust` desde la raíz. Deja ese proceso activo. En otra terminal, desde la raíz, conecta el teléfono Android por USB y ejecuta lo siguiente.

```sh
adb reverse tcp:4303 tcp:4303
bun run mobile --dart-define=POINT_WALLET_URL=http://127.0.0.1:4303
```

En el simulador de iOS omite el comando de ADB. Para revisar los tickets, abre [Wallet local](http://localhost:4303/) en la Mac o en el teléfono con el puerto redirigido. Vuelve a compartir el catálogo y vincula la Wallet de este entorno. Los códigos de entrega y los enlaces del puerto 4203 pertenecen a otra base.

El cliente envía `X-Point-Client: flutter` únicamente al puente HTTP local del puerto 4303. El puente acepta las rutas de caja de demostración para vincular clientes, entregar tickets, consultar puntos, canjear y gestionar pedidos. La cabecera identifica el cliente y no autentica al personal. El inventario y la caja del teléfono se siguen guardando en la instalación móvil. Usa datos ficticios.

Para comprobar el cliente HTTP desde la Mac con el puente activo, ejecuta desde `mobile` lo siguiente con Dart en el PATH.

```sh
dart -DPOINT_WALLET_URL=http://127.0.0.1:4303 tool/check_wallet.dart
```

La prueba consulta el enlace de registro, vincula la cuenta de muestra, lee el saldo y comprueba que la caja no puede obtener una sesión del comprador. Consulta los [detalles de Wallet en Rust](../backend/WALLET.md).

## Uso en una tienda

En **Vender → Venta exprés** centra un solo código de barras en la cámara. Puedes encender la linterna, tocar para enfocar, pausar la cámara, corregir las cantidades o buscar en **Catálogo**. Se aceptan EAN, UPC y Code 128, entre otros formatos. El teléfono guarda las ventas de demostración sin conexión.

En **Resumen** o **Vender** toca **Vincular con PC** para escanear el QR de una caja de escritorio. Si el lector de la cámara del sistema reconoce el enlace `point:`, también podrás abrir Cobrario desde ese lector y confirmar la vinculación. Si aparece un aviso de que no hay una aplicación disponible, usa la cámara de **Vincular con PC**. Las instrucciones y [etiquetas de prueba](../public/codigos.html) están en la [guía de caja](../README.md).

En **Inventario → + Producto**, toca el icono de lectura junto a **Código de barras** para capturar una etiqueta. En venta, desliza el producto a la izquierda para quitarlo o toca **Quitar** para seleccionar varios. En modo lector, **Quitar productos** modifica el ticket de la computadora.

Pulsa **Ticket** justo después del cobro o **Mostrar QR del ticket** desde el historial. El comprador necesita estar en la misma red local. Puede abrir el QR con su cámara normal mientras mantienes la pantalla abierta, durante tres minutos como máximo.

El PDF incluye un QR de cambios y devoluciones. En **Historial → Devolver o cambiar con QR** o en **Venta exprés**, léelo para recuperar la compra. Elige la devolución total o una cantidad por artículo. La cámara del lector de PC dirige la operación a la caja de escritorio. Consulta el [procedimiento completo](../README.md#cambios-y-devoluciones-con-el-qr-del-comprobante).

En **Cambio**, marca los artículos que trae el comprador y toca **Escanear producto nuevo**. Lee las etiquetas nuevas o búscalas por nombre. Comprueba la diferencia y confirma para obtener el nuevo ticket. Si el teléfono está vinculado como lector, selecciona los artículos en la computadora y usa el teléfono para leer las etiquetas.

### Cobro opcional y cartel impreso

**Confirmar cobro** permite vender sin pedir datos. Al asociar la cuenta por número o QR, la caja indica **Wallet vinculada**. Pulsa **Quitar** para desvincularla u **Omitir** si el número no tiene cuenta. Los tickets de caja y el historial omiten los datos personales. Solo el comprador puede descargar desde Wallet una copia a su nombre.

En **Resumen → Registro en Cobrario Wallet → Imprimir o compartir cartel**, la tienda obtiene un QR reutilizable que abre Wallet en la red local. Reemplaza los carteles nativos de versiones anteriores o cuando cambie la dirección de la demo.

## Desarrollo

Se desarrolló con Flutter 3.50.4 y Dart 3.14.4. Desde la raíz, `bun run mobile` busca primero el SDK local en `.tools/flutter` y después el Flutter del sistema. Puedes especificar el dispositivo con `bun run mobile -d <id>`.

Para trabajar desde esta carpeta con el SDK local en macOS o Linux, ejecuta lo siguiente.

```sh
export PATH="$PWD/../.tools/flutter/bin:$PATH"
flutter pub get
flutter analyze
flutter test
flutter devices
flutter run
```

Usa `flutter build apk --debug` para Android y `flutter build ios --simulator --debug` para el simulador de iOS en un Mac con Xcode. La firma de distribución queda fuera del prototipo.

Si el proyecto está en una carpeta de Documentos sincronizada con iCloud y la firma de Xcode falla con `resource fork, Finder information`, mantén la salida de compilación de iOS en una carpeta local fuera de iCloud. En este equipo se usó un enlace local de `mobile/build/ios` a una carpeta de caché. El enlace no se versiona.

Para reutilizar el NDK 27.1 instalado en este equipo en lugar de descargar otro, después de `flutter pub get`, desde `mobile/android` ejecuta el siguiente comando. El ajuste solo afecta a esta compilación.

```sh
./gradlew -I ndk-local.gradle -PpointNdkVersion=27.1.12297006 -Ptarget-platform=android-arm64 :app:assembleDebug
```

Para generar la variante de staging con ese mismo NDK, usa este comando desde `mobile/android`.

```sh
./gradlew -I ndk-local.gradle -PpointNdkVersion=27.1.12297006 -Ptarget-platform=android-arm64 \
  -Pdart-defines="$(printf %s 'POINT_POS_URL=https://api.cobrario.com' | base64)" :app:assembleDebug
```

El APK de prueba se genera en `mobile/build/app/outputs/flutter-apk/app-debug.apk`.

## Pruebas del lector

`flutter test` simula la cámara, la captura de etiquetas, las invitaciones externas, el control de existencias y el cobro. Para comprobar la conexión TLS entre Flutter y Tauri, ejecuta lo siguiente desde esta carpeta con Dart en el PATH después de `flutter pub get`.

```sh
cd ../src-tauri
cargo test dart_reader -- --ignored
```

La prueba abre un puerto temporal en una interfaz IPv4 privada y ejecuta [check_link.dart](tool/check_link.dart). Comprueba el rechazo de una huella incorrecta y una clave inválida, la vinculación, tres respuestas de caja, la consulta del ticket, la retirada de unidades y la desconexión. Para probar el enfoque y la lectura óptica usa un teléfono físico.

Prueba también la caja satélite desde `src-tauri` con `cargo test dart_lan -- --ignored`. El cliente de [check_lan.dart](tool/check_lan.dart) enlaza el turno con TLS, cobra la última unidad, repite la misma solicitud y comprueba que un segundo pedido se rechaza. Desde `mobile`, `flutter test --no-pub test/lan_test.dart` cubre la pérdida de confirmación, los cambios de turno, el modo sin internet, la conciliación y el flujo de escaneo y efectivo.
