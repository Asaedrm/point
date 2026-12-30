# CI/CD y actualizaciones de Cobrario

El [flujo de GitHub Actions](../../.github/workflows/point.yml) está preparado para dos entornos. Cada destino requiere activación explícita. No cambia el VPS del piloto ni activa cobros reales. Las [condiciones para operar con clientes](../../PRODUCCION.md) siguen vigentes.

<a id="actualizar-a-sqlite-v5"></a>

<a id="actualizar-a-sqlite-v6"></a>

<a id="actualizar-a-sqlite-v7"></a>

<a id="actualizar-a-sqlite-v8"></a>

<a id="actualizar-a-sqlite-v9"></a>

<a id="actualizar-a-sqlite-v10"></a>

## Actualizar a SQLite v11

SQLite v11 incorpora [Point, proveedores, recompras, permisos de Wallet y canales](../../INTEGRACIONES.md). Antes de migrar, resuelve cobros, reservas y reembolsos abiertos. Una copia restaurada revoca los permisos de compra delegada y descarta los carritos sin confirmar y los enlaces de autofactura. Conserva las compras, los saldos y las órdenes. Comprueba las operaciones externas antes de reabrir cada sucursal. Las integraciones con proveedores requieren configuración independiente.

SQLite v10 incorpora [presentaciones, mayoreo y envases](../../INVENTARIO.md) y [compras, recepción parcial y pagos a proveedores](../../COMPRAS.md). Las existencias y las ventas anteriores conservan sus unidades y precios. Las compras históricas cerradas no generan deudas retroactivas. Ensaya una venta de paquete con piezas sueltas, un depósito con reembolso y una recepción parcial con pago desde el cajón. Compara el inventario, los saldos y el corte con la copia restaurada.

SQLite v9 añade las [tarifas por versión](../../backend/MEMBERSHIPS.md), pagos externos, aclaraciones, permisos de contacto y reservas para [fiar sin conexión](../../COBRO.md). Al actualizar desde v8 conserva los movimientos y las vigencias. Empieza sin avisos autorizados ni cupos reservados. Si el equipo ya usa v9, sincroniza los folios provisionales y libera sus reservas en el dispositivo original antes de un cambio de instalación. Los respaldos conservan las reservas del servidor, pero no contienen folios pendientes del equipo.

SQLite v8 conserva la libreta de v7 y añade [mostrador y cierre](../../MOSTRADOR.md). La migración reconstruye las ventas, devoluciones y cobros históricos a partir de sus registros. Los importes sin operador conocido se incluyen al consultar todo el equipo. La opción de equipo compartido empieza desactivada. El respaldo elimina también las autorizaciones temporales.

El nuevo contrato vincula cada movimiento de caja con la apertura `shiftId`. Las conciliaciones incluyen los importes `expected` que vio el operador. Una diferencia con el libro del servidor exige revisar el conteo. Los canjes también confirman versión de regla, producto y puntos.

1. Inventaría versiones y dispositivos por entorno. Sincroniza cada cola y verifica los recibos. Cierra los turnos ordinarios y los compartidos por LAN. Si quedan operaciones pendientes, conserva la instalación y sus datos para conciliarlas antes de continuar.
2. Detén escrituras. Guarda una copia cifrada y prueba la restauración en un directorio aislado con el binario candidato. Verifica el esquema, inicia la copia y ensaya venta, devolución, existencias, conciliación y corte. Compara saldos antes de autorizar el cambio.
3. El primer arranque de la API actualiza la base a v11. Las sucursales que ya usaban [Fiado](../../FIADO.md) conservan la configuración y los saldos. Las que aún no tenían la función empiezan con ella desactivada. Actualiza también Wallet. Prueba un cargo, un abono y una devolución en una copia aislada. Los respaldos nuevos pierden los códigos de vinculación pendientes y conservan los saldos. Si parte de un esquema anterior a v5 y encuentra cajas abiertas, conserva sus saldos y genera un identificador para cada apertura. Una operación atrasada sin turno válido recibe HTTP 409. Revisa su referencia con el propietario antes de registrar una corrección. Evita reasignar la operación a la nueva apertura.
4. Actualiza los clientes junto con la API. Verifica el entorno y la revisión de cada destino con `deploy/ci/verify.sh`. Producción exige `X-Point-Environment: production` en las peticiones del POS. El piloto corresponde a staging. Un HTTP 412 exige revisar el canal, el dominio y la versión instalada. Conserva las colas de cada entorno por separado.
5. Para revertir, mantén bloqueadas las escrituras y conserva la base migrada. Usa una revisión compatible con v11. Si hace falta recuperar la copia anterior, restáurala aparte y concilia cualquier movimiento posterior antes de cambiar de base. Los binarios de v3, v4, v5, v6, v7, v8, v9 o v10 no pueden abrir el volumen actualizado.

Desde SQLite v6 existe la [conciliación manual de membresías](../../backend/MEMBERSHIPS.md). Se mantiene desactivada de forma predeterminada. Solo una instancia de distribución sin ensayos ni Wallet demo, con titular configurado y `POINT_MEMBERSHIP_SETTLEMENTS=1`, ofrece el cotejo. Un CSV por sí solo no activa planes. Desactivar la opción aplica el plan Esencial mientras esté apagada.

Los perfiles de CI leen los archivos incluidos en Git. Para probar localmente fuentes nuevas sin modificar el índice, ejecuta ambos comandos desde la raíz. Antes de publicar comprueba que la revisión incluya todas las fuentes y repite la generación en un checkout limpio sin el parámetro local.

```sh
bun --no-env-file deploy/ci/profile.ts staging "$(mktemp -d)/fuentes" --working-tree
bun --no-env-file deploy/ci/profile.ts production "$(mktemp -d)/fuentes" --working-tree
```

## Publicar desde Actions

Para staging selecciona la rama `staging` y el destino `staging`. Si la rama predeterminada aún muestra el flujo antiguo, usa GitHub CLI con el archivo de la rama de pruebas. Para publicar solo escritorio en la revisión que ya sirve la API, ejecuta el siguiente comando con una versión nueva.

```sh
gh workflow run point.yml --repo Asaedrm/point --ref staging -f target=staging -f desktop_version=0.4.3
```

Omite `desktop_version` para repetir el despliegue de servicios. La ruta de producción exige promoción de la misma revisión a `main` y una activación independiente.

| Acción | Resultado |
| --- | --- |
| Pull request o ejecución con `check` | Ejecuta las pruebas y compila ambos perfiles sin secretos de publicación. Los demás pushes de ramas pasan por Gitleaks. |
| Push a `staging` con `STAGING_ENABLED=true` | Publica automáticamente los servicios de staging después de las pruebas. |
| `staging` o `production` con versión vacía | Publica API, Caja, Wallet, Admin y portada. Producción exige una rama protegida y la misma revisión en staging. |
| `staging` o `production` con versión como `0.4.0` | Publica solo el escritorio macOS. Los servicios del destino deben tener el SHA de la rama del destino. Producción exige que esa misma versión y SHA ya se hayan publicado en el canal de escritorio de staging. |

Para publicar todo, sigue el orden **servicios de staging → escritorio de staging → probar → servicios de producción → escritorio de producción**. Cada nueva entrega de escritorio requiere una versión superior a la anterior, comenzando por una mayor que `0.3.0`. Deja vacío el campo para cambios exclusivos del servidor. La distribución en tiendas de Flutter queda fuera de este flujo. Sí se ejecutan su análisis y pruebas.

Las pruebas de secretos, Rust, Flutter, navegador, Tauri y empaquetado corren en paralelo. Los PR que reciben nuevos commits cancelan su ejecución anterior. CI reutiliza dependencias y el binario Linux probado. Los clientes y el puente se compilan por entorno porque sus orígenes y políticas difieren. Se prueba cada pareja de contenedores con datos efímeros. Solo el trabajo de registro puede escribir en GHCR. La clave de despliegue permite solicitar imágenes por digest, sin elegir comandos ni rutas. El servidor verifica las etiquetas de entorno y revisión. La verificación final por HTTPS exige el SHA de la API y de los cinco destinos web, además del aislamiento CORS.

## 1. Separar el piloto

| Recurso | staging | production |
| --- | --- | --- |
| Dominio raíz | `staging.cobrario.com` | `cobrario.com` |
| Subdominios | `app`, `caja`, `wallet`, `admin`, `api`, `www` bajo `staging.cobrario.com` | Los mismos bajo `cobrario.com` |
| Puertos de API y web en loopback | 14303 y 18080 | 24303 y 28080 |
| Datos en el host | `/srv/cobrario/staging` | `/srv/cobrario/production` |
| Identificador macOS | `com.cobrario.staging.pos` | `com.point.tienda` |

**El piloto existente ocupa los dominios de la columna de producción.** Conserva su servidor y sus datos mientras preparas el staging nuevo. Usa DNS y certificados para la raíz y sus subdominios en cada entorno. Aísla bases, proveedores de correo, Firebase, dominios sociales, llaves y copias. Configura cada alias de tienda en el proxy del entorno correspondiente solo después de comprobar DNS, TLS y permisos. Las rutas generadas incluyen únicamente los portales de la tabla.

Antes de cambiar el tráfico, cierra los turnos compartidos, sincroniza las ventas y comprueba que ningún dispositivo tenga pendientes. Respalda el piloto, revoca sesiones de prueba, retira las rutas antiguas y vuelve a configurar los clientes de prueba. Las instalaciones anteriores de Tauri y Flutter y las PWA del piloto todavía pueden apuntar a `api.cobrario.com`. No dejes que sigan enviando operaciones allí al abrir producción. Prueba los perfiles nuevos con datos ficticios y conserva las claves TOTP de las bases que se vayan a restaurar. La comprobación previa rechaza una API de producción que siga informando `staging`.

Para [Flutter](../../mobile/README.md), `bun run mobile:pilot` conserva el acceso al piloto anterior. `bun run mobile:staging` y `bun run mobile:production` comprueban el destino nuevo antes de lanzar Flutter. Verifica por separado la configuración de mensajería y la firma de cada aplicación móvil.

## 2. Preparar los hosts

Usa Linux x86_64 con Docker Engine, Compose con `env_file.format: raw`, OpenSSH, sudo, Python 3.9 o posterior, OpenSSL 3 y minisign. Se recomienda un host por entorno. La configuración también separa directorios, redes, usuarios y puertos en un mismo servidor. El servidor necesita acceso de lectura a los paquetes privados `ghcr.io/asaedrm/point-<entorno>-api` y `-web`. El trabajo de despliegue transmite su token efímero de lectura por la entrada estándar del comando SSH. Docker lo usa en un directorio privado temporal que se elimina antes de iniciar los contenedores. No guardes credenciales del registro en Compose.

1. Para cada destino, genera dos pares Ed25519 exclusivos de automatización. Conserva las privadas en los secretos de ese entorno de GitHub. En el servidor reúne las públicas OpenSSH en `services.pub` y `desktop.pub`, y el certificado público de cifrado de respaldos en `recipient.pem`. Guarda la llave de descifrado fuera del host.
2. Revisa los archivos de este directorio. Desde una copia de confianza del repositorio, ejecuta en el host de staging los comandos siguientes. Repite con `production` y sus propios archivos al preparar ese destino. El instalador crea usuarios del sistema con comando fijo, permisos limitados de sudo y sin acceso general al socket de Docker. Se detiene si el directorio ya existe.

```sh
channel=staging
sudo bash deploy/ci/install.sh "$channel" /ruta/privada/publicas-staging
sudo docker network create "cobrario-$channel-proxy"
python3 -B deploy/ci/proxy.py "$channel" > "/tmp/cobrario-$channel.yaml"
```

3. Configura el proxy. En Coolify, conecta el contenedor de Traefik a la red externa `cobrario-<entorno>-proxy` de forma persistente. Revisa la salida de [proxy.py](proxy.py) y los certificados antes de añadir ese archivo al proveedor dinámico. Requiere el punto de entrada `https`. Evita routers duplicados con el piloto. Como alternativa, un proxy del host puede usar los puertos locales de la tabla. Conserva `Host`, `Origin`, cookies y WebSocket. Excluye la API y `latest.json` de la caché. Comprueba que la URL de la API responda por TLS incluso antes del primer despliegue. Durante el corte inicial se admite un origen aún sin servicio con HTTP 404, 502 o 503.
4. Completa `/etc/cobrario/<entorno>/runtime.env` con permisos 0600. El instalador crea una clave TOTP nueva para una base vacía. Resguárdala antes del primer arranque. Define los demás parámetros privados de [identidad](../../ACCESO.md) y del operador. La API de producción rechaza el directorio `pilot`, los indicadores de demo y las credenciales de prueba de Mercado Pago. El staging vacío puede arrancar sin proveedores. Para integrar servicios de ensayo crea un [perfil independiente](../staging/README.md) en `/srv/cobrario/staging/sqlite/pilot`, UID 10001, directorio 0700 y archivos 0600. Configura solo destinatarios autorizados para ensayos. No copies el perfil a producción.
5. Verifica que SELinux, si está activo, permita los montajes de la base y de las actualizaciones para esos contenedores. Mantén los directorios de despliegue y los comandos SSH bajo control de root. Las nuevas versiones de `receive.py` y `compose.yaml` se instalan tras revisión administrativa en `/etc/cobrario/<entorno>/`. La CI carece de permiso para sustituirlos.

Al aprovisionar un entorno **nuevo**, `install.sh` deja una autorización de un solo uso en `/etc/cobrario/<entorno>/allow-init`. El receptor la consume antes de ejecutar `point-api init` en un contenedor sin red. Exige que no haya historial, copias ni archivos de SQLite. Solo admite el directorio de configuración `pilot` de staging. Si falla el primer arranque, averigua qué se llegó a escribir antes de intervenir. La ausencia de una base después de un reinicio detiene el arranque. **Nunca crees la autorización para reparar un host con datos**. Conserva las evidencias y recupera una copia en un entorno separado.

## 3. Configurar GitHub

Protege `main`, exige revisión de cambios, especialmente de workflows y scripts de despliegue, y marca **Pruebas y compilación** como control obligatorio. Crea previamente dos [GitHub Environments](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments) llamados exactamente `staging` y `production`. Limita `staging` a su rama homónima y `production` a la rama protegida `main`. Evita forzar actualizaciones o eliminar la rama de staging. Exige revisión independiente para `production`, impide la autoaprobación y el bypass. Comprueba que el plan de GitHub permita esas protecciones antes de activar producción. La aprobación la controla GitHub. Usa [permisos mínimos para Actions](https://docs.github.com/en/actions/reference/security/secure-use).

| Dónde | Configuración |
| --- | --- |
| Variables de repositorio | Activa `STAGING_ENABLED=true` tras preparar staging. Activa `PRODUCTION_ENABLED=true` solo tras separar el piloto y ensayar restauración. Para detener publicaciones, desactiva los indicadores y revisa ejecuciones que ya estén en curso. |
| Variables de cada Environment | `DEPLOY_HOST` es el nombre DNS o IPv4 SSH sin usuario ni puerto. Para escritorio añade `TAURI_UPDATER_PUBLIC_KEY`. En producción también se requieren `APPLE_TEAM_ID` y `APPLE_SIGNING_IDENTITY`. |
| Secretos de cada Environment | `SERVICES_SSH_KEY`, `DESKTOP_SSH_KEY` y `SSH_KNOWN_HOSTS`. Verifica la huella por un canal independiente y guarda la línea completa de known_hosts para `DEPLOY_HOST` en el puerto 22. |
| Secretos de escritorio de cada Environment | `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Solo producción requiere `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_ID`, `APPLE_PASSWORD`. |

## 4. Firmar y probar el escritorio

Genera un par de firma de actualizaciones **diferente para cada canal** con la [CLI de Tauri](https://v2.tauri.app/plugin/updater/). Usa una carpeta privada fuera del repositorio y una contraseña robusta. Conserva una copia protegida. La clave privada de actualización es distinta del certificado de Apple y de las dos llaves SSH.

```sh
umask 077
bun run tauri signer generate -w /ruta/privada/staging.key
openssl base64 -d -A -in /ruta/privada/staging.key.pub -out /ruta/privada/updater.pub
```

Usa el contenido original de `.key.pub` como variable pública de GitHub y el de `.key` como secreto privado. Instala **solo** el archivo público decodificado `updater.pub` para minisign en `/etc/cobrario/<entorno>/updater.pub`. Comprueba que empiece por `untrusted comment: minisign public key`. Para [firma y notarización de macOS](https://v2.tauri.app/distribute/sign/macos/), usa el certificado Developer ID Application exportado como P12 en base64, su contraseña, el nombre completo de la identidad, Team ID, Apple ID y una contraseña específica de aplicación.

La compilación reutiliza Caja del artefacto probado e incluye la clave pública y el canal. El trabajo comprueba la firma, el identificador, la versión y ambas arquitecturas. Staging usa firma ad hoc de macOS y una firma Tauri obligatoria para cada actualización. Gatekeeper puede advertir sobre la instalación inicial. Producción exige además Developer ID, equipo y notarización de Apple. El servidor comprueba el paquete con minisign y publica al final el manifiesto `https://app.<dominio>/desktop/<entorno>/latest.json`. La aplicación rechaza redirecciones, versiones anteriores, cambios de canal y descargas mayores de 128 MiB.

**La primera instalación es manual.** Descarga el archivo del enlace de Actions, descomprímelo y mueve la aplicación a Aplicaciones. El empaquetado local de demostración sigue sin consultar actualizaciones. Ensaya en staging con dos versiones consecutivas. Al abrir Cobrario, al reconectar y de forma periódica se buscan versiones nuevas. Pulsa el icono de descarga en el acceso o la barra superior. Con ventas activas o cambios pendientes, primero termina o sincroniza la operación. Con la caja libre se muestra el avance, se comprueba la firma y la versión, se instala y se reinicia. Confirma los datos locales y el nuevo número de versión.

### Descarga y reanudación en staging

El canal mantiene el archivo universal y los campos `platforms` para el instalador inicial y los clientes antiguos. Desde la versión 0.4.2, la aplicación elige el paquete de `native` correspondiente a su arquitectura cuando el manifiesto lo incluye. Una instalación anterior necesita actualizarse una vez con su descargador original.

En staging, la compilación genera tres paquetes desde el mismo binario universal. Tauri firma por separado cada archivo. El receptor exige las tres firmas y la versión antes de publicar el directorio y sustituir el manifiesto. Para actualizar un host antiguo instala el receptor revisado, conserva los permisos y despliega el servicio web antes de enviar paquetes nuevos. Solo el canal de pruebas admite la nueva secuencia de tres archivos. El despliegue comprueba las respuestas completas y parciales por HTTPS.

El cliente consulta el manifiesto al instalar y solicita hasta ocho intervalos de 512 KiB simultáneamente. Cada intervalo se guarda en el caché de la aplicación, en `desktop-updates-v1`. Si se corta la transferencia, se pide el primer byte pendiente de cada parte. Tras agotar los reintentos automáticos, pulsa **Reanudar**. Si cierras la app, vuelve a pulsar el icono al abrirla. Un cambio de URL o firma invalida el avance anterior. Una descarga sin soporte de rangos se procesa como archivo completo. La firma y la versión se verifican sobre el archivo final antes de instalar. Ningún fragmento se ejecuta.

## Copias periódicas y recuperación

Antes de sustituir los servicios, el receptor solicita una copia consistente y saneada a la API en ejecución. La imagen entrante ejecuta `point-api verify` sobre esa copia de solo lectura, sin red y sin montar la base original. Si falta espacio, falla el certificado, la API está caída o la instantánea es incompatible, se detiene el cambio. Se publican un archivo CMS cifrado y un manifiesto JSON con fecha en el nombre, entorno, tamaño y huellas. El receptor y los trabajos periódicos comparten el mismo cerrojo. El primer despliegue en un host nuevo es el único que puede iniciar sin esta copia.

Para activar las tareas horarias se necesita un host Linux con systemd, un despliegue sano y la versión revisada de `receive.py` instalada por el administrador. Reserva espacio para **24 copias completas diarias**, más las previas a cada despliegue y el espacio de trabajo. Define antes un responsable de alertas, retención y réplica fuera del host. El instalador ensaya una copia y una comprobación. Se detiene si ya existen las unidades. Ejecuta desde un checkout revisado en el host correcto.

```sh
channel=staging
sudo bash deploy/ci/install-backups.sh "$channel"
sudo systemctl list-timers "cobrario-$channel-db-*" --no-pager
sudo journalctl -u "cobrario-$channel-db-*" --since today --no-pager
```

La tarea `scheduled` corre al minuto 10 UTC y `check` al 40. Esta última falla si falta la base, el certificado vence en menos de siete días, queda poco espacio o la última copia programada está dañada, tiene fecha futura o supera 150 minutos de edad. Un despliegue reciente no oculta un fallo del temporizador. Ambas tareas se pueden ejecutar con `sudo python3 -I -B /etc/cobrario/$channel/receive.py "$channel" scheduled` y el mismo comando con `check`. Los avisos quedan en el diario local. Conecta un monitor externo para detectar también la caída del servidor. Tras una interrupción revisa si hay instantáneas sin cifrar, temporales ocultos `.point-backup-*` o archivos parciales en `sqlite/` y `backups/`. Un temporal que quedó a medio generar puede incluir sesiones sin revocar. Restringe su acceso mientras evalúas la recuperación.

**No hay borrado ni transferencia automática en estos hosts.** Replica cada par `.cms` y `.json` de `/srv/cobrario/<entorno>/backups/` a un destino independiente con acceso restringido y versiones protegidas. Comprueba por separado las huellas al transferir y la restauración antes de aplicar la retención. Conserva las llaves de descifrado y TOTP y los secretos de proveedores por separado. Perder el servidor puede perder también todas las copias locales. Una huella junto al archivo ayuda a detectar corrupción accidental y no demuestra autenticidad.

Ensaya en una máquina aislada con OpenSSL 3, el par de archivos bajo su nombre original, llave privada local y binario de confianza. Exige permisos 0600 en el archivo cifrado y la llave. El siguiente ejemplo usa una ruta ilustrativa. La orden comprueba las huellas de ambos archivos de datos, descifra en un directorio temporal privado y ejecuta `point-api verify` sin conexión a la API. Verifica integridad, esquema y referencias de SQLite. El directorio se elimina al terminar.

```sh
python3 -I -B deploy/ci/receive.py restore-check staging \
  /ruta/aislada/scheduled-1798761600000000000.cms \
  /ruta/privada/restore.key backend/target/release/point-api
```

Además de esta prueba, ensaya el arranque de la versión elegida y compara saldos, pedidos y ventas con tus registros independientes. Para copias anteriores sin manifiesto consulta la [guía de la API](../../backend/README.md).

## Incidentes y comprobación local

Ante una pérdida de datos detén las escrituras y conserva juntos la base y sus archivos auxiliares de SQLite antes de trabajar sobre una copia. Una API caída impide tomar la copia previa al despliegue. En ese caso prueba primero la versión conocida sobre una réplica privada y verifica la causa del fallo. Restaura en un directorio nuevo y valida controles y ventas antes de cambiar el montaje. Concilia las operaciones posteriores a la instantánea con los dispositivos y las referencias del proveedor. Nunca reenvíes cobros para resolver discrepancias. Un servidor SQLite único puede interrumpir la conexión.

Revisa `current.json`, `previous.json` y `backups/` bajo el directorio de datos. Ante una migración fallida bloquea escrituras, conserva la base posterior y prueba la reparación o la revisión anterior en una copia aislada. Tras confirmar compatibilidad, un administrador puede invocar localmente el receptor con el SHA y los digests de la revisión compatible. No restaures automáticamente sobre ventas nuevas. Para retirar una actualización de escritorio, aparta `latest.json` y publica la corrección con una versión superior. No sobrescribas los paquetes anteriores.

```sh
bun install --frozen-lockfile --ignore-scripts
bun --no-env-file test tests
python3 -B tests/ci-receive.py
cargo test --manifest-path src-tauri/Cargo.toml --locked
bun run build:point
node tests/desktop-update.cjs
```

Para reproducir el empaquetado desde un checkout limpio usa `bun --no-env-file deploy/ci/profile.ts staging work`, entra en `work`, instala con el lockfile y ejecuta `bash deploy/ci/package.sh staging`. El directorio debe ser nuevo. La opción local `--working-tree` incluye fuentes aún sin seguimiento. Las pruebas del receptor usan datos temporales. Instala minisign para ejecutar también la prueba de firma real.


## Pruebas del actualizador en macOS

En una sesión con escritorio, con Bun y las dependencias de Cargo disponibles localmente, ejecuta ambas variantes. Compilan dos aplicaciones temporales con identidad propia, un servidor HTTPS local y llaves desechables. La segunda altera la descarga inicial y exige que la aplicación rechace la firma antes de permitir el reintento.

```sh
python3 -B tests/desktop-e2e.py --clean
python3 -B tests/desktop-e2e.py
```
