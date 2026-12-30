# Cobrario · Soporte e inventario en staging

> Este informe describe la versión anterior a la separación de portales. Consulta la [guía vigente de acceso](ACCESO.md) y los [canales de soporte](admin/SOPORTE.md#guías-de-ayuda-y-seguimiento) antes de seguir las rutas de este documento.

**29 de diciembre de 2026** · [Caja](https://caja.cobrario.com/) · [Admin](https://admin.cobrario.com/#soporte) · [Estado de la API](https://api.cobrario.com/readyz)

## Recorrido de prueba

Usa el comercio **piloto-granel** y el usuario **propietario**. La contraseña está en el archivo local privado `.tools/point-staging/hosted/piloto-granel.json`. Si ya tenías Caja abierta, verifica que no queden cambios pendientes y recarga la página. La sucursal Centro quedó con la caja abierta y un fondo de $50.00. Usa únicamente información ficticia.

| Artículo | Existencia al terminar | Precio | Qué puedes probar |
|---|---:|---:|---|
| Arroz a granel | 1.450 kg | $79.90/kg | Buscar por nombre o leer la etiqueta. Con 375 g debe mostrar $29.96. |
| Aceite a granel | 1.750 L | $48.00/L | Buscar por nombre sin código. Con 250 ml debe mostrar $12.00. |
| Bolsa sin código | 2 piezas | $4.00/pieza | Vender por nombre o asignar un código desde Inventario. |

1. En **Inventario**, filtra por **Sin código de barras**. Prueba **Nuevo producto** sin llenar el código. Elige pieza, kg o L al crear el artículo. La unidad se conserva para proteger el historial.
2. En **Punto de venta**, agrega arroz por gramos y verifica el importe de la tabla. Si cobras en efectivo simulado, podrás localizar la venta con el folio y probar una devolución parcial. El ticket de arroz de la prueba inicial ya se devolvió por completo.
3. En **Etiquetas de barras**, selecciona el arroz o asigna un código a la bolsa. Personaliza encabezado, precio y formato. Imprime el PDF al 100 % sin ajustar a la página. Los códigos generados son internos de la sucursal.
4. Abre **Ayuda y soporte** con F1 o entra en la [guía de granel de Admin](https://admin.cobrario.com/#soporte?modulo=bulk). Crea un caso con el propietario. Abre otra ventana privada con el acceso de operador de `.tools/point-staging/hosted/super-admin.json`. Toma el caso, agrega una nota interna y responde. Actualiza la conversación del comercio y verifica que solo aparezca la respuesta pública. También puedes reabrir el caso resuelto del ensayo.

## Qué se verificó

| Área | Evidencia |
|---|---|
| Migración | En una copia sin red se compararon los 68 artículos, 122 ventas, 2 casos y 2 turnos LAN antes y después de pasar de v2 a v3. Se conservaron identificadores, existencias, precios, costos, códigos, importes, abonos y registros de turnos. Pasaron la integridad y las claves foráneas. |
| Carga aislada | Pasaron el ensayo de 1 000 tickets, la prueba LAN con dos ventas y diferencia de corte cero, y la carga de lecturas de la tienda. No se generaron esos tickets en la base activa. |
| Caja y sincronización | Chrome creó tres artículos sin código, cobró 375 g de arroz y 250 ml de aceite, y devolvió el arroz en dos partes de 125 g y 250 g. El arroz pasó de 1.250 kg a 0.875 kg y regresó a 1.250 kg. Una entrada de 250 g y el conteo físico dejaron 1.450 kg. Se generó y volvió a leer el código del arroz en otra sesión. |
| Conciliación | En la base activa se verificaron $41.96 de ventas y $29.96 devueltos. El neto de $12.00 más el fondo da $62.00 esperados en caja. Integridad correcta en v3, sin referencias rotas. El cliente Flutter leyó los saldos, el código, los importes y las dos devoluciones desde staging. |
| Etiquetas | Se verificaron la vista previa y el tamaño de ambos PDF. Apple Vision y un lector independiente basado en las tablas de Code 128 recuperaron el valor exacto del arroz a partir de las barras. Se evaluaron la etiqueta A4 a 300 ppp y la térmica de 58 × 40 mm a 203 y 300 ppp. |
| Soporte | En staging se recorrieron guía, apertura, filtros, asignación, escalamiento, nota privada, primera respuesta, resolución, reapertura y cierre. Otro negocio no pudo ver el caso ni consultarlo por identificador. El operador fue el superadmin existente. En un entorno local aislado se probó además la transferencia entre especialista y administrador. |
| Regresión | Se cotejaron 147 archivos de Caja, Wallet y Admin con la compilación local. Pasaron portada, enlaces, HTTPS, políticas de origen, sesiones web y móviles, WSS, revocación, permisos, membresías, cupones sin canje, informes Plus, tiendas y carrito sin enviar pedidos. Se revisó la tienda de 320 a 1 366 px. |

La configuración de staging ahora lee la lista privada opcional de especialistas. Se mantuvieron los permisos existentes. Durante el reinicio se observaron respuestas 503 transitorias. Después pasaron los seis controles HTTPS y ambos contenedores quedaron saludables. Una primera prueba de acceso de La Veracruzana agotó la espera. El registro agregado mostró una solicitud limitada y cero fallos internos en ese periodo. Se separó la comprobación HTTP del acceso de la espera de la pantalla y las dos repeticiones pasaron. No se relajaron los límites de acceso.

Queda un turno del 26 de diciembre en **point-staging → Pruebas LAN**, del piloto anterior. Está vencido y tiene una venta sincronizada. Se conservó para que el equipo que lo abrió pueda conciliar su cola y cerrarlo. No afecta a Centro. No se probaron impresora, lector físico, báscula ni instalación de los binarios en equipos. No se enviaron campañas ni se hicieron cobros bancarios.

## Artefactos y recuperación

- Las [imágenes activas y sus huellas](deploy/staging/README.md) corresponden a Caja, Admin, Wallet, portada y API del piloto. En la Mac de despliegue, `.tools/staging-native-uZ125l44/` contiene las etiquetas, el APK de depuración de Android ARM64 y el ZIP de macOS Apple Silicon con firma local sin notarización. Ambos clientes conservan la versión 0.3.0. Se verificaron firmas y `SHA256SUMS`. Actualiza los clientes antes de vender a granel y sincroniza cualquier cola antes de cambiar de instalación.
- En el servidor, `/root/cobrario-8d88fa2b39c5/` conserva el ensayo y la copia anterior `pre-granel-v2.sqlite`. La tarea de respaldo posterior generó `pilot-20261229T080923Z.cms` en el directorio privado de archivos cifrados. Las tareas de respaldo y salud comunicaron éxito. El ensayo de migración usó la copia v2. No se descifró el nuevo archivo CMS en esta ejecución.
- Si se requiere recuperar la API, suspende escrituras, guarda el estado v3 y prueba la restauración en otra ruta siguiendo la [guía operativa](deploy/staging/ops/README.md). La API anterior rechaza v3. Antes de volver a v2 hay que conciliar ventas, devoluciones, turnos y casos posteriores, incluidos los datos de granel que la versión anterior no representa.

## Repetir las comprobaciones

Las pruebas de inventario esperan los datos iniciales o el recorrido de ejemplo, sin otras operaciones. Tras modificar el comercio, utiliza una cuenta de prueba nueva para ese recorrido. La prueba de soporte crea un caso y lo deja resuelto. Pasa las credenciales solo por entrada estándar y conserva los archivos fuera de Git. Si agrupas muchas verificaciones de acceso y recibes HTTP 429, espera un minuto antes del siguiente lote.

```sh
node deploy/staging/verify-inventory.cjs < .tools/point-staging/hosted/piloto-granel.json
node -e 'const get=f=>require("./.tools/point-staging/hosted/"+f+".json");
process.stdout.write(JSON.stringify({owner:get("piloto-granel"),other:get("papel-y-tinta"),admin:get("super-admin")}))' | node deploy/staging/verify-support.cjs --pilot
(cd mobile && ../.tools/flutter/bin/flutter test --no-pub --dart-define=POINT_STAGING_INVENTORY=true test/staging_inventory_test.dart)
node deploy/staging/verify-clients.cjs --pilot
```
