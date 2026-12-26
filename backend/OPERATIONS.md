# Gestión, apartados y reportes

Estas rutas se montan bajo `/v1/pos`. Requieren una sesión de empleado y respetan su negocio, sucursal y rol. La caja usa centavos de MXN, cantidades enteras y fechas de calendario `AAAA-MM-DD` en la zona local del servidor. Los campos `at`, `closed` y `loaded` se expresan en milisegundos Unix. El navegador y Flutter pueden conservar la presentación, la clasificación local de preguntas y la generación de PDF.

## Operaciones

Cada POST recibe JSON y requiere un `requestId` único de 8 a 100 caracteres ASCII alfanuméricos, guiones o guiones bajos. Repite el mismo cuerpo en un reintento. Con el mismo usuario, negocio y sucursal, reutilizar la clave con contenido distinto produce 409. El servidor registra el movimiento, la auditoría y la respuesta idempotente en la misma transacción. Los cambios de rol invalidan la reutilización de una respuesta previa.

Cada ruta de la tabla admite además GET para listar con `limit` de 1 a 100, predeterminado 50, y `before` exclusivo. El resultado incluye `items` y el siguiente `before`. Un lote puede ser menor por el límite de 2 MiB. Termina cuando recibas la lista vacía. Usa `?id=1` para recuperar un documento concreto. La regla de recompensas es única y GET devuelve la configuración actual. Los documentos conservan su identificador de sucursal y tipo. La clave de un favorito o una política de garantía coincide con el ID de producto.

| Ruta | Campos del POST además de requestId | Permisos y efecto |
| --- | --- | --- |
| `/suppliers` | `name`, `phone` opcional | Encargado o propietario. Rechaza nombres repetidos y teléfonos inválidos |
| `/purchases` | `supplierId`, `lines` con `id,qty,cost`. Para cerrar, `id` y `action` igual a `receive` o `cancel` | Encargado o propietario. La recepción actualiza costos y existencias una sola vez. Si falla una línea se revierte el pedido completo |
| `/expenses` | `amount,concept,category` | Encargado o propietario. Admite Servicios, Transporte, Renta, Nómina, Insumos y Otros. Afecta la utilidad y deja intacto el efectivo |
| `/reviews` | `date`, `box` opcional y `actual` con los cuatro medios | Encargado o propietario. Calcula el importe esperado y conserva diferencias por medio. Los importes reales se capturan en el cliente |
| `/quotes` | `days` de 1 a 30 y `lines` con `id,qty,price?`. Para cargar, `id` y `action=load` | Todo empleado. Conserva la oferta comercial sin costos ni asignaciones de lote. Vuelve a validar fecha, precio y disponibilidad antes de cargar |
| `/favorites` | `productId,active` | Todo empleado. Activa o desactiva el favorito de la sucursal |
| `/layaways` | `box,due,deposit,lines` con `id,qty,price`, `walletToken` opcional. Para abonar, `id,box,action=pay,amount`. Para cancelar, `id,box,action=cancel` | Todo empleado puede abrir y abonar. Solo un encargado o propietario cancela. La caja debe estar abierta. El anticipo es positivo y menor que el total |
| `/invoices` | `ticket` | Todo empleado. Una factura interna por venta y por el saldo neto positivo. Los datos fiscales del receptor quedan en el dispositivo. La factura es una simulación sin timbrado |
| `/policies` | `productId,days,terms` | Consulta para todos. Escritura para encargado o propietario. Vigencia de 1 a 1.095 días y condiciones de hasta 160 unidades UTF-16. Envía `days=0` para desactivar la cobertura de ventas futuras |
| `/claims` | `ticket,productId,reason`. Para resolver, `id,accept` | Cualquier empleado puede registrar una reclamación vigente. Encargado o propietario resuelve. Se cierra automáticamente al devolver todas las unidades del producto |
| `/reward-rule` | `active,step,threshold,gift` | Consulta para todos. Encargado o propietario configura centavos por punto, puntos por canje y producto de regalo. Empieza desactivada |
| `/gifts` | `token` de la vinculación de Wallet | Todo empleado. El servidor obtiene la regla y el saldo de la sucursal. El cargo de puntos y la entrega de una unidad se confirman juntos. El historial omite el token |

Los motivos de garantía admitidos son Falla de funcionamiento, Defecto de fabricación, Accesorio faltante y Producto dañado. El ticket conserva la garantía y la regla de puntos vigentes al cobrar. Un cambio posterior de reglas afecta solo a las nuevas ventas.

Al apartar, se descuentan las unidades que seguirán vigentes al entregar. La cancelación devuelve las unidades a sus lotes y registra la salida del efectivo abonado. Los pagos parciales cuentan en la fecha y caja que los recibe. Al liquidar se genera la venta por el precio reservado y se suma al cajón únicamente el saldo final.

## Consultas de gestión

Se requiere encargado o propietario, excepto las comparaciones de sucursales, exclusivas del propietario.

| GET | Resultado |
| --- | --- |
| `/finance?from=2026-01-01&to=2026-01-31` | Extremos incluidos, hasta 367 días. También acepta `date` para un día. Ventas netas, cantidad de tickets, costo de venta histórico, gastos, mermas, regalos, utilidad, margen y 20 productos líderes |
| `/reconcile?date=2026-01-31&box=Caja%201` | Cobros y devoluciones por fecha y caja. Sin filtros se usa hoy y toda la sucursal. Devuelve Efectivo, Tarjeta, Transferencia y NFC en `expected` |
| `/forecast?days=14` | Horizontes de 7, 14 o 30 días. Proyecta las ventas netas de los últimos 14 días, redondea hacia arriba y resta unidades vigentes y compras pendientes. Hasta 500 sugerencias por prioridad |
| `/overview` | Solo propietario. Compara sucursales por ventas de hoy, semana y mes. Incluye cajas abiertas, productos bajo mínimo, lotes vencidos y próximos a vencer, compras pendientes y apartados por entregar |

Los reembolsos reducen la venta y su costo en el período de la venta original. Conciliación usa la fecha de cada devolución y su caja receptora, incluso para cambios. Cada consulta compuesta lee una misma instantánea de SQLite.

## Datos para el resumen y el asistente

`GET /insights?kind=dashboard&days=14` compara ventas del día, semana desde el lunes, mes y ticket promedio frente al período anterior equivalente. Un período anterior sin ventas devuelve porcentaje nulo. Incluye serie diaria actual y anterior, desglose neto del día por medio y hasta 100 líderes en unidades. La curva y los textos se dibujan en el cliente.

El cliente clasifica la pregunta y envía solo `kind` y filtros estructurados. No envíes preguntas libres. Los tipos admitidos son los siguientes.

| kind | Datos y filtros |
| --- | --- |
| `dashboard` | Tendencia y comparativas. De 1 a 60 días, predeterminado 7 |
| `sales`, `finance` | Ventas, líderes, costos y utilidad. `period` acepta `today`, `yesterday`, `week` o `month` |
| `branches` | Solo propietario. Ranking de ingresos por sucursal para el período elegido |
| `forecast` | Sugerencias de reposición con el mismo horizonte que `/forecast` |
| `expiring` | Hasta 100 lotes vencidos o con caducidad durante los próximos siete días |
| `layaways`, `orders` | Cantidad, saldo total y detalle de hasta 20 apartados activos o pedidos abiertos de la tienda publicada |
| `stock` | Hasta 100 productos bajo mínimo o disponibilidad del producto definido con `productId` |
| `prices` | Hasta 100 artículos cuyo precio de lista es menor o igual al costo |
| `idle` | Hasta 100 artículos con inventario disponible y sin ventas netas. `days` acepta de 1 a 60 días, predeterminado 30 |

Desde `backend/`, ejecuta `cargo test --locked operations::` para verificar las rutas y sus efectos sobre ventas, lotes, Wallet, arqueos, accesos y reportes.
