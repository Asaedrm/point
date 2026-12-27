# Certificado de tiendas para staging

**Inactivo.** IONOS exige dar de alta el acceso a la API de esta cuenta. No se ha contratado el servicio, creado una clave, modificado DNS ni instalado nada en el VPS. Los enlaces de Wallet siguen disponibles con su política de Plus.

## Condición para activar

La autorización del operador y **una credencial restringida por el proveedor** son indispensables. IONOS documenta la habilitación de su API y las claves de acceso. En la documentación consultada no se acredita que una clave general pueda limitar sus cambios a un único TXT. Si IONOS solo ofrece permisos generales, mantener este procedimiento inactivo. [Acceso de IONOS](https://developer.hosting.ionos.com/docs/getstarted) y [API DNS](https://developer.hosting.ionos.com/docs/dns).

El operador debe verificar documentalmente que lego puede consultar la zona y leer, crear, actualizar y borrar **solo el TXT de `_acme-challenge.cobrario.com`**. Debe comprobar que no hay delegación CNAME inesperada ni otra automatización usando el mismo TXT. La comprobación local valida el archivo de autorización y su vínculo con la credencial. No puede demostrar por sí sola qué permisos concede IONOS. [Recomendaciones de Let's Encrypt](https://letsencrypt.org/docs/challenge-types/) y [proveedor IONOS de lego](https://go-acme.github.io/lego/dns/ionos/).

## Comprobación sin red

Desde esta carpeta, `python3 -B test_wildcard.py` usa directorios temporales, datos ficticios y dobles para procesos y certificados. Cubre permisos, enlaces simbólicos, cambio de credencial, exclusiones de hosts, preflight, separación de ensayos, renovación, fallo de validación y reversión. No ejecuta Docker, lego, ACME ni DNS.

## Preparación posterior a la autorización

En el VPS, como root, verificar Python 3.9+, OpenSSL 3, Docker, systemd y un binario oficial verificado de lego 5 en `/usr/local/bin/lego`. Se revisó la CLI de [lego v5.10.3](https://github.com/go-acme/lego/releases/tag/v5.10.3). La versión 5 usa `run` tanto para emitir como para renovar. No reutilizar un directorio de v4. [Migración de lego](https://go-acme.github.io/lego/migration/cli/index.html).

Desde una copia de esta carpeta en el VPS autorizado, instalar primero los archivos sin activar el temporizador.

```sh
install -d -m 0700 /etc/cobrario-wildcard /var/lib/cobrario-wildcard /usr/local/lib/cobrario-wildcard
install -m 0700 wildcard.py /usr/local/lib/cobrario-wildcard/
install -m 0644 cobrario-wildcard.service cobrario-wildcard.timer /etc/systemd/system/
systemd-analyze verify /etc/systemd/system/cobrario-wildcard.{service,timer}
systemctl daemon-reload
```

Aprovisionar mediante un canal seguro y fuera del repositorio dos archivos propiedad de root, sin enlaces, en `/etc/cobrario-wildcard/`.

- `ionos.key` con modo `0400` y el valor `prefijo.secreto` de la credencial dedicada. Solo lego recibe la ruta mediante `IONOS_API_KEY_FILE`. No montar esta carpeta en contenedores.
- `approval.json` con modo `0600`. El responsable registra la referencia real de la confirmación del proveedor en `providerEvidence`, el SHA-256 exacto del fichero en `keySha256` y la aceptación expresa de los términos de ACME. El siguiente ejemplo está deshabilitado. Una rotación exige revisar de nuevo los permisos.

```json
{
  "writeOnly": "TXT _acme-challenge.cobrario.com",
  "providerEvidence": "",
  "keySha256": "",
  "acceptTos": false
}
```

```sh
ctl=/usr/local/lib/cobrario-wildcard/wildcard.py
python3 -I -B "$ctl" preflight
```

La comprobación local exige Traefik 3.6 como root, el punto de entrada `https` en 443, lectura dinámica de `/traefik/dynamic`, montaje de la carpeta o de su padre desde `/data/coolify/proxy/dynamic` y red compartida con `point-web-dctvpsbvabx3xjgqecmvmrxm`. [Proveedor de archivos](https://doc.traefik.io/traefik/v3.6/reference/install-configuration/providers/others/file/).

Solo `/data/coolify/proxy/dynamic` admite la identidad gestionada de Coolify `9999:0` con modo exacto `0700`. También admite root sin escritura de grupo ni de terceros. Sus archivos de configuración, el subdirectorio TLS, los certificados, el estado ACME y las credenciales siguen exigiendo root. Detenerse ante diferencias y revisar la instalación sin alterar permisos de Coolify. La unidad conserva únicamente `CAP_DAC_OVERRIDE` para atravesar y escribir en ese directorio privado ajeno, con el sistema de archivos protegido y escritura delimitada por `ReadWritePaths`. [Capabilities de Linux](https://man7.org/linux/man-pages/man7/capabilities.7.html) y [aislamiento de systemd](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html).

## Emisión y activación controladas

1. Conservar la configuración previa de Coolify, las respuestas HTTPS de los servicios y los registros DNS actuales, incluida la ausencia o valor del comodín. Mantener apagado `POINT_STOREFRONT_DNS`. Comprobar que el servicio web y la API reconocen subdominios de tienda.
2. Ejecutar `python3 -I -B "$ctl" stage`. **Este paso ya realiza operaciones DNS reales** para el desafío temporal. Guarda la cuenta de ensayo en `/var/lib/cobrario-wildcard/stage` y no instala el certificado. Revisar la limpieza del TXT. [Entorno de ensayo de Let's Encrypt](https://letsencrypt.org/docs/staging-environment/).
3. Solo tras autorizar un certificado de confianza, ejecutar `python3 -I -B "$ctl" activate`. La cuenta real usa el directorio independiente `live`. Se verifica el SAN exacto, la pareja de claves, la vigencia y la cadena pública. La instalación cambia de forma atómica `cobrario-wildcard.yaml` tras guardar el par versionado en `cobrario-tls/`. La regla HTTPS de prioridad 1 excluye el dominio raíz y los servicios reservados. Conserva Host hacia `http://point-web-dctvpsbvabx3xjgqecmvmrxm:8080`. Los certificados se eligen por SNI antes de evaluar el host HTTP. [Reglas y prioridad](https://doc.traefik.io/traefik/v3.6/reference/routing-configuration/http/routing/rules-and-priority/) y [TLS de Traefik](https://doc.traefik.io/traefik/v3.6/reference/routing-configuration/http/tls/tls-certificates/).
4. Antes de modificar DNS, usar el alias de una tienda Plus de prueba y revisar tanto TLS como la respuesta de los servicios existentes. Sustituir el alias si ha cambiado. La siguiente comprobación usa HTTPS por loopback desde el VPS.

```sh
for host in laveracruzana www caja admin wallet api; do
  curl --silent --show-error --output /dev/null --write-out '%{url_effective} %{http_code} %{ssl_verify_result}\n' \
    --resolve "$host.cobrario.com:443:127.0.0.1" "https://$host.cobrario.com/"
done
```

5. Exigir TLS válido, servicios sin cambios y tienda correcta. Con autorización independiente, añadir solo el A comodín hacia la IPv4 verificada del VPS y AAAA únicamente si IPv6 funciona. Respetar registros específicos y de correo. Tras propagación verificar HTTPS, dos tiendas distintas, alias desconocido, pedidos, seguimiento y WSS. Activar `POINT_STOREFRONT_DNS=1` en el gateway para compartir los enlaces y volver a verificar.
6. Activar y comprobar la renovación.

```sh
systemctl enable --now cobrario-wildcard.timer
systemctl list-timers cobrario-wildcard.timer
journalctl -u cobrario-wildcard.service --since today
```

El temporizador comprueba dos veces al día con desfase aleatorio. lego decide cuándo renovar. Un fallo previo a la instalación conserva los archivos activos. Supervisar fallos de la unidad y alertar externamente si quedan menos de 14 días de vigencia o cambia la respuesta de los dominios de servicio. [Opciones de renovación](https://go-acme.github.io/lego/references/ref-flags/index.html) y [systemd.timer](https://www.freedesktop.org/software/systemd/man/latest/systemd.timer.html).

## Reversión

Desactivar `POINT_STOREFRONT_DNS`, volver a probar Wallet y restaurar solo el registro comodín previo. Esperar su TTL si es seguro conservar la ruta durante la propagación. Ante un incidente de seguridad retirar la ruta de inmediato.

```sh
systemctl disable --now cobrario-wildcard.timer
systemctl stop cobrario-wildcard.service
python3 -I -B /usr/local/lib/cobrario-wildcard/wildcard.py rollback
```

La reversión solo retira el fichero de enrutamiento reconocido. No requiere la clave de IONOS. Conserva los certificados protegidos, las cuentas ACME, las demás rutas, los pedidos y el inventario. Verificar de nuevo los servicios y el seguimiento por Wallet. Si hay sospecha de exposición, revocar credencial y certificado por los canales del proveedor.
