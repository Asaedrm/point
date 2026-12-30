# Cobrario · Preparación para producción

**Estado del candidato.** Hay una compilación para ensayar con comercios ficticios y pruebas realizadas con Brevo, Firebase y Mercado Pago en entornos controlados. El piloto está desplegado y comprobado por HTTPS en [staging](deploy/staging/README.md). El uso con dinero o clientes reales sigue bloqueado. Las cuentas de Google Play y Apple son parte de la distribución. También quedan pendientes controles operativos, firma, pruebas en hardware y la integración de pagos reales.

Consulta el [informe actual de Plus](INFORME-PLUS-STAGING.md), el [plan por etapas](ROAD-TO-PRODUCTION.md), el [procedimiento de staging](deploy/staging/README.md) y las [instrucciones para iniciar el candidato local](admin/SOPORTE.md#candidato-local). Usa datos ficticios y destinatarios de prueba autorizados.

## Qué se ha comprobado y qué falta

| Área | Evidencia disponible | Antes de abrir el piloto |
| --- | --- | --- |
| [Registro y acceso](ACCESO.md) | Se confirmó un correo de Brevo en un buzón controlado. Hay pruebas locales de alta por correo, permisos de ubicación, contraseña, TOTP y revocación. | Repetir alta y recuperación desde el servidor de destino. Comprobar cuentas antiguas, pérdida del autenticador y retención de contactos. Probar los proveedores sociales y los SMS de Wallet si se van a ofrecer. |
| Caja web, Tauri y Flutter | API Rust por negocio y sucursal, venta, inventario, devoluciones, sincronización, cola local y reconexión. Los [ensayos de rendimiento](RENDIMIENTO-CAJA.md) incluyen teléfono, tablet y escritorio en Chrome. | Probar los instaladores firmados, consumo de memoria, red móvil, sensor biométrico, cámara, lector e impresora físicos. Repetir la carga de catálogos pequeños en teléfonos de gama baja. |
| [Tienda por sucursal](deploy/staging/SHOPS.md) | Solo Plus ofrece tienda pública y pedidos nuevos. En staging se probaron dos alias HTTPS, uno abierto y otro pausado, WSS, informes por sucursal y periodo, reserva y validación de códigos al recoger. | Antes de abrir más alias verificar cobertura DNS y de certificados. Repetir bajo carga las pruebas de aislamiento, caducidad, última unidad y reconexión. Comprobar que las coordenadas privadas quedan fuera del catálogo. |
| [Superadministración](admin/SOPORTE.md) | Admin está reservado al titular. Requiere un autenticador y reúne resumen global, tiendas y casos de comercio y Wallet. El propietario consulta **Mi negocio** en la aplicación comercial. | Verificar la separación en el entorno de destino, probar la instalación en cada sistema y ensayar pérdida del autenticador, retención de conversaciones y recuperación de usuarios bloqueados. |
| [Notificaciones por plan](NOTIFICACIONES.md) | Un pedido en una base desechable llegó por Firebase real a un perfil temporal de Chrome. Se verificaron evento, notificación y baja. Android obtuvo validación de mensaje mediante `validate_only`. | Desde el VPS se comprobó el aviso en Chrome y la cancelación del pedido. Confirmar recepción en Android físico e iOS con APNs en primer y segundo plano, permiso denegado, cambio de cuenta y caducidad de sesión. |
| Mercado Pago Point México | El vendedor de prueba y la terminal virtual permitieron ensayar acreditación, rechazo por saldo insuficiente, cancelación, estado `action_required` y reembolso simulado. Se recuperó la orden tras reiniciar la API local y tras cambiar de sesión en el VPS. | Credenciales por comercio, terminal física, recepción de eventos firmados en la aplicación correcta, conciliación y gestión de devoluciones reales. |
| API y datos | Rust, SQLite, puente de Bun, sesiones, permisos, auditoría y copia con exclusión de sesiones y destinos push. Un nodo, proxy identificado, prueba de carga aislada, comprobación de salud, copia cifrada diaria y restauración en Mac. | Réplica externa automática, restauración en servidor limpio, objetivos de recuperación, prueba de carga sostenida con WSS, alertas externas y custodia de llaves. |

## Entornos

| Entorno | Cómo reconocerlo | Uso |
| --- | --- | --- |
| Demostraciones | Puertos 4200, 4203 y 4204 | Catálogos y sesiones ficticias. El portal de 4204 simula la administración. |
| Desarrollo conectado | `bun run start:rust` en 4301, 4303 y 4304 | API local, alta directa de desarrollo y datos persistentes si se reutiliza la base. [Probar el alta guiada](ACCESO.md#probar-sin-enviar-mensajes) requiere iniciar el servidor con verificación local. |
| Candidato local | `bun --no-env-file scripts/serve-candidate.ts` en 127.0.0.1, puertos 4601 a 4604 | Artefactos de staging y datos privados de prueba. La Veracruzana y Papel y Tinta tienen inventarios y pedidos propios. El lanzador normal mantiene aislados los proveedores. Brevo se puede habilitar con lista de buzones autorizados. |
| Staging remoto | Dominios de la tabla siguiente y `/readyz` con entorno `staging` | Imagen aislada. Puede usar perfiles de prueba para operador, autenticador, correo, avisos, dominios y terminal virtual. Verificar el perfil, los archivos publicados y el comportamiento en cada despliegue. |
| Distribución | `bun run build:release` y `bun run serve:release` | Arranque privado con proxy HTTPS. Admite efectivo, fiado por sucursal y [registro manual de pagos externos](COBRO.md) verificados en el banco o la terminal del comercio. Se excluyen las activaciones simuladas de planes, los datos de demostración y la terminal de prueba. |

El [perfil privado del servidor de staging](scripts/staging-profile.ts) admite una cuenta de operador y parámetros de proveedores propios del entorno. Al habilitar Brevo se exige la lista de destinatarios de prueba. El servidor de staging excluye Twilio y los proveedores sociales. Las cuentas de comprador provisionadas permiten probar Wallet. El cobro de membresías reales requiere completar y validar el sistema de suscripciones de producción.

## Dominios y proxy

El dominio configurado es `cobrario.com`. La tabla recoge los destinos de staging y las rutas del perfil local de distribución. Antes de cambiar el tráfico, comprueba certificados, orígenes permitidos, cookies, redirecciones y versión desplegada. Separa staging y producción mediante dominios, bases, proyectos de mensajería, cuentas de proveedor y credenciales propios. Si cambian los orígenes, actualiza también los clientes, las políticas de seguridad y los retornos de acceso social.

| Origen | Servicio en la imagen de staging | Destino local con `serve:release` |
| --- | --- | --- |
| `cobrario.com` y `www.cobrario.com` | Portada de Astro y redirección al dominio raíz | Alojar [marketing](marketing/) por separado |
| [caja.cobrario.com](https://caja.cobrario.com/) | Operación de los comercios durante la [transición voluntaria](ACCESO.md#cambio-voluntario-de-caja-a-app) | `127.0.0.1:4301` |
| [app.cobrario.com](https://app.cobrario.com/) | Entrada de negocios de staging con Caja, Mi negocio y soporte por HTTPS | `127.0.0.1:4301` |
| `wallet.cobrario.com` | Archivos públicos de Wallet y tienda | `127.0.0.1:4303` con el proxy limitado a archivos públicos |
| [admin.cobrario.com](https://admin.cobrario.com/) | PWA exclusiva del titular de Cobrario | `127.0.0.1:4304` |
| `api.cobrario.com` | Puente Bun en 4303 con HTTPS y WSS en el proxy | `127.0.0.1:4303` para `/api/pos/` y `/mock/` |
| Alias de tienda, como `laveracruzana.cobrario.com` | Web de staging en 8080, conservando la cabecera `Host` | Archivos de Wallet con el origen del alias y la API separada |

Sin un alias habilitado el QR comparte `https://wallet.cobrario.com/#tienda/<código>`. El perfil de staging admite autorizar individualmente los alias de La Veracruzana y Papel y Tinta. Para activar `POINT_STOREFRONT_DNS=1` de forma general, verifica primero el comodín DNS, el certificado TLS y la prioridad de los dominios de servicio. Comprueba que los alias desconocidos quedan sin acceso a datos privados. Sigue la [guía de subdominios](deploy/staging/wildcard/README.md).

El prefijo `/mock/` se conserva por compatibilidad con Wallet y dirige sus operaciones al backend. El proxy debe conservar `Origin`, cookies y `Upgrade` para `/api/pos/live`. Excluye la API de caché. Mantén privados el puerto dinámico de Rust, las rutas de trabajo de notificaciones, `/health`, `/metrics`, la base y las copias. El WebSocket informa de cambios confirmados y los clientes vuelven a consultar la API al reconectar. Comprueba que una pérdida de red conserva la cola y que el operador resuelve conflictos antes de descartar operaciones.

## Pruebas locales

Con las [dependencias del proyecto](README.md#arranque), Chrome y OpenSSL, usa un entorno de desarrollo sin secretos de producción. Los siguientes comandos compilan y prueban localmente. Las pruebas que necesitan una base desechan la que crean.

```sh
bun test tests
cargo fmt --manifest-path backend/Cargo.toml --check
cargo clippy --manifest-path backend/Cargo.toml --locked --all-targets -- -D warnings
bun run test:backend
bun run build:release
bun run test:release
bun scripts/release.ts --staging
bun --no-env-file tests/candidate-access.ts
bun --no-env-file scripts/test-shops.ts --push
```

La prueba de acceso simula SMTP y la de tiendas simula Firebase. Para verificar el servicio estático, con `marketing/dist` disponible, ejecuta `bun tests/staging-assets.ts`. La [prueba real de Firebase](NOTIFICACIONES.md#evidencia-del-piloto) está separada porque contacta al proveedor y envía un aviso a un navegador efímero.

- [Superadministración](admin/SOPORTE.md#verificación-reproducible) explica las pruebas de soporte, notas privadas, cupones y sesiones. Crear el candidato persistente es un paso independiente. Conserva su carpeta si ya existe.
- Con `start:rust` y una base desechable en otra terminal, `bun run test:backend:browser` y `bun run test:live` comprueban ventas, inventario, conflictos, pedidos y avisos entre clientes. Los puertos de desarrollo y `serve:release` coinciden, así que usa solo un servidor a la vez.
- En `mobile` ejecuta `flutter analyze --no-pub` y `flutter test --no-pub`. La [guía móvil](mobile/README.md) detalla las pruebas con servidor local. Las pruebas de sensores simulados se complementan con una revisión manual en teléfonos y tablets.

## Mercado Pago en México

Las pruebas usan el vendedor ficticio y la [terminal virtual de Point](https://www.mercadopago.com.mx/developers/es/docs/mp-point/integration-test). El perfil remoto de ensayo limita esa terminal a La Veracruzana cuando se habilita para el piloto. Los pedidos web se pagan en efectivo al recoger. Una venta local o una devolución en Caja requiere verificación independiente en el proveedor antes de considerar liquidado el pago.

- `bun run test:mp` crea una orden virtual por $24 MXN con una base desechable. Comprueba el reintento de la venta y el rechazo del uso de la misma aprobación en otra venta.
- `bun --no-env-file scripts/test-mp-scenarios.ts` crea nuevas órdenes de prueba y consulta los cinco estados del ensayo. Ambos comandos contactan al proveedor y requieren la credencial privada del vendedor ficticio en `.tools/mp-seller-token` con permisos 0600. Ejecútalos exclusivamente en el entorno de prueba autorizado.
- El servidor comprueba negocio, sucursal, usuario, importe y líneas. Cada aprobación se consume una sola vez. El intento se registra antes de solicitar la orden. Para aceptar dinero hay que validar una terminal real por comercio, verificar la recepción de los webhooks firmados, tratar eventos repetidos o fuera de orden y conciliar el resultado. Un estado pendiente debe quedar pendiente de resolución. Ensayar pérdida de respuesta, reembolso parcial y cambio de precios antes del piloto.

## Alta privada y operación

1. Define `POINT_API_DB` con una ruta absoluta en un directorio privado de permisos 0700 y fija la zona horaria contable. Separa el gestor de secretos del almacenamiento de datos. Configura una clave TOTP estable por entorno y conserva su respaldo por separado.
2. Con el servicio detenido, `bun run provision:release` recibe por entrada estándar un JSON privado con `tenant`, `login`, `name`, `branchName` y `password`. Requiere al menos 15 caracteres de contraseña y cierra la sesión inicial. Este procedimiento de alta privada es distinto del registro público con código por correo.
3. Crea una cuenta exclusiva para el titular mediante `bun scripts/provision.ts --print-admin-id`. Entrega el identificador devuelto al gestor de secretos como `POINT_SUPER_ADMIN`. El servidor comprueba el negocio, el identificador interno del usuario y el rol. Completa el [primer ingreso con autenticador](ACCESO.md#primer-ingreso-del-titular) y guarda los códigos de recuperación. Comprueba el rechazo de las cuentas de negocio y de los antiguos especialistas en Admin.
4. Configura la [identidad y los factores de acceso](ACCESO.md#configuración-privada) y los [avisos](NOTIFICACIONES.md) del entorno. Ejecuta `bun run check:identity` para revisar formatos. Prueba envío y recepción con buzones y equipos controlados.
5. Prepara el proxy y las alertas de saturación, disco, mensajes pendientes y errores. El puente admite hasta 256 conexiones WebSocket por proceso. Configura límites por IP en el proxy y verifica los límites por cuenta y operación del backend. Los desafíos de correo residen en memoria y requieren almacenamiento compartido y consumo atómico antes de escalar a varias instancias.
6. Revisa consultas parametrizadas, separación de negocios, permisos, revocación, registros sin secretos y protección de datos locales. Define retención y borrado de conversaciones, perfiles y copias. Repite una revisión defensiva independiente antes de abrir el servicio.
7. Para escritorio, revisa `src-tauri/tauri.release.conf.json` y la firma de distribución. Para Flutter valida el origen HTTPS, los identificadores definitivos, firma Android e iOS, APNs, los permisos y las declaraciones de privacidad. Prueba la instalación y las actualizaciones antes de presentar las aplicaciones en las tiendas.

## Reversión

Detén las escrituras, sincroniza los dispositivos y conserva los pendientes. Registra la versión de los artefactos y crea una [copia verificada](backend/README.md) antes del cambio. Ante una incidencia, aísla el servicio, conserva la base posterior y vuelve a una versión compatible. Restaura primero en otra ruta. Concilia ventas, saldos, existencias, reservas y canjes posteriores al respaldo. Si se restaura una copia, verifica el acceso con el autenticador de la fecha del respaldo y la clave TOTP del entorno. [Renueva los códigos de recuperación](ACCESO.md#recuperar-o-renovar-el-acceso-del-titular) antes de reabrir.
