# Estado compartido de una sucursal

`GET /v1/pos/snapshot` carga una sucursal con la sesión y selección de sucursal vigentes. El puente local de la caja lo expone en `/api/pos/snapshot`. Usa el mismo encabezado `X-Point-Session` que en las ventas. Solo el propietario puede elegir otra sucursal autorizada mediante `X-Point-Branch`.

En la primera lectura, omite `after`. El resultado incluye `cursor`, `branch`, `requests`, `audit`, `limits` y `truncated`. El cursor es la última secuencia de auditoría de esa sucursal. La lectura completa y el cursor comparten una transacción de SQLite.

La consulta `GET /v1/pos/snapshot?after=42` devuelve únicamente `{"cursor":42}` si nada cambió. Si la sucursal avanzó o se restauró desde una copia con otro cursor, devuelve el nuevo estado completo. Conserva el cursor solo junto al estado de la misma sesión, rol, negocio y sucursal. Descártalo al volver a iniciar sesión, cambiar de empleado o cambiar de sucursal. No uses el cursor de `/changes` para esta llamada, ya que para el propietario puede incluir movimientos de otras sucursales.

## Lectura en el cliente

`branch` utiliza las colecciones de [Branch](../src/app/model.ts). `remoteId` identifica la sucursal en la API, `name` es su nombre comercial y `demo` vale cero. La carga sustituye las colecciones remotas. El carrito actual y la selección de caja siguen en el dispositivo. Mantén el carrito separado de la respuesta y confirma precios y disponibilidad antes de cobrar.

- `products` conserva el stock físico y la versión del producto. Para calcular unidades vigentes usa `lots`, incluidos los lotes caducados. Los lotes con cantidad cero pueden identificar asignaciones de un apartado aún activo. `promotions`, `stocktake`, `waste`, `changes` y `favorites` completan el inventario.
- `boxes` incluye el nombre y estado de cada caja. Si no hay cajas registradas, muestra **Caja 01** cerrada. El encargado o propietario puede crearla al abrirla. `cuts` recoge los arqueos y `paused` las ventas en pausa.
- `sales` incluye los tickets, pagos, devoluciones parciales y garantías. `references`, `refunds` y `returns` usan el folio del ticket como clave. `walletLinked` indica si hay vinculación. Las credenciales de entrega permanecen en el servidor.
- `operations` agrupa proveedores, compras, gastos y conciliaciones en `suppliers`, `orders`, `expenses` y `reviews`. `layaways`, `quotes`, `invoices`, `policies`, `claims`, `gifts` y `rewardRule` se guardan directamente en la sucursal. En esta vista, `quotes[].until` es la medianoche local en milisegundos Unix.
- `storefront` contiene versión, visibilidad, productos ocultos, instrucciones de recogida y publicación. Cuando hay tienda publicada incluye el código público. `customerOrders` devuelve pedidos de compradores con folio numérico en `id`, identificador remoto en `externalId` y `ticket` cuando la venta vinculada está incluida.
- `requests` incluye las solicitudes de devolución. `actor` es el nombre de pantalla y `actorId` el identificador de empleado como cadena. El propietario recibe las solicitudes de toda la sucursal y los últimos eventos en `audit`. Los demás empleados solo reciben solicitudes propias. El cajero recibe productos activos, datos para calcular existencias vigentes y precios, sin costos, fondo, saldo de caja, conteos, movimientos, cortes ni libro de proveedores y gastos.

## Límites

La lectura incluye todos los productos permitidos, lotes, promociones, conteos, pausas, aprobaciones pendientes o concedidas, compras pendientes, apartados activos, cotizaciones vigentes, solicitudes de garantía abiertas, pedidos abiertos, políticas, favoritos y proveedores autorizados. Se incluyen los tickets asociados con aprobaciones activas o reclamaciones abiertas aun si son anteriores al período de ventas visible. Si las filas necesarias superan 8 MiB, la API devuelve 503 y se debe conservar el último estado válido.

La consulta incorpora además hasta 500 ventas recientes y hasta 100 filas históricas por colección. El historial tiene un presupuesto compartido de 4 MiB. Los límites de bytes se aplican al JSON de las filas antes de construir la respuesta. La respuesta final puede ocupar más por las referencias cruzadas. `truncated` enumera las colecciones con historial omitido. Para buscar tickets antiguos usa `POST /history` con `ref` o `before`. Para totales, conciliación, reposición y tendencias usa las [consultas de gestión](OPERATIONS.md), que consideran los movimientos del período completo.

La fecha puede cambiar sin que haya una escritura. Los clientes deben reevaluar promociones y vencimientos al iniciar el día y volver a consultar el estado sin `after` si necesitan actualizar datos dependientes de la fecha.

Para probar la carga ejecuta `cargo test --locked snapshot::` desde `backend/`.
