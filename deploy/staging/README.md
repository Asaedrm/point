# Cobrario · Web pública y aplicaciones de prueba

[Proyecto en Coolify](https://coolify.asaedrm.com/project/ee5glgyatg2nttqoaw3cxcil/environment/ajwy8vimhb261er5pfmvmj0f) · [Frontends](https://coolify.asaedrm.com/project/ee5glgyatg2nttqoaw3cxcil/environment/ajwy8vimhb261er5pfmvmj0f/service/dctvpsbvabx3xjgqecmvmrxm) · [Backend](https://coolify.asaedrm.com/project/ee5glgyatg2nttqoaw3cxcil/environment/ajwy8vimhb261er5pfmvmj0f/service/arzszjqlmokvbuqv3usjs8rb)

## Permisos del personal en el piloto público · 30 de diciembre de 2026 UTC

[App](https://app.cobrario.com/#equipo) y [Caja](https://caja.cobrario.com/#equipo) usan la misma API en `api.cobrario.com`. Los dominios de este piloto conservan el perfil de prueba y la base existente. El entorno de CI en `*.staging.cobrario.com` tiene su propia base y un actualizador de escritorio separado. Consulta la [guía de permisos](../../ACCESO.md#permisos-del-personal).

| Imagen en uso | SHA-256 del paquete tar.gz |
|---|---|
| `point-staging:80524578a6e3` | `80524578a6e39c3172b1f640c2df9080f1804bda6278aa6d4aeb434d322727d8` |
| `point-web-staging:d1449ce77cbd` | `d1449ce77cbd9b1866c1b7846dd09f461e5fb150a816b2375317df247809551e` |

En el servidor se conservaron los paquetes en `/root/cobrario-80524578a6e3/`. Se verificaron el SHA-256 y la estructura de la copia cifrada previa `pilot-20261230T072606Z.cms`. El ensayo sin red migró una copia temporal sin sesiones. La base activa pasó a SQLite v4, conservó los conteos y el neto de ventas, identificó al vendedor de los 128 tickets y mantuvo el turno de caja local que estaba abierto. Se comprobaron la integridad y las claves foráneas. Tras respuestas 503 transitorias durante los reinicios, ambos contenedores quedaron saludables y el monitor de los siete destinos pasó.

Se verificaron por HTTPS los 89 archivos de App y de Caja en ambos dominios. Se conservaron Wallet, Admin y la portada. Para revisar las opciones de cajero y encargado con una cuenta de prueba sin guardar empleados, ejecuta `node deploy/staging/verify-clients.cjs --pilot --permissions` desde la raíz. Los clientes locales del piloto son Cobrario Piloto 0.3.1 para Mac Apple Silicon y Cobrario 0.3.1+4 para Android ARM64.

**Recuperación de v4.** La API anterior solo admite hasta v3. Conserva los datos vigentes y corrige cualquier incidencia con una imagen compatible con v4. Si es indispensable recuperar la base previa, prepara una restauración aislada, concilia las operaciones posteriores y verifica los permisos antes de dirigir tráfico. Las instrucciones de reversión de entregas históricas se refieren a sus respectivas versiones.

## Historial de portales en staging · 29 de diciembre de 2026 UTC

[Informe de publicación, pruebas y recuperación](../../INFORME-PORTALES-STAGING.md) · [Accesos por tipo de cuenta](../../ACCESO.md)

[Admin](https://admin.cobrario.com/) queda reservado al titular con autenticador. Los comercios utilizan [App](https://app.cobrario.com/) con Mi negocio, productos y ayuda integrada. Los compradores acceden a [Wallet](https://wallet.cobrario.com/) con su propia bandeja. El mapa está en pausa.

| Imagen anterior | SHA-256 del paquete tar.gz |
|---|---|
| `point-staging:34168073280a` | `34168073280ad35c43903dc413e6453da2d93f6ce08519a4d920f280a57bf8fe` |
| `point-web-staging:5771b5fc05ac` | `5771b5fc05acb6d7586af1ad2c668f104d928aa72e6254fc7b1029452a2b32f3` |

El [reporte de cobros de membresías](../../admin/SOPORTE.md#reporte-de-cobros-de-membresías) se publicó en el dominio de Admin con el perfil de prueba existente. El paquete web conserva los archivos anteriores de App, Caja, Wallet y la portada. El servidor guarda los paquetes en `/root/cobrario-34168073280a/`. La copia cifrada previa es `pilot-20261229T224811Z.cms`. El ensayo aislado conservó los conteos y el neto. Tras la publicación, SQLite devolvió `ok` en la comprobación de integridad y cero errores de claves foráneas. Pasó el monitor de los siete destinos.

En Chrome se comprobó el resumen con una sesión autenticada, filtros de fechas y plan, diálogo de importación y las cinco secciones. Se ensayaron anchos entre 320 y 1920 px. El panel mostró dos activaciones de prueba y cero cobros registrados. Se comprobó que la ruta del reporte rechaza consultas sin sesión y desde los otros portales. Las pruebas que guardan pagos se hicieron en una base local desechable.

Para revertir esta entrega, volver primero a la imagen web anterior y después, si hace falta, a la API anterior. Conservar el volumen activo y la tabla adicional `membership_payments`. Verificar la salud, los accesos restringidos y los totales tras cada cambio. Una recuperación de datos requiere conciliar las operaciones posteriores al respaldo.

## Historial de separación de portales · 29 de diciembre de 2026 UTC

| Imagen anterior | SHA-256 del paquete tar.gz |
|---|---|
| `point-staging:6260929a623f` | `6260929a623f9c102e929f7b1e5acfde63bb82407dc171649b74c905cd5b83d5` |
| `point-web-staging:10fd9dc7d458` | `10fd9dc7d4587404d779303cfebb24e868bf466e5954bd9445dec15bc6ae4e9e` |

El VPS conserva los paquetes en `/root/cobrario-6260929a623f/`. Antes del cambio se ensayó la migración de una copia en aislamiento y se guardó `pilot-20261229T215855Z.cms`. El control de salud final confirmó los dos servicios. La base activa pasó las verificaciones de integridad y claves foráneas. Para una recuperación hay que mantener el aislamiento de Admin y conciliar las operaciones posteriores.

El certificado HTTPS de App está activo. Se verificaron los enlaces de la portada con `POINT_APP_PENDING` retirado. [Caja](https://caja.cobrario.com/) conserva la sincronización, la consulta de comprobantes y el cambio voluntario por equipo. El monitor instalado en el servidor incluye App y pasó la comprobación de siete destinos.

## Historial del primer resumen de plataforma · 29 de diciembre de 2026 UTC

El [Superadmin](https://admin.cobrario.com/) abre el [Resumen de plataforma](../../admin/SOPORTE.md#resumen-de-plataforma). Al verificar el despliegue se contaron cuatro negocios de prueba con seis sucursales, dos planes Esencial y dos Plus. De las dos tiendas en línea, una estaba activa y otra con Plus vencido. Los totales cambian con la actividad del piloto.

| Imagen anterior | SHA-256 del paquete tar.gz |
|---|---|
| `point-staging:e5b81c5ad7cf` | `e5b81c5ad7cfe94f0fd96b28e8e574d1d4c0b28ea56c8b5dae3bdf1fccebd07b` |
| `point-web-staging:a4dc2ed6364a` | `a4dc2ed6364ae8e5e9f3d2e2b067c34691885b12036422186e5225d4feed32f2` |

El [mapa de concentración](../../admin/SOPORTE.md#mapa-interno-por-estado) está en pausa. Se dejaron sin definir `POINT_MAP_PRIVACY_URL` y `POINT_MAP_CONTROLLER` en `runtime.json`. La API mantiene SQLite v3 y agrega la tabla de participación voluntaria. Tras el reinicio, la tabla estaba vacía. Se comprobaron integridad y claves foráneas antes y después del cambio.

La copia cifrada anterior al despliegue es `pilot-20261229T213308Z.cms`. Los paquetes verificados están en `/root/cobrario-e5b81c5ad7cf/` del VPS. Hubo respuestas 503 durante el arranque web. Una vez saludables ambos contenedores, el control de los seis sitios pasó. Se cotejaron los 150 archivos publicados de las tres aplicaciones, la portada y las redirecciones. El recorrido del operador comprobó el resumen, los totales, el mapa en pausa, la gráfica de pedidos, el acceso al directorio y el cierre de sesión.

Las versiones históricas compartían Admin con los comercios. Para cualquier incidencia actual, seguir los [controles y retorno del despliegue de portales](../../INFORME-PORTALES-STAGING.md#controles-y-retorno).

## Historial de soporte e inventario del 29 de diciembre de 2026 UTC

La [guía del piloto de soporte e inventario](../../INFORME-SOPORTE-INVENTARIO-STAGING.md) incluye los pasos de prueba, saldos, verificaciones, copias y recuperación. En Coolify se actualizaron ambas imágenes, sin cambiar el volumen ni el proxy.

| Imagen anterior | SHA-256 del paquete tar.gz |
|---|---|
| `point-staging:8d88fa2b39c5` | `8d88fa2b39c5a84e962bbf5d0b165bf16b5415478dab9296de25d68a9580c6b6` |
| `point-web-staging:cc83c51e6501` | `cc83c51e6501684a6530e8ecc7b04796cd72425d708b8891693b949f938f97ff` |

**Importante para recuperar el servicio.** El esquema de permisos por empleado es SQLite v4. Sincroniza los clientes y verifica un respaldo antes de la migración. Actualiza el servidor junto con las aplicaciones web, de escritorio y móviles. La API del día 27 requiere v2. No se debe conectar la imagen anterior al volumen activo. Las indicaciones de reversión del día 27 pertenecen a aquella versión.

## Historial del 27 de diciembre de 2026 UTC

La [entrega de Tienda personalizada](../../INFORME-PLUS-STAGING.md) sirve la tienda, el catálogo y los pedidos públicos nuevos **solo con Plus vigente**. La Veracruzana está activa y Papel y Tinta conserva su alias y el seguimiento de las recogidas anteriores. Nuevos nombres se reservan automáticamente. Solo se comparte el subdominio si existe cobertura HTTPS. Los demás negocios Plus usan el enlace estable de Wallet hasta disponer del [certificado comodín](wildcard/README.md).

| Imagen en el VPS | SHA-256 del paquete tar.gz |
|---|---|
| `point-staging:b324f8b2f6b5` | `b324f8b2f6b51f6d9c69e8a84a8c1c604295a371a424624b2932e676ce743f1c` |
| `point-web-staging:299489574ec1` | `299489574ec1d66c3a2b1e3e554000bd925c1e94467b29b3b34554db1c462f29` |

Se usó el mismo volumen. La copia previa, su huella, la configuración anterior de dominios y los registros del ensayo se conservan en `/root/cobrario-b324f8b2f6b5/`. El paquete conjunto de transporte tuvo SHA-256 `600e5daeb8fcb18069fd246137031ab51c9ce4521f46c78204576fb5c7338bb0`. Las unidades de supervisión se instalaron después con la corrección de SELinux documentada en [operaciones y restauración](ops/README.md). Los dos servicios pasaron a saludables tras la recreación en unos 6,2 y 5,4 segundos respectivamente. Estas duraciones corresponden a Docker. No se midió indisponibilidad de cada usuario. Se mantuvo el proxy compartido.

## Configuración privada

El montaje `/data/point-staging/sqlite` se ve como `/data` en la API. Los tres JSON de `/data/pilot` son del UID 10001, en directorio 0700 y con permisos 0600. Mantener fuera de la imagen, de Compose, de Git y de todo recurso web.

- `runtime.json` fija el perfil hosted-staging, `POINT_SUPER_ADMIN` y `POINT_TOTP_KEY`. Preservar el identificador interno del operador y la llave TOTP al restaurar. Desde el 29 también acepta la lista opcional `POINT_SUPPORT_AGENTS` de [especialistas de soporte](../../admin/SOPORTE.md). Se mantuvo un único operador en el piloto.
- `providers.json` contiene los parámetros de Brevo, su lista de destinatarios, Firebase web y Android, la cuenta de envío y `POINT_MP_SANDBOX_SELLER` exclusiva de La Veracruzana. `POINT_MP_WEBHOOK_SECRET` queda sin definir hasta confirmar la aplicación del vendedor de prueba y registrar el receptor correcto. Los nombres se verifican en [staging-profile.ts](../../scripts/staging-profile.ts).
- `domains.json` declara `slugs` con los dos alias, `wildcard` en false y `proxy` con la IPv4 privada verificada de Traefik (10.0.4.3 en el despliegue). El perfil configura `POINT_STOREFRONT_ALIASES`, `POINT_STOREFRONT_DNS` y `POINT_TRUSTED_PROXY`. La bandera de entorno de DNS por sí sola se descarta al cargar el perfil. Si cambia la red comprobar el vecino real y volver a validar la IP antes de actualizar el valor. Nunca confiar en toda la subred.

## Reversión histórica de la entrega del día 27

1. Suspender nuevas escrituras, pedidos y cobros. Anotar operaciones locales aún sin sincronizar, guardar una copia del estado posterior y conciliar referencias de Point en curso.
2. Si falla solo la web, probar en aislamiento la compatibilidad de `point-web-staging:582d1487e548` con la API actual. Mantener la autorización de Plus del lado del servidor. Si falla la API, preferir una corrección sobre el esquema actual. La anterior `point-staging:7b5f1da77de5` admitía catálogo y pedidos de Esencial y desconocía el registro de recuperación de pagos. **No reabrirla a tráfico público con esas rutas activas**. Cerrar tienda, pedidos nuevos, pagos, acceso por Wallet y WSS afectados en el proxy antes de un retroceso. Verificar aislamiento y Plus antes de retirar las restricciones.
3. Conservar intacta la base activa. Probar migración o restauración en otra ruta según el [procedimiento de recuperación](ops/README.md). No sobrescribir SQLite con `before-plus-b324f8b2f6b5.sqlite`. Reconciliar los cambios posteriores, incluidos los pedidos y el ticket virtual del ensayo. Validar los recorridos de abajo y verificación de copias antes de reabrir.

## Acceso al piloto

Usa únicamente información ficticia. La portada mantiene el dominio raíz. Todos los accesos del piloto se guardaron en la carpeta privada `.tools/point-staging/hosted/` del equipo de despliegue. El piloto local de `candidate/` y el comercio anterior de staging tienen credenciales distintas.

| Aplicación | Identidad | Archivo privado |
| --- | --- | --- |
| [App](https://app.cobrario.com/) y soporte integrado de pruebas de inventario | `piloto-granel` · `propietario` | `piloto-granel.json` |
| [Superadmin instalable](https://admin.cobrario.com/) | `operacion-cobrario` · `plataforma` | `super-admin.json` |
| [App](https://app.cobrario.com/) y gestión de [La Veracruzana](https://laveracruzana.cobrario.com/) | `la-veracruzana` · `marina` · Plus | `la-veracruzana.json` |
| [App](https://app.cobrario.com/) y gestión de [Papel y Tinta](https://papelytinta.cobrario.com/) | `papel-y-tinta` · `diego` · Esencial | `papel-y-tinta.json` |
| [Wallet](https://wallet.cobrario.com/) | Compradora ficticia Ana Luna | `wallet.json` |
| [API](https://api.cobrario.com/readyz) | Estado de staging y disponibilidad | Público |

La API confirmó que el periodo simulado de La Veracruzana vence el 27 de febrero de 2027 a las 06:09 UTC. No hay renovación automática. Al vencer, la pausa es el resultado esperado y las comprobaciones que exigen un catálogo abierto avisarán del cambio. Para seguir practicando, la propietaria puede renovar Plus en la pantalla de suscripción de staging sin dinero real.

En el [primer ingreso del titular](../../ACCESO.md#primer-ingreso-del-titular) se configura el autenticador y se guardan los ocho códigos de recuperación. Inicia sesión de nuevo para abrir el resumen. La sesión completa dura una hora. El [enlace de soporte](https://admin.cobrario.com/#soporte) es exclusivo del titular.

## Probar el flujo completo

1. Entra en [La Veracruzana](https://laveracruzana.cobrario.com/) desde otro navegador. Selecciona un producto y confirma la recogida. Conserva el folio. Las indicaciones de recogida son ficticias.
2. Entra con la cuenta del negocio en la primera sucursal de Caja. Revisa **Pedidos** y cambia el pedido de **Nuevo** a **En preparación** y luego **Listo**. Verifica en la otra ventana que cambió la disponibilidad.
3. Para practicar con las etiquetas de `hosted/pedidos.html`, elige el pedido preparado de origen. Lee una unidad del primer producto y dos del segundo. Un código distinto o un conteo parcial impide entregar. Se paga en efectivo simulado al recoger. Al entregar se descuenta la existencia física. Si prefieres conservar el pedido preparado, usa el nuevo para probar y cancélalo.
4. Para Mercado Pago usa una venta independiente de mostrador y el método **Tarjeta** en La Veracruzana. Espera la respuesta de la terminal virtual. Ante una demora, consulta la misma orden. Comprueba el ticket y el inventario antes de iniciar otra venta. En Papel y Tinta el pago habilitado es efectivo.
5. En App, pulsa **F1** y selecciona **Pedir ayuda**. En Wallet usa **Ayuda y mis casos**. Con la cuenta del titular abre **Soporte** en Admin y verifica el canal antes de contestar. Comprueba que una nota privada quede fuera de la respuesta al comercio. Consulta [el procedimiento de soporte](../../admin/SOPORTE.md#flujo-de-soporte).
6. El registro por correo de negocios se limita al buzón de prueba autorizado. Los comercios de muestra tienen contactos ficticios. Usa el comprador provisionado en Wallet, cuyo registro por SMS está deshabilitado en este entorno. No introduzcas claves reales de otros servicios en los formularios del piloto.

Desde la raíz, usa las cuentas privadas del piloto. Las pruebas automatizadas se detienen ante el segundo factor de Admin. Para comprobar el resumen tras el alta, accede de forma interactiva.

```sh
bun --no-env-file deploy/staging/verify.ts --pilot
bun --no-env-file deploy/staging/verify-web.ts --pilot
bun --no-env-file deploy/staging/verify-pilot.ts --domains
bun --no-env-file deploy/staging/check-membership.ts --pilot
node deploy/staging/verify-clients.cjs --pilot
node deploy/staging/shops-browser.cjs
node deploy/staging/shop-cart-browser.cjs
```

Se comprueban permisos, cookies, WSS, renovación móvil y revocación, Wallet, el operador, el catálogo Plus y la pausa de Esencial, los archivos publicados, los precios y las cotizaciones. Las sesiones y su auditoría quedan registradas. El recorrido de Chrome comprueba el bloqueo de Admin y abre las bandejas de ayuda de dos propietarios y de Wallet sin modificar los hilos. Las dos pruebas públicas de Chrome añaden visitas al piloto. La prueba de carrito cuenta vistas de producto e impide el envío de pedidos. Los ensayos [de ventas](test-sales-pilot.ts), [de tarjeta en Chrome](../../tests/pilot-card.cjs) y [de envío push](test-push-pilot.ts) modifican los datos de prueba. Ya se ejecutaron y tienen condiciones de uso específicas para evitar duplicados.

La comprobación adicional de [recuperación de Point](test-sales-pilot.ts) se ejecutó tras el despliegue con `--resume-virtual-sale`. Con otra sesión y un nuevo intento recuperó la orden inicial. Un carrito distinto y la reutilización del pago se rechazaron. El ticket virtual de $16 bajó el agua de 53 a 52 unidades físicas, con dos reservadas antes y después. Las 50 restantes quedaron disponibles. El marcador local y el conteo original impiden repetir esta operación de forma accidental. No eliminar el marcador para forzar una segunda venta.

## Probar suscripciones

- En web y Mac entra en **Configuración → Planes y suscripción** o en **Inventario → Ver planes** con la cuenta de propietario. En Android usa **Más → Suscripción**. Selecciona Plus e ingresa el código. La cotización no descuenta usos. Plus se activa para el negocio. Renovar el mismo plan extiende la vigencia. Al cancelar o pasar de Plus a Pro se conserva la vigencia contratada. Al vencer se pausa la tienda y comienza la gracia del alias. Se conservan el historial y los canjes.
- La cuenta autorizada de plataforma se selecciona por negocio e identificador interno de usuario en el [perfil privado](../../scripts/staging-profile.ts). Si recreas el negocio con otro identificador, actualiza esa asignación de forma explícita. El perfil de distribución no recibe esta configuración ni habilita activaciones simuladas.
- Para la [prueba local de interfaz](../../tests/subscription-e2e.ts) ejecuta los comandos del encabezado del archivo. Usa cuentas temporales, sin conectarse a los dominios públicos. El portal de demostración de 4204 sigue siendo independiente de Admin.
- En una Mac con Apple Silicon ejecuta `sh scripts/package-staging-mac.sh` después de compilar staging. Produce un ZIP con firma local, identificador separado y la URL de staging. No es un paquete notarizado para distribución.
- Consulta los [resultados, supuestos y plan de piloto](../../EVOLUCION.md).

## Caja local Plus

**Entorno de prueba.** En Mac utiliza la aplicación Cobrario Staging 0.3.0. Para actualizar Android por USB desde esta Mac con el APK de staging ya compilado, abre [el instalador de Android](../../scripts/install-staging-android.command). El instalador usa `adb -d install -r` y conserva los datos de la aplicación. Espera a que se hayan enviado los cambios del teléfono antes de actualizarlo.

1. Entra como propietario y activa Plus en el simulador. Abre la caja con su fondo. Elige la misma sucursal en ambos equipos. Sincroniza los otros dispositivos, termina los carritos, desvincula Wallet y comprueba que no haya ventas pendientes antes de dejar de usar las cajas independientes.
2. Con internet, pulsa **Caja local · Plus → Abrir turno compartido** en la barra de sincronización de la Mac. El servidor valida al propietario, Plus y la caja abierta. Reserva la sucursal completa para impedir ventas, ajustes, devoluciones, traspasos y cortes que alteren los datos reservados. Cada sucursal puede tener su propio turno.
3. Pulsa **Vincular celular** y escanea el QR desde **Vincular con PC** en Android. El QR lleva directamente a **Vender** con la misma pantalla que una venta individual. El código de un solo uso dura dos minutos. Mantén la Mac despierta con la app abierta. El celular debe poder comunicarse directamente con la computadora en la misma red privada. Las redes de invitados que aíslan dispositivos impiden el enlace. Solo comparte el QR con el cajero autorizado. Las ventas quedan vinculadas al propietario del turno y se distingue el origen PC o móvil.
4. Interrumpe el acceso a internet del router de prueba, manteniendo el Wi-Fi. Con datos ficticios, añade el último ejemplar de un producto a ambos carritos e intenta cobrarlo a la vez. Solo se entrega el producto tras la confirmación de la computadora. El otro equipo debe mostrar falta de inventario. El turno usa efectivo, promociones por cantidad y disponibilidad descontando lotes vencidos. Las dos cajas suman al mismo cajón. El catálogo del móvil consulta cambios cada tres segundos.
5. Si el Wi-Fi falla antes de ver la confirmación, conserva la solicitud. Genera otro QR en el mismo turno y pulsa **Confirmar solicitud original** en el celular. Verifica el ticket antes de volver a cobrar. Si se cierra la app de Mac, vuelve a entrar en línea con el mismo propietario en la misma computadora y sucursal, y abre **Recuperar caja local**. La sesión autenticada dura 12 horas desde el acceso y las ventas del turno terminan a medianoche de Ciudad de México o al vencer Plus, lo que ocurra antes. Los tickets previos siguen pudiendo sincronizarse.
6. Al volver internet comprueba **Al día**. Revisa cualquier cobro sin verificar del teléfono y, después, pulsa **Cerrar turno → Sincronizar y cerrar**. Si falla el cierre, vuelve a intentarlo en esa Mac. El servidor compara el número de tickets antes de liberar la sucursal. Actualiza Android. El cierre del turno compartido es independiente del corte de efectivo.
7. Comprueba el historial, importes, promociones, unidades restantes y efectivo de la caja. Procesa devoluciones, cambios y operaciones de Wallet desde el modo normal una vez cerrado el turno. Si se perdió el último mensaje y ya se cerró el turno, concilia los tickets y el efectivo antes de liberar el aviso del teléfono.

**Recuperación y límites.** La computadora conserva la base en la carpeta de datos de la aplicación, subcarpeta `lan`. Evita desinstalar, borrar o copiar esa carpeta a otra caja. La reserva no se libera por tiempo porque podría haber ventas guardadas solo en ese equipo. Si se pierde el disco de la Mac antes de sincronizar, habrá que conciliar manualmente la sucursal. No hay recuperación automática de ventas que nunca llegaron al servidor. Los dispositivos que ya estaban desconectados antes de reservar no pueden conocer la reserva, por lo que deben permanecer fuera del flujo de ventas hasta actualizar. Para producción falta ensayar la pérdida del equipo y la recuperación asistida antes de autorizar una transferencia de control.

### Verificación reproducible

Desde la raíz, tras compilar la API release, los clientes de staging y las dependencias de Flutter, ejecuta estas pruebas con Chrome y una IPv4 privada disponibles. Las pruebas Dart y Tauri abren enlaces temporales con productos ficticios.

```sh
bun deploy/staging/isolated-lan.ts --local
PATH="$PWD/.tools/flutter/bin/cache/dart-sdk/bin:$PATH" cargo test --manifest-path src-tauri/Cargo.toml --locked --offline -- --include-ignored --test-threads=1
(cd marketing && node check.mjs --staging)
```

El 27 de diciembre de 2026 UTC se verificó la imagen de la API en el VPS con una copia desechable del respaldo en un contenedor sin red. El [ensayo de red local](isolated-lan.ts) creó un negocio aislado. Ocho reenvíos devolvieron la misma venta. Ocho folios compitieron por la última unidad y uno fue aceptado. La prueba completa dejó dos tickets, $30 MXN netos, cero unidades y diferencia de corte de $0. La [prueba de interfaz](../../tests/lan-ui.cjs) usa Angular de staging en Chrome, la lógica nativa de Mac, la API Rust y dos bases temporales. Reemplaza el transporte de la ventana con entrada y salida estándar. Desconecta el cliente, pierde la primera confirmación en línea y comprueba que los dos envíos produzcan una venta.

### Prueba en Samsung y Mac · 27 de diciembre de 2026 UTC

Se verificó la versión 0.3.0 con Plus en la sucursal **Pruebas LAN**. Una copia temporal de las clases Flutter del cliente se ejecutó en un Samsung físico y el coordinador Rust de escritorio en la Mac. Los equipos usaron una conexión TLS directa por Wi-Fi. La automatización entregó el contenido del QR por USB y suspendió las llamadas al VPS durante la venta. El ensayo no incluyó la lectura óptica del QR ni la interacción manual con las pantallas.

| Operación | Resultado en staging |
| --- | --- |
| Samsung · folio 101 | Dos cafés a $10 con descuento del 10 %. Se cortó la conexión después de guardar la venta. Al volver a vincular, el mismo folio confirmó $18. |
| Mac · folio 102 | La última unidad se vendió por $10. El teléfono conservaba esa unidad en su carrito y recibió un rechazo al intentar cobrarla. |
| Reconexión | Se envió cada ticket dos veces. El servidor y Android mostraron dos ventas por $28, tres unidades vendidas, cero disponibles y ningún envío pendiente. |
| Cierre | Caja LAN cerrada, turno compartido liberado y efectivo contado y esperado de $28. La sucursal principal conservó sus 25 productos y 100 ventas. |

## Despliegue de Cobrario

- IONOS apunta el dominio raíz, www, app, caja, admin, wallet, api y los dos alias de tienda a 66.179.241.24. El único registro añadido en esta versión fue A de `app` con TTL 300. Coolify termina HTTPS y envía las solicitudes de App al servicio web en el puerto 8080. Se conservaron los registros de correo.

### Histórico del primer piloto · Sustituido por la versión Plus

Se agregaron únicamente los registros A de `laveracruzana` y `papelytinta` a la IP del VPS, TTL de 300 segundos. En Coolify, ambas rutas usan HTTPS y el puerto interno 8080 del frontend. Se verificaron el certificado, catálogo y WebSocket en cada dominio. La [guía de tiendas](SHOPS.md) describe la política actual de enlaces y permisos.

| Imagen del primer piloto | SHA-256 del paquete tar.gz |
| --- | --- |
| `point-staging:7b5f1da77de5` | `7b5f1da77de56acd1ec5b9e715235ce5cb2c65e66c9c515428b438a6a3584c74` |
| `point-web-staging:582d1487e548` | `582d1487e548eff64caf95cf10ccf053056c7d7ed0fb8a716b86fc5c4b2c0696` |

Se guardaron las definiciones anteriores y el respaldo `antes-piloto-7b5f1da7.sqlite`. Se probó la migración en una copia sin red. Con el servicio detenido se creó una copia reciente, se aplicó la carga inicial y se conservó el volumen anterior en `/data/point-staging/original-7b5f`. El montaje activo es `/data/point-staging/sqlite`. Los archivos de `/data/pilot` dentro del contenedor son privados, con directorio 0700 y archivos 0600 del UID 10001. El despliegue transfirió los secretos cifrados por separado de las imágenes. Los archivos de alta temporal se retiraron. El perfil activo se conserva con el volumen. Los respaldos SQLite requieren además la clave TOTP del entorno y los parámetros de proveedores custodiados aparte.

El respaldo posterior `piloto-verificado-7b5f-582d.sqlite` tiene SHA-256 `c2491a1602d22f7c59d16aeab9ac4e9bbe88eac3397a1c83e5d8152e2bb146a5`. En una copia restaurada en un contenedor aislado, `integrity_check` devolvió `ok`, las 17 ventas de los dos comercios estaban presentes y había cero sesiones de personal y compradores, dispositivos push y avisos en cola. Ambos respaldos del primer piloto se guardaron en el VPS. La versión Plus incorpora copia cifrada y ensayo de restauración fuera del servidor.

Para revertir únicamente el cambio de espera de la terminal, la imagen web previa es `point-web-staging:9e6e2aba44bb`. Para retirar todo el piloto, detén las escrituras, conserva primero una copia posterior y concilia ventas y reservas. Las imágenes anteriores al piloto son `point-web-staging:8718c6d42065` y `point-staging:defb2082be49`. El backend anterior desconoce el segundo factor y las reservas del piloto. Mantenlo aislado de los datos y accesos nuevos. Retira del proxy los dos alias si se revierte la tienda y comprueba salud, versiones y permisos antes de reabrir.

### Histórico anterior al piloto · Acceso rápido y vinculación

La API usaba `point-staging:defb2082be49` en el puerto 4303. SQLite conserva el montaje `/data/point-staging/sqlite`. La imagen `point-web-staging:8718c6d42065` sirve los cuatro sitios en el puerto 8080. [El servidor web](web.ts) permite indexar solo la portada. El subdominio www redirige al dominio raíz mediante 308.

En el VPS se reconstruyeron los dos archivos TAR a partir de la versión anterior en `/root/cobrario-defb2082be49/`. Las etiquetas corresponden a las huellas de los paquetes comprimidos locales. Para comprobar los TAR del servidor, utiliza las huellas de la última columna.

| Paquete | SHA-256 de tar.gz local | SHA-256 de tar en el VPS |
| --- | --- | --- |
| API | `defb2082be496befdd8b5babbbb7ea985c935ca3cdbee597724e9ea5d0a5d4c2` | `48744853840c965391f54144bffbd37e1b277f01c9bb95b6d5923732cf7bfd9d` |
| Web | `8718c6d4206530e906bc63f936323d95d4a04a26026a14fbfbfaf63042eb102b` | `965d79a52c5a645da60d62942ce81e4d0da9cde16d82f6c0b5f12fe2b3b1ef2c` |

Se verificó el respaldo privado `antes-cobrario-defb2082.sqlite` y se ensayó la migración sobre una copia desechable en un contenedor sin red. La base migrada conservó los dos turnos, uno abierto, y las tres ventas locales aplicadas. La [verificación HTTPS](verify.ts) comprobó la renovación y revocación del dispositivo. [La verificación web](verify-web.ts) cotejó los archivos y las redirecciones. No hay una copia externa configurada.

Para revertir esta entrega, vuelve a `point-web-staging:eb66fdbe062c` y `point-staging:fbda024a57c6`. La API anterior desconoce las credenciales de dispositivo. Si se revierte la API, invalida los accesos rápidos antes de reactivarlos. Evita reemplazar SQLite por la copia si hubo operaciones posteriores.

### Historial de despliegues

- La [portada](../../marketing/PLAN.md) y el manifiesto instalable de Caja se publicaron en `point-web-staging:eb66fdbe062c`. El paquete sigue en `/root/cobrario-web-eb66fdbe062c/web.tar.gz` con SHA-256 `eb66fdbe062c4f5d54404f7710ae719e3e222afa2ea19090e92426565332e88f`. La [prueba de la portada](../../marketing/check.mjs) pasó con `--staging` en diez anchos. La web previa era `point-web-staging:bcb8450afba0`.
- La entrega de caja compartida usó `point-staging:fbda024a57c6` y el respaldo `antes-cobrario-fbda024a.sqlite`.
- Los paquetes de la entrega anterior con caja compartida están en `/root/cobrario-fbda024a` en el VPS. Para revertir esa entrega completa se conservan `point-web-staging:e014b5baa0d5` y `point-staging:45b2b7580916`. Primero cerrar los turnos locales y verificar que no haya filas abiertas en pos_lan. La versión anterior no aplica la reserva de inventario. El esquema es aditivo. No reemplazar la base de datos por la copia si hay operaciones posteriores.
- El 27 de diciembre de 2026 UTC se verificaron los archivos servidos, la demo de la portada, SQLite, CORS, sesiones de navegador, Android y Wallet, WSS, los precios y la cotización. La prueba previa de 1 000 ventas en el VPS usó [isolated-bench.ts](isolated-bench.ts), una copia desechable del respaldo y ocho solicitudes concurrentes. Para repetirla, monta el script como `/bench.ts` y una copia verificada como `/backup.sqlite`, ambos de solo lectura, en un contenedor efímero de la imagen API con `--network none --cpus=1.5 --memory=768m --pids-limit=128 --cap-drop=ALL --security-opt=no-new-privileges --no-healthcheck`. Ejecuta `bun /bench.ts` sin montar el volumen de datos del servicio. Deja que Docker descarte el contenedor después de la prueba.
- Las entradas de point.asaedrm.com y wallet.asaedrm.com se redirigen con la configuración dinámica de Traefik [cobrario-legacy.yaml](cobrario-legacy.yaml). Las tres entradas antiguas de staging se redirigen en el servidor web. El alias api-point-staging.asaedrm.com sigue disponible para clientes anteriores. Antes de retirar los orígenes antiguos, comprobar que nadie tenga operaciones locales pendientes. Los datos locales, las sesiones y las llaves de acceso pertenecen al origen anterior. Se debe volver a iniciar sesión. La antigua demo de Wallet está separada de la base de pruebas.
- La promoción a producción es manual. Los nombres de Cobrario están ocupados por staging. Antes de admitir negocios reales, separar hosts, datos, permisos y credenciales. No conectar una compilación de distribución al entorno actual con datos reales.

## Publicar otro candidato

Genera los paquetes desde la raíz. Si solo cambian los clientes, basta con el paquete web. Para cambios de dominios comprueba también los orígenes de la API. La compilación de staging usa la entrada del titular en Admin y deja intacto `dist/release`.

```sh
set -eu
umask 077
bun test tests
bun run test:backend
bun run test:release
bun scripts/release.ts --staging
(cd marketing && npm ci && npm run build)
mkdir -p .tools/point-staging
out="$(mktemp -d .tools/point-staging/candidato.XXXXXXXX)"
sh deploy/staging/package-web.sh > "$out/web.tar.gz"
sh deploy/staging/package.sh > "$out/api.tar.gz"
shasum -a 256 "$out"/*.tar.gz
```

Transfiere únicamente los paquetes necesarios por un canal privado autorizado a una carpeta nueva del VPS. La clave de carga temporal se revocó. No incluyas archivos de credenciales. Compara el resultado de `sha256sum *.tar.gz` con las huellas locales antes de extraer. Ejecuta el bloque que corresponda a cada paquete.

```sh
set -eu
web="$(sha256sum web.tar.gz | cut -c1-12)"
mkdir web
tar -xzf web.tar.gz -C web
docker build -t "point-web-staging:$web" -f web/deploy/staging/Dockerfile.web web
echo "point-web-staging:$web"
```

```sh
set -eu
api="$(sha256sum api.tar.gz | cut -c1-12)"
mkdir api
tar -xzf api.tar.gz -C api
docker build -t "point-staging:$api" -f api/deploy/staging/Dockerfile api
echo "point-staging:$api"
```

Antes de migrar SQLite, genera una [copia verificada](../../backend/README.md#copia-y-recuperación) en una ruta privada nueva. Conserva la versión anterior. En **Cobrario → staging** abre el servicio correspondiente, selecciona **Edit Compose file** y cambia la etiqueta de la imagen. Mantén la red aislada y los montajes de [Compose web](compose-web.yaml) y [Compose de la API](compose.yaml). Guarda, reinicia el servicio con la imagen local y verifica el estado de salud. Repite las pruebas y registra las versiones aprobadas.

Si una prueba falla, sigue el [procedimiento de retorno de los portales](../../INFORME-PORTALES-STAGING.md#controles-y-retorno) y conserva las restricciones de Plus hasta que se verifiquen todos los accesos.
