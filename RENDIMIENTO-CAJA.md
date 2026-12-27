# Rendimiento de Caja

Con 500 artículos, la mediana de la interacción más lenta del recorrido bajó de **352 a 112 ms en teléfono** y de **272 a 72 ms en tablet**. En el catálogo pequeño, la primera carga se hizo 40 ms más lenta en el teléfono y 24 ms más lenta en escritorio. Conviene repetir ambos casos en hardware real y con una muestra mayor.

## Qué cambió

- El catálogo construye un índice por sucursal y fecha. Incluye existencias disponibles, lotes vencidos, unidades reservadas, favoritos, categorías y búsqueda. Se invalida al recibir una actualización, guardar cambios, cambiar de sucursal o cerrar la sesión.
- En la venta aparecen hasta 36 tarjetas iniciales. **Ver más productos** agrega otras 36. La búsqueda y el escáner cubren todo el catálogo en cualquier momento. Las seis primeras imágenes tienen carga inmediata.
- Angular solicita por separado las secciones secundarias cuando se abren. El SDK de Firebase se carga al activar los avisos. El servicio de instalación de la versión web sigue precargando los recursos para el trabajo sin conexión.
- El servidor estático de staging comprime previamente HTML, CSS, JavaScript, SVG y manifiestos de al menos 1 KiB. Solo los fragmentos con identificador de contenido usan caché inmutable. Se excluyen la API y los datos del negocio.

## Comparación local

Cada celda muestra la mediana anterior y la posterior en milisegundos. Se hicieron tres repeticiones independientes por perfil y catálogo con Chrome 159.0.8154.113 en macOS arm64, una compilación Angular optimizada para el piloto local y la CPU limitada mediante DevTools. Los dos grupos se sirvieron con gzip. La comparación mantiene los datos de cada caso, con 20 productos de demostración o 500 productos y 500 lotes sintéticos.

| Perfil | Productos | LCP | Interacción más lenta | Tarea más larga |
| --- | ---: | ---: | ---: | ---: |
| Teléfono 360 × 740, CPU 6× más lenta | 20 | 552 → 592 | 96 → 96 | 327 → 378 |
| Teléfono 360 × 740, CPU 6× más lenta | 500 | 808 → 276 | 352 → 112 | 438 → 123 |
| Tablet 768 × 1024, CPU 4× más lenta | 20 | 404 → 356 | 64 → 64 | 236 → 201 |
| Tablet 768 × 1024, CPU 4× más lenta | 500 | 548 → 280 | 272 → 72 | 284 → 115 |
| Escritorio 1366 × 768, CPU sin limitar | 20 | 152 → 176 | 64 → 32 | 81 → 79 |
| Escritorio 1366 × 768, CPU sin limitar | 500 | 160 → 96 | 80 → 56 | 67 → 0 |

La mediana de CLS fue cero en todos los casos. LCP mide cuándo se mostró el elemento de contenido más grande. La interacción más lenta corresponde al máximo de los eventos de interacción observados por página, con umbral de 16 ms. Una tarea máxima de cero indica que no se registraron tareas de al menos 50 ms. Los cambios en el contenido que representa LCP, la actividad del equipo y el tamaño de la muestra limitan la comparación. El conjunto pequeño incluye historial simulado. Comparar cada fila consigo misma.

El tamaño inicial informado por Angular pasó de 762,87 a 550,89 kB. Los recursos JavaScript efectivamente transferidos durante el recorrido pasaron de 219 690 a 163 369 bytes comprimidos, un 25,6 % menos. Con la base sintética de 500 productos se redujo la creación inicial de tarjetas de 500 a 36.

## Repetir las mediciones

Requiere las dependencias bloqueadas, Node moderno con `Object.groupBy`, Chrome y Bun. Ejecutar desde la raíz. La aplicación usa `?demo=1` y los datos se generan en un perfil de navegador temporal. El servidor se limita a la interfaz local y se bloquea la red externa.

```sh
NG_BUILD_MAX_WORKERS=1 bun run ng build point --output-path dist/perf/point
node tests/performance-pos.cjs dist/perf/point/browser
cp .tools/perf-pos/records.json .tools/perf-pos/mediciones.json
POINT_PERF_RUNS=1 node tests/performance-pos.cjs dist/perf/point/browser --trace
bun test tests/sale-catalog.test.ts tests/inventory.test.ts
```

El script muestra las medianas y escribe registros y capturas por perfil en `.tools/perf-pos/`. Se puede elegir cualquier número impar de repeticiones. Con `--trace` guarda una traza adicional del teléfono con 500 productos para inspeccionar en DevTools. Conservar por separado los resultados de cada ejecución. Para comparar un artefacto anterior a la carga progresiva, indicar su carpeta de salida y añadir `--baseline` para omitir la comprobación específica de las 36 tarjetas.

En cada recorrido se añade un artículo, se busca por nombre, se captura un código, se comprueban las dos unidades del ticket y se abre la confirmación de cobro. Se comprueba el ancho de la página y la visibilidad del botón. Después de recoger métricas, el caso de 500 verifica la ampliación a 72 tarjetas y el escaneo del producto 500. Se probaron también la venta, devoluciones, operaciones, gestión, promociones, lectura con teléfono y ticket. `node tests/register-layout.cjs` usa la caja local en el puerto 4200 y cubre teléfono, tablet en ambas orientaciones, escritorio y una simulación del contenedor Tauri.

## Integridad de staging

Con la compilación de marketing disponible en `marketing/dist`, generar los clientes locales de staging y comprobar sus respuestas estáticas.

```sh
bun scripts/release.ts --staging
bun tests/staging-assets.ts
```

El ensayo comprueba la integridad byte a byte con y sin gzip, los tipos MIME de JavaScript, la política de caché, la exclusión de la API y los permisos de geolocalización y conexión a Firebase solo para Caja. Estos totales incluyen todas las imágenes y módulos del artefacto, también los que se cargan más tarde.

| Artefacto medido | Archivos | Bytes originales | Bytes con compresión negociada |
| --- | ---: | ---: | ---: |
| Caja | 79 | 1 970 852 | 981 893 |
| Wallet | 41 | 1 189 326 | 725 497 |
| Superadministración | 19 | 371 146 | 169 627 |

## Antes del piloto público

Repetir con dispositivos físicos de distintas gamas, WebView y Flutter nativo, red móvil limitada, sesión autenticada, API real de staging, instalación inicial del servicio de caché, reconexión y uso sostenido. Probar el arranque en frío, el primer acceso a cada sección diferida y la presión de memoria con inventarios reales. Las cifras anteriores describen el laboratorio local sin servicio de caché ni latencia externa. El INP y los percentiles de usuarios reales siguen pendientes de medición.
