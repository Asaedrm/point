# Point móvil

Cliente Flutter para Android e iOS. Comparte los recursos del catálogo con Angular. La persistencia de cada instalación es independiente.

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

## Point Wallet

Inicia `bun run start` en la raíz de Point. Con Android conectado por USB, ejecuta `adb reverse tcp:4203 tcp:4203` y deja el cable conectado. El simulador de iOS utiliza el puerto local de la Mac. Para configurar otra dirección durante el desarrollo usa `flutter run --dart-define=POINT_WALLET_URL=http://IP_DE_LA_MAC:4203` en una red privada de prueba que admita HTTP local.

- Abre [Wallet](http://localhost:4203) en la Mac y muestra el QR de Valeria. En **Vender → Venta exprés**, lee el QR personal y después los productos. Pulsa **Quitar** si se equivocaron de cuenta. También puedes usar **Cobrar → Asignar por celular** con **55 1234 5678**.
- Desde **Resumen** o **Vender** abre el icono de QR de Point Wallet. El comprador se registra en su propio dispositivo con un celular ficticio, nombre y PIN de seis dígitos. El código **123456** está reservado a la cuenta de ejemplo. El personal de caja nunca solicita el PIN.
- Los tickets se envían al guardar la venta. Un envío pendiente se reintenta automáticamente mientras Point está abierto. **Lector PC** envía el QR a la caja vinculada y deja intacto el carrito móvil.

Consulta la [guía de Wallet](../README.md#point-wallet) para instalar la PWA y probar dos tiendas.

## Uso en una tienda

En **Vender → Venta exprés** centra un solo código de barras en la cámara. Puedes encender la linterna, tocar para enfocar, pausar la cámara, corregir las cantidades o buscar en **Catálogo**. Se aceptan EAN, UPC y Code 128, entre otros formatos. El teléfono guarda las ventas de demostración sin conexión.

En **Resumen** o **Vender** toca **Lector PC** para escanear el QR de una caja de escritorio. Si el lector de la cámara del sistema reconoce el enlace `point:`, también podrás abrir Point desde ese lector y confirmar la vinculación. Si aparece un aviso de que no hay una aplicación disponible, usa la cámara de **Lector PC**. Las instrucciones y [etiquetas de prueba](../public/codigos.html) están en la [guía de caja](../README.md).

En **Inventario → + Producto**, toca el icono de lectura junto a **Código de barras** para capturar una etiqueta. En venta, desliza el producto a la izquierda para quitarlo o toca **Quitar** para seleccionar varios. En modo lector, **Quitar productos** modifica el ticket de la computadora.

Pulsa **Ticket** justo después del cobro o **Mostrar QR del ticket** desde el historial. El comprador necesita estar en la misma red local. Puede abrir el QR con su cámara normal mientras mantienes la pantalla abierta, durante tres minutos como máximo.

El PDF incluye un QR de cambios y devoluciones. En **Historial → Devolver o cambiar con QR** o en **Venta exprés**, léelo para recuperar la compra. Elige la devolución total o una cantidad por artículo. La cámara del modo **Lector PC** dirige la operación a la caja de escritorio. Consulta el [procedimiento completo](../README.md#cambios-y-devoluciones-con-el-qr-del-comprobante).

En **Cambio**, marca los artículos que trae el comprador y toca **Escanear producto nuevo**. Lee las etiquetas nuevas o búscalas por nombre. Comprueba la diferencia y confirma para obtener el nuevo ticket. Si el teléfono está vinculado como lector, selecciona los artículos en la computadora y usa el teléfono para leer las etiquetas.

### Cobro opcional y cartel impreso

**Confirmar cobro** permite vender sin pedir datos. Al asociar la cuenta por número o QR, la caja indica **Wallet vinculada**. Pulsa **Quitar** para desvincularla u **Omitir** si el número no tiene cuenta. Los tickets de caja y el historial omiten los datos personales. Solo el comprador puede descargar desde Wallet una copia a su nombre.

En **Resumen → Registro en Point Wallet → Imprimir o compartir cartel**, la tienda obtiene un QR reutilizable que abre Wallet en la red local. Reemplaza los carteles nativos de versiones anteriores o cuando cambie la dirección de la demo.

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

El APK de prueba se genera en `mobile/build/app/outputs/flutter-apk/app-debug.apk`.

## Pruebas del lector

`flutter test` simula la cámara, la captura de etiquetas, las invitaciones externas, el control de existencias y el cobro. Para comprobar la conexión TLS entre Flutter y Tauri, ejecuta lo siguiente desde esta carpeta con Dart en el PATH después de `flutter pub get`.

```sh
cd ../src-tauri
cargo test dart_reader -- --ignored
```

La prueba abre un puerto temporal en una interfaz IPv4 privada y ejecuta [check_link.dart](tool/check_link.dart). Comprueba el rechazo de una huella incorrecta y una clave inválida, la vinculación, tres respuestas de caja, la consulta del ticket, la retirada de unidades y la desconexión. Para probar el enfoque y la lectura óptica usa un teléfono físico.
