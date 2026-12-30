# Estado compartido de una sucursal

Desde la versión 11 las existencias disponibles descuentan también las reservas de [canales y entregas](../CANALES.md). Las [órdenes de Point y sus reembolsos](../INTEGRACIONES.md) se consultan en línea mediante `card-list` con la sucursal activa. Los secretos del proveedor permanecen en el servidor.

`GET /v1/pos/snapshot` carga una sucursal con la sesión y selección de sucursal vigentes. El puente local de la caja lo expone en `/api/pos/snapshot`. Usa el mismo encabezado `X-Point-Session` que en las ventas. Solo el propietario puede elegir otra sucursal autorizada mediante `X-Point-Branch`.

En la primera lectura, omite `after`. El resultado incluye `cursor`, `branch`, `requests`, `audit`, `limits` y `truncated`. El cursor es la última secuencia de auditoría de esa sucursal. La lectura completa y el cursor comparten una transacción de SQLite.

La consulta `GET /v1/pos/snapshot?after=42` devuelve únicamente `{"cursor":42}` si nada cambió. Si la sucursal avanzó o se restauró desde una copia con otro cursor, devuelve el nuevo estado completo. Conserva el cursor solo junto al estado de la misma sesión, rol, permisos, negocio y sucursal. Descártalo al volver a iniciar sesión, cambiar de empleado o cambiar de sucursal. No uses el cursor de `/changes` para esta llamada, ya que para el propietario puede incluir movimientos de otras sucursales.

El indicador `branch.continuity` anuncia que la API entiende los [pagos externos y reservas](SALES.md#pagos-externos-y-continuidad). Los permisos y la versión de la cuenta se validan al operar. Las claves de dispositivo y las conversaciones del fiado no forman parte de esta instantánea.

Cuando `branch.retail` es verdadero, la sucursal admite [presentaciones y envases](../INVENTARIO.md#contrato-de-caja) y [recepciones parciales](../COMPRAS.md). Cada producto tiene una configuración `retail` opcional. Un valor nulo significa que se usa la venta habitual por pieza o a granel. Solo Finanzas recibe el costo y el margen mínimo.

## Lectura en el cliente

`branch` utiliza las colecciones de [Branch](../src/app/model.ts). `remoteId` identifica la sucursal en la API, `name` es su nombre comercial y `demo` vale cero. La carga sustituye las colecciones remotas. El carrito actual y la selección de caja siguen en el dispositivo. Mantén el carrito separado de la respuesta y confirma precios y disponibilidad antes de cobrar.

- `products` conserva el stock físico y la versión del producto. Para calcular unidades disponibles resta del stock físico los lotes caducados y `pickupHeld`. Esta última cifra incluye recogidas confirmadas y reservas de terminal. `terminalHeld` indica cuántas de esas unidades están en terminal y `ownTerminalHeld` cuántas corresponden al operador. Evita descontarlas dos veces. Las reservas pendientes de terminal pueden caducar tras 15 minutos sin otra escritura. Mientras existan, vuelve a consultar sin `after` para actualizar su disponibilidad. Los lotes con cantidad cero pueden identificar asignaciones de un apartado aún activo. `promotions`, `stocktake`, `waste`, `changes` y `favorites` completan el inventario.
- `boxes` incluye el nombre y estado de cada caja y el `shiftId` de cada apertura activa. Si no hay cajas registradas, muestra **Caja 01** cerrada. Una cuenta con `tills` puede crearla al abrirla. `cuts` recoge los arqueos y `paused` las ventas en pausa. El propietario recibe `cash`, `float` y el historial de la sucursal. Los demás operadores con `tills` reciben solo sus cortes terminados y no reciben el efectivo esperado.
- `branch.shared` indica si la sucursal usa equipo compartido. Los clientes bloquean la sesión tras cinco minutos sin actividad y piden confirmación en [operaciones sensibles](SALES.md#mostrador-y-cierre).
- `sales` incluye los tickets, pagos, devoluciones parciales y garantías. `references`, `refunds` y `returns` usan el folio del ticket como clave. `walletLinked` indica si hay vinculación. Las credenciales de entrega permanecen en el servidor.
- `operations` agrupa proveedores, compras, gastos y conciliaciones en `suppliers`, `orders`, `expenses` y `reviews`. `layaways`, `quotes`, `invoices`, `policies`, `claims`, `gifts` y `rewardRule` se guardan directamente en la sucursal. En esta vista, `quotes[].until` es la medianoche local en milisegundos Unix.
- `storefront` contiene versión, visibilidad, productos ocultos, instrucciones de recogida y publicación. Cuando hay tienda publicada incluye el código público. `customerOrders` devuelve pedidos de compradores con folio numérico en `id`, identificador remoto en `externalId` y `ticket` cuando la venta vinculada está incluida.
- Sin `branchSales`, los tickets y pausas se filtran por `sellerId` antes de aplicar los límites. Se filtran también los documentos vinculados a ventas, los pedidos entregados y las referencias. Sin `store`, la tienda solo aporta la nota del ticket y campos neutros. Los [permisos individuales](README.md#permisos-individuales) controlan las demás colecciones.
- `requests` incluye las solicitudes de devolución. `actor` es el nombre de pantalla y `actorId` el identificador de empleado como cadena. El propietario recibe las solicitudes de toda la sucursal y los últimos eventos en `audit`. Los demás empleados solo reciben solicitudes propias. El cajero con permisos predeterminados recibe productos activos, datos para calcular existencias vigentes y precios, sin costos, fondo, saldo de caja, conteos, movimientos, cortes ni libro de proveedores y gastos.

## Límites

La lectura incluye todos los productos permitidos, lotes, promociones, conteos, pausas, aprobaciones pendientes o concedidas, compras pendientes, apartados activos, cotizaciones vigentes, solicitudes de garantía abiertas, pedidos abiertos, políticas, favoritos y proveedores autorizados. Se incluyen los tickets asociados con aprobaciones activas o reclamaciones abiertas aun si son anteriores al período de ventas visible. Si las filas necesarias superan 8 MiB, la API devuelve 503 y se debe conservar el último estado válido.

La consulta incorpora además hasta 500 ventas recientes y hasta 100 filas históricas por colección. El historial tiene un presupuesto compartido de 4 MiB. Los límites de bytes se aplican al JSON de las filas antes de construir la respuesta. La respuesta final puede ocupar más por las referencias cruzadas. `truncated` enumera las colecciones con historial omitido. Para buscar tickets antiguos usa `POST /history` con `ref` o `before`. Para totales, conciliación, reposición y tendencias usa las [consultas de gestión](OPERATIONS.md), que consideran los movimientos del período completo.

La fecha puede cambiar sin que haya una escritura. Los clientes deben reevaluar promociones y vencimientos al iniciar el día y volver a consultar el estado sin `after` si necesitan actualizar datos dependientes de la fecha.

Para probar la carga ejecuta `cargo test --locked snapshot::` desde `backend/`.
