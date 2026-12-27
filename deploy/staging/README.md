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
```

La primera comprueba HTTPS, SQLite, permisos, cookies, sesiones, WSS, acceso móvil y revocación. Vincular una cuenta y consultar el saldo deja un registro de auditoría. La segunda compara con los archivos locales de la misma compilación y comprueba las redirecciones y la indexación.

## Despliegue de Cobrario

- IONOS apunta el dominio raíz y los cinco registros A de www, caja, admin, wallet y api a 66.179.241.24. Coolify termina HTTPS. Se conservaron los registros de correo.
- La imagen `point-web-staging:11ab92399931` sirve la portada y las tres aplicaciones en el puerto interno 8080. El servidor [web.ts](web.ts) separa los hosts. Solo la portada admite indexación. www redirige al dominio raíz mediante 308.
- La imagen `point-staging:11ab92399931` sirve la API en el puerto 4303 y reutiliza el binario de Rust de `point-staging:cca3473e028f` con el puente Bun actualizado. SQLite conserva el montaje `/data/point-staging/sqlite`. Antes del reinicio se verificó una copia en `antes-cobrario-11ab9239.sqlite` dentro de ese directorio. No hay una copia externa configurada.
- El paquete de esta publicación está en `/root/cobrario-11ab9239` en el VPS. Las imágenes anteriores son `point-web-staging:6d86933efbbf` y `point-staging:cca3473e028f`. Para revertir también deben restaurarse las rutas anteriores. No reemplazar la base de datos por la copia si hay operaciones posteriores.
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
