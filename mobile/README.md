# Cobrario móvil

Cliente Flutter para Android e iOS. En desarrollo, sin `POINT_POS_URL` abre la demostración con catálogo y perfiles locales. Para operar sobre los datos de Rust usa el modo conectado.

## Apariencia

En teléfono y tablet, abre **Más** y pulsa la luna junto a **Mi negocio** para usar el tema oscuro. El sol vuelve al tema claro. En modo conectado también puedes hacerlo antes de entrar. La preferencia se guarda en este dispositivo.

## Caja e inventario con Rust

### Pruebas con el VPS

Ejecuta `bun run mobile:staging` desde la raíz. La app instalada usa `https://api.cobrario.com` por Wi-Fi o datos móviles. Puedes desconectar el cable y apagar la Mac. El negocio `point-staging` aparece precargado. Usa únicamente [cuentas y datos de prueba](../deploy/staging/README.md). Tras cambiar de servidor, inicia sesión con la contraseña del nuevo entorno antes de activar la biometría.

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
4. Registra una venta en **Vender**. Para devolver productos como cajero, solicita autorización en **Historial**. El propietario actualiza la misma sucursal y decide desde **Más → Modo propietario**. Actualiza la caja original para recoger la aprobación.
5. El WebSocket avisa de cambios de otras cajas. La flecha circular también permite actualizar manualmente. Pausa o termina el carrito y desvincula la Wallet antes de reemplazar los datos. Usa el icono de salida para cerrar sesión.

### Acceso, registro y recuperación

Cuando Cobrario valida el usuario y la contraseña, el gestor de contraseñas del dispositivo puede ofrecer guardarlos. Acepta para poder autocompletar ambos campos al volver. Cobrario no guarda la contraseña en sus preferencias.

El acceso de la caja conectada conserva su propia pantalla. **Registrar un negocio** abre una página con tres pasos. Elige el identificador del negocio y la primera sucursal, escribe los datos de la persona propietaria y confirma la contraseña con los dos códigos de verificación. Esta ruta crea un negocio independiente. El propietario da de alta a sus empleados desde **Equipo y permisos**.

- **Verificar correo y celular** vincula ambos datos por primera vez a una cuenta existente. Necesitas la contraseña actual, el código del correo y el del SMS.
- **Olvidé mi contraseña** pide el identificador del negocio, el usuario y los dos contactos verificados. Usa los códigos de seis dígitos antes de que pasen diez minutos. Tras cambiar la contraseña, vuelve a entrar. Se invalidan las sesiones anteriores.
- **Continuar con Google** o **Continuar con Apple** abre el navegador del sistema para autorizar la cuenta con el correo verificado. Vuelve a Cobrario y escribe el código de ocho dígitos antes de que pasen dos minutos. La app solo admite los dominios HTTPS de esos proveedores. Las credenciales de integración se configuran en el servidor.
- El servidor comunica qué opciones están habilitadas. En HTTPS el registro público requiere la verificación de ambos canales. El modo local sin verificación permite el registro de desarrollo solo en loopback. Si falla la carga de opciones puedes reintentar sin perder el acceso por contraseña o biometría.

Para probar el registro verificado sin enviar correos ni SMS reales, inicia el servidor con una base desechable desde la raíz del repositorio.

```sh
umask 077
POINT_API_DB="$(mktemp -d)/point.sqlite" POINT_IDENTITY_LOCAL=1 bun run start:rust
```

Los códigos locales se escriben en `.tools/identity-codes.jsonl` en la raíz. Usa únicamente datos ficticios. En otra terminal, desde `mobile`, ejecuta `flutter test --no-pub --dart-define=POINT_IDENTITY_E2E=true test/identity_live_test.dart` para verificar el alta, el rechazo de códigos reutilizados, el cierre y el siguiente inicio de sesión. Para probar las pantallas sin red, ejecuta `flutter test --no-pub test/access_pages_test.dart`.

### Acceso biométrico

En un equipo personal con sensores configurados, marca **Usar huella o rostro** al iniciar sesión. Puedes volver a entrar con la sesión protegida durante su vigencia. El sistema verifica la biometría al regresar del segundo plano. Cerrar sesión elimina ese acceso. Consulta [compatibilidad y pruebas](../PRODUCCION.md). La compilación de distribución requiere un origen HTTPS.

### Operación sin red

Durante una sesión válida, la aplicación registra los cambios en el dispositivo. Guarda la vista local, las operaciones en orden, sus identificadores de reintento y las correspondencias con los ID del servidor bajo una clave por origen, negocio, usuario, rol y sucursal. Una venta, cambio o liquidación conserva su referencia QR al sincronizar. Los folios numéricos locales son provisionales hasta actualizar. Las acciones dependientes esperan la confirmación de las anteriores. La barra superior muestra los pendientes y los errores. Tócala para consultar el detalle.

Ante un corte de red, la aplicación reintenta los envíos cada 30 segundos con la caja abierta en la aplicación o al pulsar **Actualizar y reintentar**. Tras reiniciar es necesario entrar en línea con la misma cuenta, rol y sucursal. Sin biometría, la sesión permanece en memoria. El servidor determina su vencimiento en todos los casos. Sin conexión, los cambios remotos de permisos se detectan al reconectar. Al salir se conservan los cambios pendientes, pero un carrito en curso requiere pausa para conservarse.

Un rechazo de validación o conflicto detiene los envíos siguientes. Revisa los movimientos y corrige la causa antes de reintentar. **Resolver conflicto → Descartar pendientes** solicita confirmación y recupera los datos del servidor antes de sustituir todo el trabajo local pendiente. Comprueba primero los cobros y entregas que necesites registrar de nuevo. Esta opción no revierte movimientos ya aceptados por el servidor.

El almacenamiento local usa las preferencias privadas de la aplicación, sin cifrado adicional ni garantías de recuperación tras daños del dispositivo. En Android se deshabilitó la copia de seguridad automática de la aplicación con `android:allowBackup="false"`. Protege el acceso al teléfono y confirma la sincronización antes de borrar datos o cambiar cuentas y roles. El historial reciente del servidor tiene límites de tamaño y cantidad. Si aparece **totales parciales**, los paneles y las recomendaciones del teléfono solo reflejan los documentos recibidos. La emisión de facturas es una simulación sin timbrado y registrar un medio de pago electrónico no realiza un cargo bancario. La consulta de Wallet, el canje y la publicación del enlace de tienda requieren conexión.

### Verificación

Desde `mobile`, `flutter test --no-pub test/pos_test.dart` cubre aislamiento de roles, una respuesta perdida tras una venta, reinicio, conflicto y navegación. Con un servidor temporal en el puerto 4303, `flutter test --no-pub --dart-define=POINT_POS_E2E=true test/pos_live_test.dart` crea un negocio de prueba con dos sucursales y ejercita la API de Rust. Ejecuta esta última prueba solo en una base de desarrollo, pues conserva sus datos.

Las siguientes secciones describen las funciones de la demostración local.

## Tablets

La misma app adapta la caja al espacio disponible en Android y iPad. Con al menos 600 píxeles lógicos en el lado corto, **Vender** mantiene el ticket y **Cobrar** a la derecha. A la izquierda puedes alternar entre **Venta exprés** y **Catálogo**. La lista de productos del ticket se desplaza por separado. Cambiar de orientación conserva la venta.

En ventanas anchas, **Resumen** y **Más** agrupan los paneles en columnas. En **Inventario** e **Historial**, los controles se colocan junto al buscador si hay espacio. Para verificar las rotaciones, el teclado y los tickets largos, ejecuta `flutter test test/tablet_test.dart` desde `mobile`.

## Fase 5

**Vender** ocupa el centro de la barra inferior para todos los perfiles y muestra cuántas unidades quedan en el ticket al cambiar de sección. Abre **Catálogo** para marcar favoritos con la estrella. En venta exprés puedes **Cotizar** desde el ticket. En el catálogo del teléfono, abre primero el detalle del ticket. En tablet puedes cotizar directamente. Consulta el PDF y recupera los productos desde **Más → Cotizaciones**. Para repetir una compra, elige **Historial → Ticket → Repetir venta**.

En **Inventario** abre las herramientas de la barra superior. También puedes entrar por **Más**. **Conteo físico → Escanear** usa la cámara y guarda un borrador por sucursal. **Etiquetas de barras** permite elegir copias y abrir el PDF para imprimir o compartir. Consulta el [recorrido de la fase 5](../README.md#fase-5--caja-e-inventario).

## Fase 4

Abre **Más** con el perfil de propietario. En **Tienda en línea** selecciona los productos y comparte el QR del catálogo. En **Pedidos** puedes simular un mensaje de WhatsApp o pulsar **Traer pedidos** para recibir las solicitudes de otro navegador. Confirma el efectivo al entregar.

En **Garantías → Productos** elige la cobertura antes de vender. En **Ticket** escanea el QR del comprobante o busca el folio. Para probar los puntos, vincula una venta de $100 a la Wallet de prueba y abre **Recompensas**. El cobro exprés también funciona sin Wallet.

En **Planificación** encontrarás **Reabastecimiento** y **Asistente de negocio**. Las recomendaciones se calculan en el teléfono. Consulta el [recorrido completo](../README.md#fase-4--ventas-y-fidelización) para probar cada módulo con datos ficticios.

## Fase 3

En **Más** puedes cambiar de operador, revisar **Modo propietario**, configurar **Equipo y permisos** y consultar **Auditoría**. El menú se adapta a cada perfil. Para probar las autorizaciones usa a Sofía Cruz en caja y a Ana Martínez para aprobar en el mismo teléfono. Son perfiles locales de demostración.

**Vender → Cobrar → Apartar** registra un anticipo en efectivo. Usa **Más → Apartados** para abonar, entregar o cancelar. El cobro ordinario conserva el atajo de efectivo exacto. En **Más** también están las promociones por cantidad, el control de lotes y mermas y las facturas de prueba sin validez fiscal. Consulta el [recorrido de la fase 3](../README.md#fase-3--control-de-la-tienda).

## Fase 2

**Vender → Cobrar** mantiene el efectivo exacto en dos toques después de escanear. Tarjeta abre una terminal simulada de Mercado Pago Point. SPEI permite confirmar un depósito ficticio y NFC simula una tarjeta sin contacto. En **Mixto**, escribe una parte y usa **Resto** para completar el importe con otro medio. Elige **Pausar** si necesitas atender otra venta antes de terminar. Los folios en pausa se guardan en el teléfono por sucursal.

En **Más** encontrarás **Compras y proveedores**, **Gastos y rentabilidad** y **Conciliación de pagos**. Las instrucciones de la [prueba completa](../README.md#fase-2--operación-comercial) incluyen ejemplos y criterios para los reembolsos. Todos los cobros son simulados.

## Cobrario Wallet

Inicia `bun run start` en la raíz de Cobrario. Con Android conectado por USB, ejecuta `adb reverse tcp:4203 tcp:4203` y deja el cable conectado. El simulador de iOS utiliza el puerto local de la Mac. Para configurar otra dirección durante el desarrollo usa `flutter run --dart-define=POINT_WALLET_URL=http://IP_DE_LA_MAC:4203` en una red privada de prueba que admita HTTP local.

- Abre [Wallet](http://localhost:4203) en la Mac y muestra el QR de Valeria. En **Vender → Venta exprés**, lee el QR personal y después los productos. Pulsa **Quitar** si se equivocaron de cuenta. También puedes usar **Cobrar → Asignar por celular** con **55 1234 5678**.
- Desde **Resumen** o **Vender** abre el icono de QR de Cobrario Wallet. El comprador se registra en su propio dispositivo con un celular ficticio, nombre y PIN de seis dígitos. El código **123456** está reservado a la cuenta de ejemplo. El personal de caja nunca solicita el PIN.
- Los tickets se envían al guardar la venta. Un envío pendiente se reintenta automáticamente mientras Cobrario está abierto. **Lector PC** envía el QR a la caja vinculada y deja intacto el carrito móvil.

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

En **Resumen** o **Vender** toca **Lector PC** para escanear el QR de una caja de escritorio. Si el lector de la cámara del sistema reconoce el enlace `point:`, también podrás abrir Cobrario desde ese lector y confirmar la vinculación. Si aparece un aviso de que no hay una aplicación disponible, usa la cámara de **Lector PC**. Las instrucciones y [etiquetas de prueba](../public/codigos.html) están en la [guía de caja](../README.md).

En **Inventario → + Producto**, toca el icono de lectura junto a **Código de barras** para capturar una etiqueta. En venta, desliza el producto a la izquierda para quitarlo o toca **Quitar** para seleccionar varios. En modo lector, **Quitar productos** modifica el ticket de la computadora.

Pulsa **Ticket** justo después del cobro o **Mostrar QR del ticket** desde el historial. El comprador necesita estar en la misma red local. Puede abrir el QR con su cámara normal mientras mantienes la pantalla abierta, durante tres minutos como máximo.

El PDF incluye un QR de cambios y devoluciones. En **Historial → Devolver o cambiar con QR** o en **Venta exprés**, léelo para recuperar la compra. Elige la devolución total o una cantidad por artículo. La cámara del modo **Lector PC** dirige la operación a la caja de escritorio. Consulta el [procedimiento completo](../README.md#cambios-y-devoluciones-con-el-qr-del-comprobante).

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
