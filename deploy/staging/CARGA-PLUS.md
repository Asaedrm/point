# Carga de Tienda personalizada y Caja · 27 de diciembre de 2026

El 27 de diciembre de 2026 la API Rust atendió **40 960 lecturas mixtas y 125 listados administrativos sin errores** en la corrida final. Para 10 000 tiendas y 16 solicitudes simultáneas, el percentil 95 fue de 0.715 ms en la tienda y 28.194 ms en Caja. El resultado mide lecturas locales con datos sintéticos. Se repitió el ensayo en el VPS, en un contenedor sin red. Las dos corridas miden ráfagas cortas.

## Primera corrida en Mac · Entorno y método

- Apple M1 de 8 núcleos con 16 GiB de RAM, macOS arm64 y Bun 1.4.3. Binario de Rust en modo release, SHA-256 `74ceb49eb40bcba859484bd0877a3236bda1b5944e05274fa5007c28f835ce83`.
- Un proceso de API, dos lectores SQLite, uno para tráfico de tienda y otro para Caja, y el escritor habitual. Conexión HTTP por la interfaz local en un puerto efímero. Sin llamadas al VPS ni a proveedores.
- Base desechable que crece por etapas. Un negocio Plus simulado, una sucursal, un propietario y una sesión por tienda. Cada sucursal tiene alias, perfil de texto, un día de estadísticas y 50 productos disponibles. Las pruebas validan productos, sucursal, visibilidad y ausencia del costo en el catálogo público.
- En cada combinación se descartan 128 solicitudes de calentamiento. Después se ejecutan 3 072 consultas a `POST /v1/store` y 1 024 lecturas autenticadas de `GET /v1/pos/snapshot` sin cursor. Se alternan códigos y sesiones. La concurrencia es el máximo de solicitudes pendientes entre ambos tipos. Los tiempos incluyen la transferencia y el análisis del JSON en el cliente. No hay reintentos.
- El listado de superadministración se mide por separado con 25 consultas secuenciales a `POST /v1/pos/shops/list` tras calentar. Cada respuesta incluye los primeros 50 negocios, métricas globales y reservas.
- En el ensayo preliminar con 2 048 solicitudes por combinación se agotó el tiempo de una lectura administrativa al llegar a 10 000 tiendas. El cliente de prueba ahora cancela su temporizador al finalizar cada petición y registra por separado los fallos del listado. No se reprodujo el incidente en la corrida completa. Su causa no quedó aislada.

## Mediciones locales en Mac

Las latencias se expresan en milisegundos. La columna de rendimiento suma respuestas correctas de ambos tipos por segundo. El p95 indica el tiempo dentro del cual terminó el 95 % de las consultas.

| Tiendas | Concurrencia | Tienda p50 | Tienda p95 | Caja p50 | Caja p95 | Respuestas/s | Errores tienda / Caja |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 100 | 8 | 0.456 | 0.649 | 9.723 | 13.551 | 2 727 | 0 / 0 |
| 100 | 16 | 0.441 | 0.648 | 19.881 | 27.909 | 2 810 | 0 / 0 |
| 500 | 8 | 0.485 | 0.752 | 10.547 | 15.683 | 2 577 | 0 / 0 |
| 500 | 16 | 0.458 | 0.706 | 20.148 | 30.715 | 2 711 | 0 / 0 |
| 1 000 | 8 | 0.445 | 0.687 | 9.297 | 15.167 | 2 821 | 0 / 0 |
| 1 000 | 16 | 0.481 | 0.648 | 21.396 | 27.243 | 2 723 | 0 / 0 |
| 5 000 | 8 | 0.414 | 0.499 | 8.321 | 9.385 | 3 318 | 0 / 0 |
| 5 000 | 16 | 0.493 | 0.721 | 21.522 | 28.745 | 2 622 | 0 / 0 |
| 10 000 | 8 | 0.416 | 0.487 | 8.345 | 8.630 | 3 322 | 0 / 0 |
| 10 000 | 16 | 0.452 | 0.715 | 18.597 | 28.194 | 2 860 | 0 / 0 |

| Tiendas | Productos | SQLite en bytes | Listado p50 | Listado p95 | Errores |
|---:|---:|---:|---:|---:|---:|
| 100 | 5 000 | 2 035 712 | 1.223 | 1.302 | 0 |
| 500 | 25 000 | 7 561 216 | 3.376 | 3.542 | 0 |
| 1 000 | 50 000 | 14 462 976 | 5.939 | 6.914 | 0 |
| 5 000 | 250 000 | 71 655 424 | 25.443 | 28.697 | 0 |
| 10 000 | 500 000 | 143 679 488 | 52.502 | 56.319 | 0 |

El proceso Rust alcanzó 18 481 152 bytes de memoria residente máxima y consumió 28.951 segundos de CPU acumulados durante toda la prueba, incluido el calentamiento. La caché del sistema operativo, el cliente Bun y la conexión de siembra quedan fuera de ese dato. El tamaño de SQLite se tomó después de consolidar y truncar el registro WAL de cada etapa.

## Interpretación de la prueba local

El tiempo de Caja crece con la concurrencia, mientras que el listado administrativo crece con el número de comercios que suma. Conviene vigilar ambos por separado. Para 10 000 tiendas, el archivo medido equivale a unos 14.4 kB por tienda. Esa cifra excluye fotos, históricos, respaldos y WAL activo. **Como estimación**, si todas usaran simultáneamente los máximos de logotipo y portada, 24 + 90 KiB de JPEG por sucursal equivaldrían a 152 KiB en base64, unos 1.56 GB adicionales para 10 000 sucursales antes del espacio de páginas de SQLite. Las consultas que incluyen la versión de perfil vigente evitan reenviar esas imágenes.

Cada tanda duró entre 1.2 y 1.6 segundos. Este ensayo permite comparar el costo de lectura y el crecimiento de la base. La medición excluye TLS, DNS, Traefik, gateway, tráfico móvil, WebSocket, subida de archivos, órdenes concurrentes, escrituras sostenidas y copias de seguridad. Antes de dimensionar producción conviene repetir durante un periodo prolongado en un entorno aislado equivalente al VPS, mezclando ventas, pedidos, imágenes y cambios de stock. Registrar p95 y p99 de Caja, colas de escritura, errores 429 y 503, presión de memoria, CPU, disco y transferencia.

## Reproducción

Desde la raíz del proyecto con Rust estable, el compilador de SQLite y Bun instalados, ejecutar los siguientes comandos. Cada ejecución usa credenciales sintéticas nuevas y elimina su directorio temporal al terminar.

```sh
cargo build --manifest-path backend/Cargo.toml --locked --release
mkdir -p .tools/plus
bun --no-env-file tests/plus-load.ts > .tools/plus/load.log
```

El registro local contiene los tamaños, p50, p95, p99, máximos, número de solicitudes correctas, errores y consumo del proceso. Los resultados varían con el equipo y la carga concurrente.


## Segunda corrida en el VPS de staging

El servidor compartido reportó 4 vCPU, 7 648 MiB de RAM, sin swap, 239 GiB de disco y unos 215 GiB libres. La API tiene un máximo de 1,5 CPU y 768 MiB. Los cuatro frontends comparten 0,75 CPU y 256 MiB. En dos observaciones puntuales, antes y después del cambio, la API marcó 78,12 y 134 MiB y el servidor web 6,5 y 7,08 MiB. Las muestras incluyen estados de calentamiento distintos. No permiten atribuir la diferencia al cambio ni medir los máximos.

El [ensayo](ops/rehearse.sh) creó una imagen nueva, migró una copia y ejecutó los generadores sin acceso a la red exterior ni a la base operativa. La prueba de lecturas usó una base sintética independiente y los mismos límites que la API, con el generador Bun dentro del mismo contenedor. En las dos concurrencias de la prueba se completaron **40 960 lecturas y 125 consultas administrativas, sin errores**. Estas son las filas de 16 solicitudes simultáneas.

| Tiendas | Respuestas mixtas/s | Tienda p95 ms | Caja p95 ms |
|---:|---:|---:|---:|
| 100 | 1 469 | 2,075 | 63,852 |
| 500 | 1 359 | 3,414 | 64,835 |
| 1 000 | 1 482 | 3,778 | 59,763 |
| 5 000 | 1 384 | 2,503 | 66,413 |
| 10 000 | 1 320 | 1,916 | 67,439 |

- A 10 000 tiendas el p95 del listado administrativo fue de 74,127 ms. El proceso Rust consumió 40,59 segundos de CPU y su máximo residente informado fue de 30 015 488 bytes. Se excluyen cachés de disco y los demás procesos.
- En otra prueba con ocho solicitudes concurrentes y cinco artículos por ticket se completaron 1 000 ventas aisladas. Se midieron 748 tickets/s y latencias p50, p95 y p99 de 9,866, 15,177 y 17,68 ms. El ensayo LAN produjo dos tickets por $30 MXN netos, stock cero y diferencia de caja cero.
- Tras desplegar, 24 lecturas HTTPS secuenciales de inventario por negocio dieron un p95 de 109,83 ms en La Veracruzana y 99,89 ms en Papel y Tinta. Estas sí incluyen la red, el proxy y la puerta de enlace. No se dirigió carga masiva al dominio público.

Para repetir la prueba aislada, genera `plus-load.js` con `bun build tests/plus-load.ts --target=bun --outfile=plus-load.js` en el paquete de ensayo antes de calcular sus huellas. El script monta el archivo de solo lectura en `/app/tests/plus-load.js` y conserva el resultado en `load.log`. Los datos del ensayo no deben publicarse como una garantía de capacidad sostenida.

## Presupuesto y punto de ampliación

La [estimación por escenario](../../INFORME-PLUS-STAGING.md#costos-y-capacidad) modela visitas, conexiones y almacenamiento por separado. El primer límite previsto de tiempo real son las 160 conexiones públicas del proceso, compartidas con Wallet. También hay un límite de 48 suscriptores por código y 256 conexiones totales. Una campaña concentrada en una sola sucursal puede alcanzar antes el límite individual. Un resultado de lectura rápido con 10 000 tiendas almacenadas no equivale a 10 000 tiendas conectadas.
