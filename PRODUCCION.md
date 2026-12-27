# Cobrario · Diagnóstico y plan de producción

**Decisión actual — apto para pruebas integradas con datos ficticios.** Hay una compilación separada para ensayar la operación en efectivo. Siguen pendientes los controles de primera apertura, la validación física y la operación de cobros reales. La web pública está en cobrario.com. Las aplicaciones conectadas usan la [instalación de pruebas](deploy/staging/README.md).

La [guía de acceso y registro](ACCESO.md) explica el alta guiada de negocios, las cuentas de Wallet, la recuperación y la configuración de los proveedores de identidad.

## Estado por componente

| Componente | Resultado de la revisión y cambios locales | Límite pendiente |
| --- | --- | --- |
| Caja web Angular y Tauri | La caja conectada usa Rust, conserva cambios sin conexión y recibe avisos al confirmar operaciones. Mantiene el carrito y la cola local durante la actualización. El perfil de producción separa el almacenamiento y desactiva el acceso a la demo. | Probar el instalador firmado, el lector y la impresora físicos. Las réplicas y las colas locales necesitan una política de cifrado y borrado. |
| App Flutter | Acceso opcional con huella o rostro, bloqueo al pasar a segundo plano, sesión con caducidad y sincronización por sucursal. La versión de distribución exige HTTPS. | Probar sensores reales y el ciclo de vida de la app. Confirmar identificadores y firmar Android e iOS con las identidades de distribución. |
| Admin | El panel conectado exige propietario y muestra los indicadores de sus sucursales. La compilación de producción tiene una entrada propia. | La superadministración de la demo de 4204, las suscripciones y las suspensiones simuladas no administran clientes reales. Definir roles internos antes de habilitar esas funciones. |
| Wallet y tienda | Comprador, historial, puntos, catálogo, pedidos y seguimiento usan la API. Los cambios llegan por WebSocket. En producción el navegador conserva un identificador y el servidor lee la sesión desde una cookie Secure, HttpOnly y SameSite estricta. | Se incorporaron verificación por SMS y correo, recuperación, llaves de acceso y acceso social. Falta probar la entrega y las cuentas externas reales y definir la retención de datos. |
| Rust, SQLite y puente Bun | Sesiones, permisos por negocio y sucursal, auditoría, existencias, pedidos, ventas, historial y respaldos. El proceso privado avisa después de confirmar la escritura. El puente es la entrada pública prevista. | Un solo nodo. Hay límites globales, una cola de escritura y límites de historial. Medir capacidad y configurar alertas, copias externas y restauración. |
| Mercado Pago Point | La caja web y Flutter pueden solicitar una orden de tarjeta completa al vendedor ficticio. El servidor cotiza, verifica la orden y consume una sola aprobación por venta. | Solo terminal virtual. Faltan el dispositivo real, acreditación asíncrona, conciliación, cancelaciones, devoluciones y revisión operativa. |

## Cómo probar sin publicar

Ejecuta desde la raíz con Bun, Node, Rust y las dependencias descritas en [Arranque](README.md#arranque). Usa una base distinta de cualquier instalación existente.

```sh
umask 077
export POINT_API_DB="$(mktemp -d)/point.sqlite"
POINT_MP_TENANT=negocio bun run start:rust
```

Crea el negocio de desarrollo con identificador `negocio` en [Caja](http://localhost:4301). Abre una caja, crea un producto con existencias y publica la tienda. Inicia sesión con el propietario en [Admin](http://localhost:4304). Abre [Wallet](http://localhost:4303) en otro perfil con un teléfono ficticio y vincula su QR a la caja. Prueba una venta y comprueba el ticket, el saldo, los indicadores y la disponibilidad. Para pruebas sin Mercado Pago omite `POINT_MP_TENANT`. Los otros negocios de desarrollo conservan las simulaciones locales.

- Para Flutter conectado ejecuta `bun run mobile:rust`. En Android por USB ejecuta antes `adb reverse tcp:4303 tcp:4303`. Para escritorio usa `bun run desktop:rust` en lugar de levantar dos veces los mismos puertos.
- En un teléfono personal, conserva **Usar huella o rostro** al iniciar sesión con contraseña y confirma el diálogo nativo. Para volver a la app pulsa **Entrar**. Si el sensor falla, usa la contraseña. Un arranque en frío vuelve a consultar al servidor y solo recupera la sucursal si sigue autorizada.
- Cada sesión de personal dura hasta 12 horas. Con el puente y la API actualizados, el dispositivo puede solicitar otra sesión durante 30 días desde su alta. El acceso rápido se elimina al cerrar sesión y se revoca en el servidor al confirmar el cierre, cambiar o recuperar la contraseña o editar la cuenta. Se admiten ocho dispositivos por cuenta. El registro, el acceso social y las versiones anteriores del servidor solo permiten reabrir la sesión protegida vigente.
- La bóveda conserva la sesión y, cuando corresponda, la credencial del dispositivo. Cobrario no guarda la contraseña ni obtiene la huella o la imagen del rostro. La implementación usa Android 11 o posterior con biometría fuerte y Keystore, o Face ID y Touch ID con Keychain en iOS. Consulta las guías de [Android](https://developer.android.com/identity/sign-in/biometric-auth) y [Apple](https://developer.apple.com/documentation/localauthentication/accessing-keychain-items-with-face-id-or-touch-id).
- El WebSocket de `/api/pos/live` valida origen, sesión y ámbito. Los mensajes `ready` y `changed` indican al cliente cuándo consultar la API. Un usuario de Wallet ve cambios de su cuenta y la tienda solo observa el catálogo público y el pedido seleccionado. El cliente recupera el estado al reconectar y conserva consultas periódicas de respaldo. Durante un corte se deben resolver conflictos antes de descartar operaciones.

### Mercado Pago en México

Se crearon el vendedor de prueba **Point México** y su aplicación **Point MX Sandbox**. La credencial de prueba inicial devolvió HTTP 403. El adaptador usa exclusivamente la credencial del vendedor ficticio en `.tools/mp-seller-token`, con permisos 0600. La inicial quedó en `.tools/mp-test-token` con los mismos permisos. Ambas están fuera de Git y del contexto de Docker. No copiar estas claves a un frontend, imagen ni canal de CI.

La integración usa la [terminal virtual oficial](https://www.mercadopago.com.mx/developers/es/docs/mp-point/integration-test) y el [flujo de órdenes de Cobrario](https://www.mercadopago.com.mx/developers/es/docs/mp-point/payment-processing). En desarrollo **Tarjeta** simula la acreditación y consulta el resultado al proveedor. La referencia vincula negocio, sucursal, usuario, intento, importe y líneas. Rust comprueba el total y guarda la aprobación. Al confirmar la venta, marca esa aprobación como usada dentro de la misma transacción. Si se pierde la respuesta, reintenta con el mismo identificador. No conviertas una devolución local en prueba de un reembolso bancario.

`bun run test:mp` genera una nueva orden ficticia de $24 MXN en el proveedor y usa una base local temporal. Es una prueba explícita, excluida de CI. La prueba completa confirmó un solo ticket tras reintentar y rechazó aplicar la misma orden a otra venta. El modo de producción bloquea esta ruta y solo acepta efectivo.

## Compilación cerrada y alta inicial

1. Ejecuta `bun run build:release` y `bun run test:release`. Se producen `dist/release/{point,wallet,admin}/browser` y `backend/target/release/point-api`. La prueba usa una base temporal propia. El flujo local de GitHub Actions requiere ejecución manual con `publish_demo` para enviar el webhook de las demos anteriores. No hay publicación de esta compilación.
2. Define `POINT_API_DB` con una ruta absoluta privada fuera de los archivos web. Usa una base nueva, un directorio con permisos 0700 y la zona horaria contable elegida. Desactiva las variables de demo y sandbox. Con el servicio detenido, entrega a `bun run provision:release` por entrada estándar un JSON con `tenant`, `login`, `name`, `branchName` y `password` desde un gestor de secretos. La contraseña requiere al menos 15 caracteres. El alta privada cierra la sesión inicial. El registro público solo se activa con SMS y correo configurados. Ejecuta `bun run check:identity` antes de habilitarlo.
3. `bun run serve:release` escucha solo en loopback. El perfil compilado presupone un proxy HTTPS con los cuatro nombres de la tabla. No apuntar los clientes a los dominios actuales hasta aprobar el cambio. El ensayo local con solicitudes directas no acredita TLS ni DNS.
4. Para empaquetar escritorio se preparó `src-tauri/tauri.release.conf.json`. En Flutter usa `--dart-define=POINT_POS_URL=https://api.cobrario.com` únicamente cuando el origen esté validado. Android ya no firma la distribución con la clave de depuración. Falta configurar la firma externa.

| Origen previsto | Destino local | Requisito del proxy |
| --- | --- | --- |
| `caja.cobrario.com` | 127.0.0.1:4301 | Caja y recursos estáticos |
| `wallet.cobrario.com` | 127.0.0.1:4303 | Wallet y tienda. Solo archivos estáticos |
| `api.cobrario.com` | 127.0.0.1:4303 | API de Caja y Wallet y WebSocket. Conservar Origin, cookies y Upgrade. Excluir la API de caché |
| `admin.cobrario.com` | 127.0.0.1:4304 | Panel del propietario. Solo archivos estáticos |

El prefijo `/mock/` se conserva por compatibilidad con Wallet. En esta compilación apunta a Rust y bloquea las operaciones de demostración. Mantener privados el puerto dinámico de Rust, la credencial efímera, `/health`, `/metrics`, las copias y la base SQLite. No publicar el directorio del repositorio.

## Orden de trabajo y criterios de salida

| Prioridad | Trabajo pendiente | Evidencia requerida |
| --- | --- | --- |
| P0 · Seguridad y datos | Validar la entrega por SMS y correo, la recuperación y los accesos de Google y Apple con los proveedores reales. Definir MFA para propietarios, límites por origen y cuenta, retención, borrado y protección de réplicas, respaldos y registros. | Revocar un dispositivo, probar dos negocios aislados y comprobar que una cuenta sin verificar no puede reclamar tickets ajenos. Revisar permisos, secretos y registros de acceso. |
| P0 · Operación | Preparar entorno aislado con certificados, proxy HTTPS/WSS, supervisión del proceso y alertas de saturación, disco, errores y colas. Fijar objetivos de recuperación y capacidad por tienda. | Probar el pico previsto con interrupción y reconexión. El puente admite hasta 256 sockets por proceso. Verificar folios, importes y stock tras restaurar una copia externa cifrada. |
| P0 · Dispositivos | Probar huella y rostro en hardware compatible, cancelación, bloqueo, cambio de biometría, sesión expirada, pérdida de red y cambio de usuario. Validar firma, permisos, impresión y lector en equipos de destino. | Aceptación en un iPhone y equipos Android compatibles. Ningún acceso con sesión vencida, ni pérdida de operaciones pendientes al reabrir. |
| P0 · Antes de cobrar con tarjeta | Implementar un adaptador de producción independiente con credenciales por comercio, asociación de terminal, eventos autenticados, consulta del estado final, persistencia de intentos, conciliación y reembolsos. | Ensayar rechazo, timeout, evento duplicado o fuera de orden, cambio de precio, pago acreditado con caja desconectada y devolución parcial. Una orden acreditada debe producir una sola venta conciliable o quedar pendiente de resolución. |
| P1 · Alcance comercial | Decidir si se requieren CFDI con timbrado, mensajería de WhatsApp, SPEI, NFC, superadministración y reportes completos. Mantener los simuladores fuera de los flujos reales. | Cada integración habilitada debe contar con proveedor, errores recuperables y validación de negocio. Si es requisito de primera apertura, resolver antes del piloto. |
| P1 · Crecimiento | Evaluar una base compartida y distribución de eventos antes de agregar procesos independientes. | La misma venta debe actualizar clientes conectados a nodos distintos sin duplicados ni acceso entre negocios. |

**Ensayo de reversión.** Detener nuevas ventas, sincronizar los dispositivos y conservar los pendientes sin descartarlos. Registrar la versión de los binarios y crear una [instantánea verificada](backend/README.md) antes del cambio. Si falla, aislar el servicio, conservar también la base posterior y volver a la versión compatible. Restaurar sobre otra ruta solo después de comparar y conciliar operaciones posteriores al respaldo. Revalidar accesos, ventas, inventario, saldos y pedidos antes de reabrir.

## Verificación local

- `bun test tests` y `bun run test:backend` cubren lógica, permisos, sesiones, reintentos, respaldo y recuperación. `bun run test:release` comprueba cookies, permisos de Admin, restricción a efectivo y cierre del WebSocket al salir.
- Con `start:rust` y una base desechable, `bun run test:backend:browser` y `bun run test:live` ejecutan Chrome. Tres mediciones locales de cuatro vistas registraron 120 ms, 94 ms y 51 ms entre la venta y las actualizaciones. Son observaciones de desarrollo, sin garantía de latencia en producción.
- En `mobile`, ejecuta `flutter analyze --no-pub`, `flutter test --no-pub` y, con el servidor temporal activo, `flutter test --no-pub --dart-define=POINT_POS_E2E=true test/pos_live_test.dart`. Las pruebas automatizadas del canal biométrico usan respuestas simuladas.
- Android se compiló en depuración e iOS para simulador. En Tauri pasaron dos pruebas y quedó sin ejecutar la del lector que requiere Dart y una IPv4 privada. Falta validar los instaladores finales.
