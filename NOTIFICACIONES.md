# Avisos de Caja en staging

Para el titular de la plataforma, consulta [Cobrario Admin móvil](admin_mobile/README.md). Su bandeja y sus avisos de bloqueos de soporte tienen inscripción y límites propios.

**Resultado del piloto.** La Veracruzana, con Plus vigente, recibió un aviso real de Firebase Cloud Messaging en una sesión temporal de Chrome. El segundo ensayo confirmó la notificación en 1 167 ms. El pedido se canceló, las existencias volvieron a 34 unidades y se retiró la inscripción temporal de avisos. Queda pendiente comprobar la entrega en Android físico y en iOS con APNs.

## Quién recibe avisos

El propietario abre **Ajustes → Planes y suscripción → Avisos del negocio**, elige el dispositivo y acepta el permiso del sistema. La inscripción incluye las sucursales del negocio y dura hasta el cierre o vencimiento de la sesión, con un máximo de 12 horas. Al volver a iniciar sesión hay que activarla de nuevo.

En web, Caja carga el SDK al solicitar el alta. En Android, la app comprueba el permiso de notificaciones y el proyecto configurado. En escritorio, Tauri dirige al navegador compatible. Los compradores, cajeros y encargados quedan fuera de esta inscripción. Los mensajes son operativos. La comparación de planes aparece en Caja.

## Cupo y suscripción

El contador mensual UTC pertenece al negocio. Se comparte entre sucursales y dispositivos, incluidos web y Android. Cada envío a una instalación consume una unidad al primer intento, aunque el proveedor falle. Un mismo evento enviado a Chrome y a un teléfono consume dos unidades. Los reintentos de cada entrega conservan su unidad.

| Plan mensual por negocio | Cupo mensual compartido | Tipos de aviso admitidos por el servidor |
| --- | ---: | --- |
| Esencial · gratis | 300 | Pedido recibido |
| Pro · $79 MXN | 3 000 | Pedido recibido y cruce del mínimo de existencias |
| Plus · $149 MXN | 12 000 | Pedido recibido, cruce del mínimo, corte de caja y devolución |

**Solo Plus permite publicar el catálogo y recibir pedidos nuevos en línea.** El permiso de aviso de pedido en Esencial y Pro se aplica a eventos admitidos por el servidor. No habilita la tienda. Un pedido existente conserva su seguimiento aunque el negocio cambie de plan. El cruce del mínimo se genera cuando un producto activo pasa de estar por encima del mínimo a estar en el mínimo o por debajo.

Si se solicita la baja de Plus o un cambio a Pro, sigue vigente Plus hasta la fecha contratada. El servidor vuelve a consultar la sesión, el rol y el plan efectivo al procesar cada lote. Al cambiar el plan se conserva el consumo del mes. Si supera el nuevo límite se detienen los primeros intentos hasta que haya cupo. Los 30 días de gracia del subdominio no amplían los beneficios de Plus.

Las suscripciones y los cupones del piloto se simulan y carecen de renovación automática. Con el modo de prueba desactivado, la implementación actual devuelve Esencial. Antes de comercializar los planes se debe conectar la verificación de derechos de producción. Véanse [membresías](backend/src/membership.rs), [eventos](backend/src/push.sql) y [consumo y reintentos](backend/src/push.rs).

## Configuración y privacidad

1. Usar un proyecto Firebase independiente para staging. El emisor en Bun usa OAuth con el alcance `firebase.messaging`. Limitar su cuenta al permiso de envío necesario. Consultar [permisos de Firebase](https://docs.cloud.google.com/iam/docs/roles-permissions/firebasecloudmessaging) y [autorización del emisor](https://firebase.google.com/docs/cloud-messaging/send/v1-api).
2. En el [perfil alojado](scripts/staging-profile.ts), el archivo privado `/data/pilot/providers.json` aporta `POINT_FCM_SERVICE_ACCOUNT`, `POINT_FCM_WEB` y `POINT_FCM_ANDROID`. El [emisor](scripts/fcm.ts) admite como alternativa `POINT_FCM_SERVICE_FILE`, archivo regular de hasta 32 KiB sin permisos de grupo ni de otros. Usar una sola fuente para la credencial. Mantenerla fuera de las aplicaciones, imágenes, capturas, repositorio y registros.
3. Cargar únicamente los identificadores públicos de cada aplicación del mismo proyecto. Al compilar Android, pasar también `POINT_FCM_ANDROID` a [Gradle](mobile/android/app/build.gradle.kts) para que el proceso nativo disponga de la configuración antes del arranque de Dart.
4. Verificar con una sesión de propietario que `GET /api/pos/push` devuelve el plan, tipos de evento, consumo, límite, estado y configuración pública del cliente correspondiente. Sin emisor o sin configuración de la plataforma, el alta queda deshabilitada. La mezcla de proyectos se rechaza.

| Plataforma | Datos públicos | Alcance de la validación |
| --- | --- | --- |
| Web | `projectId`, `apiKey`, `appId`, `messagingSenderId`, `vapidKey` | Usar la clave VAPID pública. Se confirmó recepción real por HTTPS en Chrome con `/firebase-messaging-sw.js`. |
| Android | Los cuatro primeros campos | Identificador de desarrollo `com.point.point`. La validación HTTP del mensaje y las pruebas de permisos con un dispositivo simulado dejan pendiente su recepción en hardware con Google Play Services. |
| iOS | Los cuatro primeros campos en `POINT_FCM_IOS` | El emisor admite iOS. Quedan pendientes la configuración del perfil alojado, el identificador definitivo, firma, capacidad de notificaciones, APNs y un dispositivo físico. |

El SDK comunica el identificador de instalación por `onRegistered`. Caja envía `fid` y `platform` a `POST /api/pos/push/enable`. Una instalación activa de otra cuenta produce un conflicto. Se puede reemplazar una inscripción del mismo propietario. La rotación automática durante la sesión aún requiere validación. Véanse [cliente web](src/app/push.ts), [cliente móvil](mobile/lib/push.dart) y [contrato de mensajes de Firebase](https://firebase.google.com/docs/reference/fcm/rest/v1/projects.messages).

El mensaje incluye un texto fijo, el tipo de evento y el identificador de entrega. Excluye importes, productos, nombres, datos del comprador y enlaces externos. El identificador de instalación permanece en la base privada. La copia de seguridad depurada excluye dispositivos y trabajos pendientes.

## Reintentos, baja y soporte

- La cola admite hasta 100 trabajos por sesión. Procesa lotes de hasta 12 y descarta los trabajos de más de 30 minutos. Hay hasta cuatro intentos, con esperas de 60, 120 y 240 segundos ampliables por `Retry-After`. La vigencia del mensaje en Firebase es de cinco minutos.
- Un aumento del contador acredita el inicio del envío. Para confirmar recepción, comprobar el evento en el dispositivo y la notificación visible. Un fallo del proveedor no interrumpe una venta.
- Para dar de baja una instalación, Caja revoca primero la inscripción mediante `POST /api/pos/push/disable`. El cierre de sesión retira los trabajos en cola. Un mensaje ya aceptado por el proveedor puede llegar durante su vigencia. Una respuesta `UNREGISTERED` elimina la inscripción afectada si sigue siendo la misma.
- Ante una incidencia, revisar primero el plan vigente, el cupo, la sucursal, el estado de la tienda, la sesión, el permiso local y el proyecto Firebase. En [Soporte](admin/SOPORTE.md), registrar plataforma, hora UTC, tipo de aviso y resultado observado. Evitar datos personales, identificadores de instalación, cookies, claves y códigos de acceso. Comprobar primero si el pedido ya existe antes de repetir una operación.

## Evidencia del piloto

**Staging alojado.** El primer ensayo de esta revisión no confirmó la entrega dentro de la espera inicial. Se incorporaron ocho segundos para propagar el alta y una ventana de observación de hasta 100 segundos para incluir el primer reintento automático, previsto a los 60 segundos. La segunda ejecución observó un evento `push`, una notificación correspondiente en Chrome y un incremento de una unidad del cupo. Los 1 167 ms se midieron desde el envío del pedido hasta la comprobación en el navegador. La medición no incluye la preparación del registro ni demuestra que Firebase necesitara un reintento en esa segunda ejecución.

El [ensayo alojado](deploy/staging/test-push-pilot.ts) requiere verificar previamente que el comercio tenga cero dispositivos y cero avisos pendientes. Usa el subdominio de La Veracruzana y un único destinatario temporal autorizado. Al terminar se canceló únicamente el pedido de la prueba, se verificaron las 34 unidades originales y se retiró la inscripción en Caja y Firebase. Es una medición puntual. Papel y Tinta conserva su alias HTTPS con Esencial y su tienda está cerrada a nuevos pedidos.

**Entorno local con proveedor real.** En un ensayo anterior con Chrome 159, una base desechable, HTTPS local y Firebase de staging se confirmó otra entrega a los 1 216 ms, con sondeo cada 400 ms. El [ensayo de destinatario efímero](scripts/test-fcm-staging.ts) hace un envío externo y queda separado de las pruebas aisladas.

## Repetición aislada

Con las dependencias instaladas, Chrome y OpenSSL disponibles, ejecutar desde la raíz en una copia de trabajo de pruebas. La compilación de staging regenera los artefactos locales. El candidato de `scripts/serve-candidate.ts` descarta las variables de Firebase.

```sh
cargo test --locked --manifest-path backend/Cargo.toml push::
bun --no-env-file test tests/fcm.test.ts
cargo build --release --locked --manifest-path backend/Cargo.toml
bun --no-env-file scripts/release.ts --staging
bun --no-env-file scripts/test-shops.ts --push
(cd mobile && flutter test test/push_test.dart test/inventory_test.dart)
```

Las pruebas cubren aislamiento, respaldo, límites, cambio de plan y mes, reintentos, revocación y OAuth con claves efímeras. La integración usa SQLite y HTTPS locales, Chrome y transporte Firebase simulado. Comprueba permiso denegado y aceptado, alta, pedido, escaneo, venta, consumo y baja. Flutter verifica permisos con un cliente simulado.

**Antes de producción**, comprobar en cada plataforma la recepción con la app abierta, en segundo plano y cerrada, con permiso denegado, tras desconexión, cambio de cuenta y baja. Verificar la privacidad en pantalla bloqueada, el cruce único del mínimo y la exclusión de eventos fuera del plan.
