# Point · Staging

[Proyecto en Coolify](https://coolify.asaedrm.com/project/ee5glgyatg2nttqoaw3cxcil/environment/ajwy8vimhb261er5pfmvmj0f) · [Frontends](https://coolify.asaedrm.com/project/ee5glgyatg2nttqoaw3cxcil/environment/ajwy8vimhb261er5pfmvmj0f/service/dctvpsbvabx3xjgqecmvmrxm) · [Backend](https://coolify.asaedrm.com/project/ee5glgyatg2nttqoaw3cxcil/environment/ajwy8vimhb261er5pfmvmj0f/service/arzszjqlmokvbuqv3usjs8rb)

| Aplicación | Acceso de prueba |
| --- | --- |
| [Point · Caja](https://point-staging.asaedrm.com/) | Negocio `point-staging`, usuario `owner` |
| [Admin · Panel del propietario](https://admin-point-staging.asaedrm.com/) | Mismo negocio, usuario y contraseña que Caja |
| [Wallet y tienda](https://wallet-staging.asaedrm.com/) | Celular ficticio `0000000001` y PIN de prueba |
| [API · Estado](https://api-point-staging.asaedrm.com/readyz) | Debe devolver `environment: staging` y `ready: true` |

La contraseña está en `.tools/point-staging/owner.json` y el PIN en `.tools/point-staging/wallet.json` en el equipo de despliegue. Son archivos privados fuera de Git. Si cambias algún dato de acceso, actualiza el archivo correspondiente. La cuenta de comprador se creó una sola vez por entrada estándar mediante [el alta privada de staging](../../scripts/provision-staging-wallet.ts) con el servicio detenido y el contenedor sin red.

## Probar el flujo completo

Usa datos ficticios y verifica que las tres pestañas tengan el título **Staging**. Las páginas son públicas y el acceso a las cuentas requiere autenticación. El registro público, los proveedores externos y los pagos con tarjeta están deshabilitados.

1. Entra a Caja y Admin con el propietario. Comprueba que aparece la misma sucursal. Entra a Wallet con el comprador.
2. En Caja, crea un producto de prueba con existencias y abre una caja. Vincula al comprador con el QR de Wallet y registra una venta en efectivo.
3. Revisa el ticket en Wallet, las existencias en Caja y los indicadores de Admin. Si pruebas pedidos, activa la tienda y usa **Compartir tienda**. El enlace debe abrir `wallet-staging.asaedrm.com/#tienda/…`.
4. Para probar Flutter desde la raíz, conecta un dispositivo y ejecuta `sh mobile/run.sh --dart-define=POINT_POS_URL=https://api-point-staging.asaedrm.com`.

Las pruebas automatizadas se ejecutan desde la raíz del proyecto.

```sh
bun deploy/staging/verify.ts
bun deploy/staging/verify-web.ts
```

La primera verifica HTTPS, SQLite, orígenes, cookies, WebSocket, sesiones de las tres aplicaciones, acceso móvil y revocación. El vínculo y la consulta de saldo dejan constancia en la auditoría. No crean ventas ni modifican inventario. Sin `wallet.json` se omite la prueba de comprador. La segunda compara cada recurso HTTPS con `dist/staging` y exige la política de conexión de staging. Usa la misma compilación que se subió porque el precaché incluye la hora de compilación.

## Aislamiento y versiones

- El proxy dirige los tres dominios web al puerto interno 8080 de `point-web-staging`. [El servidor web](web.ts) selecciona los archivos según el dominio. El contenedor es de solo lectura y no monta SQLite. La política de contenido limita las conexiones al propio origen y a la API de staging por HTTPS y WSS.
- El host `api-point-staging.asaedrm.com` apunta al puerto interno 4303 de `point-api-staging`. Bun valida los [orígenes permitidos](origins.ts) y genera los enlaces públicos de Wallet. Rust escucha en loopback. SQLite persiste en `/data/point-staging/sqlite/point.sqlite` del VPS, con zona horaria `America/Mexico_City`. El respaldo previo al alta está en el mismo directorio, en `antes-web-6d8693.sqlite`. No se configuraron copias externas.
- Las imágenes locales del despliegue son `point-web-staging:6d86933efbbf` y `point-staging:95bb0cbb99ab`. Los contextos usados están en `/root/point-web-6d86933efbbf/web` y `/root/point-web-6d86933efbbf/api` en el VPS. El Dockerfile web final asigna los archivos al usuario bun. Para reconstruir usa el Dockerfile del directorio web o el del proyecto, pues el tar inicial precede a este ajuste. La API anterior era `point-staging:ecf03e409aec`.
- La promoción es manual. No hay automatización que bloquee la rama principal ni que publique pruebas en producción. Usa la revisión aprobada con los orígenes, credenciales y datos propios de producción. Evita trasladar el contenido de SQLite o las imágenes de staging.

## Publicar otro candidato

Genera los paquetes desde la raíz. Si solo cambian los clientes, basta con el paquete web. Para cambios de dominios comprueba también los orígenes de la API. La compilación de staging usa la entrada de propietario de Admin y deja intacto `dist/release`.

```sh
set -eu
umask 077
bun test tests
bun run test:backend
bun run test:release
bun scripts/release.ts --staging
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

Antes de migrar SQLite, genera una [copia verificada](../../backend/README.md#copia-y-recuperación) en una ruta privada nueva. Conserva la versión anterior. En **Point → staging** abre el servicio correspondiente, selecciona **Edit Compose file** y cambia la etiqueta de la imagen. Mantén la red aislada y los montajes de [Compose web](compose-web.yaml) y [Compose de la API](compose.yaml). Guarda, reinicia el servicio con la imagen local y verifica el estado de salud. Repite las pruebas y registra las versiones aprobadas.

Si una prueba falla, vuelve a las etiquetas anteriores compatibles. Ante una migración incompatible, detén las escrituras y restaura el respaldo en otra ruta antes de cambiar el montaje.
