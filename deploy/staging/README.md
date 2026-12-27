# Cobrario · Web pública y aplicaciones de prueba

[Proyecto en Coolify](https://coolify.asaedrm.com/project/ee5glgyatg2nttqoaw3cxcil/environment/ajwy8vimhb261er5pfmvmj0f) · [Frontends](https://coolify.asaedrm.com/project/ee5glgyatg2nttqoaw3cxcil/environment/ajwy8vimhb261er5pfmvmj0f/service/dctvpsbvabx3xjgqecmvmrxm) · [Backend](https://coolify.asaedrm.com/project/ee5glgyatg2nttqoaw3cxcil/environment/ajwy8vimhb261er5pfmvmj0f/service/arzszjqlmokvbuqv3usjs8rb)

| Aplicación | Acceso de prueba |
| --- | --- |
| [Web de Cobrario](https://cobrario.com/) | Portada indexable y demo sin conexión a la API |
| [Caja](https://caja.cobrario.com/) | Negocio `point-staging`, usuario `owner` |
| [Admin · Panel del propietario](https://admin.cobrario.com/) | Mismo negocio, usuario y contraseña que Caja |
| [Wallet y tienda](https://wallet.cobrario.com/) | Celular ficticio `0000000001` y PIN de prueba |
| [API · Estado](https://api.cobrario.com/readyz) | Debe devolver `environment: staging` y `ready: true` |

La contraseña está en `.tools/point-staging/owner.json` y el PIN en `.tools/point-staging/wallet.json` en el equipo de despliegue. Son archivos privados fuera de Git. Si cambias algún dato de acceso, actualiza el archivo correspondiente. La cuenta de comprador se creó una sola vez por entrada estándar mediante [el alta privada de staging](../../scripts/provision-staging-wallet.ts) con el servicio detenido y el contenedor sin red.

## Probar el flujo completo

Usa datos ficticios y verifica que las tres pestañas tengan el título **Staging**. Las páginas son públicas y el acceso a las cuentas requiere autenticación. El registro público, los proveedores externos y los pagos con tarjeta están deshabilitados.

1. Entra a Caja y Admin con el propietario. Comprueba que aparece la misma sucursal. Entra a Wallet con el comprador.
2. En Caja, crea un producto de prueba con existencias y abre una caja. Vincula al comprador con el QR de Wallet y registra una venta en efectivo.
3. Revisa el ticket en Wallet, las existencias en Caja y los indicadores de Admin. Si pruebas pedidos, activa la tienda y usa **Compartir tienda**. El enlace debe abrir `wallet.cobrario.com/#tienda/…`.
4. Para probar Flutter desde la raíz, conecta un dispositivo y ejecuta `sh mobile/run.sh --dart-define=POINT_POS_URL=https://api.cobrario.com`.

Las pruebas automatizadas se ejecutan desde la raíz del proyecto.

```sh
bun deploy/staging/verify.ts
bun deploy/staging/verify-web.ts
bun deploy/staging/check-membership.ts
```

La primera comprueba HTTPS, SQLite, permisos, cookies, sesiones, WSS, alta del dispositivo por 30 días, renovación de la sesión móvil y revocación al salir. Vincular una cuenta y consultar el saldo deja un registro de auditoría. La segunda compara con los archivos locales de la misma compilación y comprueba las redirecciones y la indexación.

La tercera comprueba el plan, la administración de cupones y la latencia de 24 consultas de inventario. La opción explícita `--create-example` crea una única campaña de prueba si falta y comprueba su cotización. No la repitas si el cupón ya se usó. La campaña inicial se creó para Plus, con dos meses gratis, un uso y una vigencia de 30 días. El código y la vigencia se consultan en **Admin → Cupones de suscripción**.

## Probar suscripciones

- En web y Mac entra en **Configuración → Planes y suscripción** o en **Inventario → Ver planes** con la cuenta de propietario. En Android usa **Más → Suscripción**. Selecciona Plus e ingresa el código. La cotización no descuenta usos. Si confirmas, el periodo reemplaza el actual para el negocio. Volver a Esencial conserva el historial y los canjes.
- La cuenta autorizada de plataforma se selecciona por negocio e identificador interno de usuario en [serve-staging.ts](../../scripts/serve-staging.ts). Si recreas el negocio con otro identificador, actualiza esa asignación de forma explícita. El perfil de distribución no recibe esta configuración ni habilita activaciones simuladas.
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

- IONOS apunta el dominio raíz y los cinco registros A de www, caja, admin, wallet y api a 66.179.241.24. Coolify termina HTTPS. Se conservaron los registros de correo.

### Acceso rápido y vinculación · 27 de diciembre de 2026 UTC

La API usa `point-staging:defb2082be49` en el puerto 4303. SQLite conserva el montaje `/data/point-staging/sqlite`. La imagen `point-web-staging:8718c6d42065` sirve los cuatro sitios en el puerto 8080. [El servidor web](web.ts) permite indexar solo la portada. El subdominio www redirige al dominio raíz mediante 308.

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

Genera los paquetes desde la raíz. Si solo cambian los clientes, basta con el paquete web. Para cambios de dominios comprueba también los orígenes de la API. La compilación de staging usa la entrada de propietario de Admin y deja intacto `dist/release`.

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

Si una prueba falla, vuelve a las etiquetas anteriores compatibles. Ante una migración incompatible, detén las escrituras y restaura el respaldo en otra ruta antes de cambiar el montaje.
