# Operación del piloto Plus

## Estado del 29 de diciembre de 2026 UTC

Las unidades de systemd se instalaron en el VPS de staging. Se ejecutaron los dos servicios y se comprobaron ambos temporizadores. La copia se cifra en el VPS con el certificado público del destinatario. La llave privada para restaurar permanece en la Mac de despliegue. Los avisos operativos quedan en el diario local. Falta definir quién los recibirá fuera del servidor y dónde replicar automáticamente las copias.

| Unidad | Frecuencia | Qué hace |
|---|---|---|
| `cobrario-staging-health.timer` | Cada 5 minutos | Comprueba HTTPS con estado 200 en API, App, Caja, Admin, Wallet y ambos alias. Comprueba salud de los dos contenedores, memoria por contenedor y disco de /data por debajo del 85 %, y copia cifrada reciente dentro de 27 h. |
| `cobrario-staging-backup.timer` | 04:10 UTC, persistente | Crea una copia saneada de SQLite, cifra con CMS AES-256-GCM, publica el archivo terminado y registra SHA-256. Rota los archivos de la tarea con más de 30 días completos según find -mtime +30. |

Los nombres de contenedores, montajes y dominios son exclusivos de staging. Si se recrean los servicios en Coolify hay que verificar esas referencias y la IP del proxy antes de reanudar la supervisión. El estado 200 de un alias indica que cargó el cliente web. Para comprobar si el catálogo debe estar disponible se usa `verify-pilot.ts --domains`.

### Cambios que requieren reinstalar las tareas

La revisión del repositorio añade controles que todavía deben instalarse y comprobarse en el VPS. La tarea de copia comprueba la base y el espacio libre en ambos destinos. Publica cada `pilot-*.cms` sin reemplazar archivos y guarda un `.cms.sha256` junto a él. La comprobación de salud verifica la copia más reciente, su huella y la hora UTC del nombre, además del certificado, el volumen de datos y el de archivos. Una copia vacía, dañada o con fecha futura o de hace más de 27 horas genera un error. Instala los dos scripts juntos y ejecuta una primera copia antes de comprobar la salud. Las copias antiguas sin huella adjunta se conservan para revisión manual.

La rotación de esta revisión solo retira archivos propios con huella verificada cuando superan la antigüedad indicada arriba y queda al menos una copia anterior verificada además de la nueva. Revisa las instantáneas sin cifrar y los archivos parciales después de una caída abrupta. Conserva la última copia sana y sus llaves. Una copia sin terminar nunca sustituye a otra. La réplica externa y el aviso de indisponibilidad del VPS siguen pendientes de configurar.

## Consulta y prueba operativa

Desde el VPS, con acceso administrativo autorizado, consultar las unidades y el diario. Una falla de conexión o de Docker puede quedar en el diario de la unidad aunque no haya entrada con la etiqueta de aplicación.

```sh
systemctl list-timers 'cobrario-staging-*' --no-pager
systemctl status cobrario-staging-{health,backup}.timer --no-pager
journalctl -u cobrario-staging-health -u cobrario-staging-backup --since today --no-pager
journalctl -t cobrario-staging --since today --no-pager
openssl x509 -in /var/lib/cobrario-staging/recipient.pem -noout -enddate
```

En caso de error preservar primero el último archivo sano. Revisar espacio, edad, destino, certificado y permisos. Para repetir manualmente la copia tras la corrección ejecutar `systemctl start cobrario-staging-backup.service` y después `systemctl start cobrario-staging-health.service`. Comprobar el resultado de ambas tareas. La tarea de copia tiene cerrojo exclusivo y exige una vigencia del certificado de al menos siete días. No reemplazar el certificado sin comprobar que su nueva llave puede restaurar una copia de prueba. Conservar las llaves antiguas durante toda la retención correspondiente.

## Ensayo e instalación

1. Preparar los archivos de [empaquetado](../README.md#publicar-otro-candidato) y añadir a una carpeta privada nueva `ops/{rehearse,install,health,backup}.sh`, los dos scripts `isolated-*.ts`, `recipient.pem` público y el [generador compilado](../CARGA-PLUS.md). Calcular SHA-256 para esos archivos en `SHA256SUMS` antes de transportarlos. Excluir las credenciales, la base y la llave privada. Verificar por un canal independiente la huella del paquete.
2. En una carpeta nueva de root con modo 0700, ejecutar `bash ops/rehearse.sh`. El ensayo construye las imágenes y hace una copia previa del volumen de staging usando el subcomando de Rust. Los ensayos de migración, ventas, LAN y lecturas usan contenedores sin acceso a la red exterior. Verificar `VERIFIED`, `LOAD_OK`, las filas y los errores en `load.log`, y comprobar `before.sha256`. El respaldo previo y la copia del ensayo contienen datos privados. Restringir su acceso y aplicar la retención que corresponda.
3. Para instalar las tareas se usa `bash ops/install.sh` desde la carpeta que contiene el certificado y el subdirectorio ops. Usa la revisión actual del repositorio que instala los ejecutables en `/usr/local/sbin` con su contexto de SELinux. La primera versión empaquetada intentaba ejecutarlos en el directorio de datos, donde el sistema lo impidió. No desactivar SELinux. El certificado existente debe coincidir. La instalación inicia una copia y una comprobación antes de habilitar los temporizadores.
4. Los archivos se escriben en `/var/lib/cobrario-staging/archives/pilot-*.cms`. Transferir una copia por canal privado, comprobar su SHA-256 con el del diario e imponer modo 0600. Proteger la llave por separado en un gestor con recuperación. Una copia diaria en el mismo disco no protege frente a la pérdida del VPS.

## Restauración verificada

Desde la raíz en la Mac y con Rust release ya compilado, este comando abre únicamente una copia temporal en un directorio nuevo. El script no monta el volumen del servidor. El archivo de ejemplo corresponde a la instantánea posterior al cambio de versión, anterior al nuevo perfil y al ticket de recuperación de Point.

```sh
umask 077
shasum -a 256 .tools/plus/pilot-b324f8.cms
OPENSSL_BIN=/opt/homebrew/opt/openssl@3/bin/openssl bun --no-env-file deploy/staging/ops/restore-check.ts .tools/plus/pilot-b324f8.cms .tools/plus/vault/restore.key
```

La huella comprobada fue `d93b6cb123ddb222c6da98da3e48d721ba0f4e4f4ef40a0b22954236169b7347`. Rust inició en una base independiente y se volvió a verificar su contenido. Integridad y claves foráneas correctas, 17 tickets, 42 productos, cuatro pedidos, cero sesiones reactivadas, cero dispositivos y cero mensajes en cola. Los 91 ms de la comprobación local excluyen la descarga, la creación del servidor y la recuperación de claves.

Para un incidente real, detener escrituras y guardar el estado más reciente antes de intervenir. Restaurar en una ruta nueva, validar los resultados y recuperar aparte los secretos de TOTP y proveedores. Conciliar por sucursal todos los tickets, reservas, pagos con referencia, pendientes de Point, cambios de plan y ventas aún en equipos LAN desde la instantánea. Nunca repetir cobros para completar faltantes. Rotar credenciales comprometidas. Validar permisos y sesión nueva y obtener confirmación de las diferencias antes del cambio de montaje. Mantener la versión anterior en cuarentena hasta validar el nuevo entorno. Si se pierde todo el VPS, solo contarán los respaldos ya transferidos y sus llaves. No hay un tiempo de recuperación integral medido ni una pérdida máxima garantizada.
