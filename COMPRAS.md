# Compras, resurtido y pendientes del dueño

El negocio puede pedir mercancía, recibirla en partes y pagar cada entrega por separado. El pedido reserva un lugar en la previsión de resurtido. **Solo la recepción aumenta existencias y genera deuda con el proveedor.** El saldo por pagar está separado de la cartera de fiado de los compradores.

## Una entrega de 8 piezas sobre 10

La tienda pidió 10 piezas a $6.50. Hoy llegaron 8 a $7.10 y se pagaron $10 al proveedor.

| Operación | Existencias nuevas | Piezas aún por recibir | Recibido a costo real | Pagado | Por pagar |
| --- | ---: | ---: | ---: | ---: | ---: |
| Crear pedido | 0 | 10 | $0 | $0 | $0 |
| Recibir 8 y pagar $10 | 8 | 2 | $56.80 | $10 | $46.80 |
| Cancelar las 2 faltantes | 8 | 0 | $56.80 | $10 | $46.80 |
| Abonar $46.80 | 8 | 0 | $56.80 | $56.80 | $0 |

Si el proveedor entregará las dos faltantes en otra fecha, deja el pedido pendiente. Para cerrarlo con faltantes, registra la cancelación del remanente y el motivo. Esta acción conserva lo recibido, sus costos, los pagos y el saldo. Un pedido cancelado con saldo admite abonos.

Para recibir mercancía, revisa las cantidades y el costo real por renglón. Omite los productos que no llegaron. Registra el folio de factura si está disponible. Un folio solo puede aparecer una vez por proveedor y sucursal, aunque cambien mayúsculas o espacios al principio y al final. Cada recepción con saldo requiere un vencimiento propio entre hoy y 365 días después. Los abonos posteriores se aplican al vencimiento más próximo de ese pedido y, en caso de empate, a la recepción más antigua.

El nuevo costo se aplica al producto desde la recepción. Se conservan los costos de las ventas anteriores. La aplicación puede advertir que bajó el margen o que el precio de venta quedó por debajo del mínimo configurado en precio regular, mayoreo o paquetes. Revisa esas presentaciones antes de venderlas. Los precios de venta no cambian automáticamente.

### De dónde sale el pago

| Método | Efecto |
| --- | --- |
| Caja | Registra una salida en el turno abierto y reduce el efectivo esperado al corte. Requiere fondos suficientes, permiso de cajas y un turno válido sin reconteo pendiente. |
| Externo | Registra un pago ya efectuado por otro medio. Conserva el efectivo del turno. Cobrario no ordena transferencias ni efectúa pagos externos. |
| Sin pago al recibir | La entrega completa se suma a la cuenta por pagar. Se requiere vencimiento. |

Evita registrar también una salida manual o un gasto por el mismo pago. El costo de la mercancía se reconoce en el informe de utilidad al venderla. El pago al proveedor reduce la deuda y, según el método, el efectivo de caja. No aumenta los gastos operativos, el importe vendido ni el cobrado a clientes.

## Resurtido con presupuesto

Indica el presupuesto disponible para compras y un horizonte de 1 a 90 días. El presupuesto lo fija quien hace el pedido. El cálculo no retira ni aparta dinero. Revisa las cantidades sugeridas y el proveedor antes de crear la orden.

1. La API calcula la demanda usando 14 días del calendario local del servidor, incluido hoy, con ventas netas de devoluciones. Redondea la demanda hacia arriba en piezas, gramos o mililitros.
2. Toma el mayor entre demanda calculada y mínimo de inventario. Resta la existencia disponible y las cantidades pendientes en órdenes abiertas. La existencia disponible descuenta lotes caducados y reservas firmes. La cantidad sugerida queda acotada a la capacidad del inventario.
3. Prioriza productos agotados, más días en cero, menor cobertura, mayor margen y demanda. La cobertura es la parte entera de los días que duraría la existencia disponible al ritmo reciente. Sin ventas recientes puede aparecer sin dato. Para un producto que nunca tuvo movimiento, los días en cero se informan como cero.
4. Asigna la cantidad que cabe en el presupuesto restante a cada producto, siguiendo el orden calculado. Usa el costo del catálogo o, si falta, el último costo pedido. Los productos sin costo requieren revisión. El cálculo no compra a precio cero.
5. Agrupa las cantidades asignadas por el proveedor de la orden más reciente aplicable. Los productos sin proveedor quedan juntos para que el negocio elija a quién pedir. Compartir una lista y crear el pedido son decisiones distintas. La API no envía mensajes al proveedor.

Las cantidades por peso o volumen usan gramos o mililitros enteros. El precio y el costo se expresan por kg o litro. El importe se redondea una vez por renglón de cada entrega al centavo. El fraccionamiento y los cambios de costo pueden hacer que el importe recibido difiera del presupuesto original.

## Resumen del dueño

La consulta de la sucursal agrupa cuatro situaciones. Las primeras filas muestran tipos de pendiente distintos para facilitar la elección de tres acciones.

| Situación | Alcance del aviso | Qué revisar |
| --- | --- | --- |
| Diferencia del corte | Últimos 7 días con diferencia distinta de cero. El importe firmado representa contado menos esperado. | Abrir el corte y comprobar conteos, retiros y abonos. |
| Pago al proveedor | Deuda vencida o que vencerá en los próximos 7 días, agrupada por pedido. | Consultar las facturas y elegir el origen del pago. |
| Lote próximo a caducar | Lotes con unidades, vencidos o con fecha dentro de 7 días. | Revisar el lote y su disponibilidad. |
| Faltante | Producto agotado o por debajo del mínimo tras sumar lo pendiente. | Revisar entregas pendientes antes de hacer otro pedido. |

Se muestran hasta 20 avisos por tipo. Los totales de deuda incluyen todas las facturas abiertas de la sucursal, aunque el detalle esté paginado. Los avisos se recalculan al consultar. Una diferencia ya investigada puede seguir visible dentro de su ventana de 7 días.

## Contrato de API

En el puente, las rutas comienzan en `/api/pos/`. Las rutas privadas Rust usan `/v1/pos/`. Todas las lecturas y escrituras se autentican y respetan la sucursal seleccionada. El cliente habilita este flujo al recibir `branch.retail=true`. Se usa la alta existente de `POST /suppliers` con nombre y teléfono opcional.

| Operación | Permisos mínimos |
| --- | --- |
| Consultar proveedores, pedidos, entregas y saldo | `finance` |
| Proponer resurtido con ventas de toda la sucursal | `finance` y `branchSales` |
| Crear o recibir | `finance` e `inventory` |
| Cancelar faltantes o registrar un pago externo | `finance` |
| Pagar con efectivo de caja | Los permisos de la operación y `tills`. En equipo compartido se confirma con `POST /revalidate`. |
| Ver los avisos por resolver | Dueño |

### Consultas por POST a /supply-list

| Cuerpo JSON | Resultado |
| --- | --- |
| `{}` | `today`, `suppliers`, `orders`, `payable`, `overdue`, `truncated` y `next`. El dueño recibe además `actions`. |
| `{"cursor":{"section":0,"id":42}}` | Siguiente página de pedidos. Copia el objeto recibido en `next`. Los pedidos pendientes o con deuda se listan primero. |
| `{"id":1}` | `today`, `order`, `events`, `debts` y `next`. Para eventos anteriores, agrega `before` con el número recibido en `next`. |
| `{"budget":150000,"days":7}` | `today`, `days`, `budget`, `spent`, `remaining`, `items`, `groups` y `truncated`. Los primeros 500 productos elegibles entran en la propuesta. |
| `{"attempt":"compra-fruta-01"}` | `found` y, si se registró, `result` original del operador en esa sucursal. Se vuelven a revisar permisos. |

Los importes son centavos MXN. Las fechas de vencimiento usan `AAAA-MM-DD` del calendario local. Las marcas `at` y `closed` son milisegundos Unix.

- Un pedido identifica `id`, `version`, `at`, `supplierId`, `supplier`, `status`, `legacy`, `lines`, `total` original, `received` a costo efectivo, `paid`, `balance` y el vencimiento más próximo `due`. Una línea conserva `qty` solicitada, `orderedCost`, `cost`, `received`, `pending`, `cancelled`, `price` y `marginDown`.
- Un evento conserva `id`, `at`, `actor`, `action`, `amount`, `paid`, `balance`, `due`, `invoice`, `method`, `box`, `movement`, `note`, `lines` y `allocations`. Las líneas de recepción registran `oldCost`, `minMargin` y el arreglo `belowMargin` con los nombres de las presentaciones por revisar. En el renglón del pedido, `belowMargin` es un indicador booleano.
- Las propuestas distinguen `suggested` antes de aplicar presupuesto y `qty` asignada, junto con `total`, `sold`, `stock`, `pending`, `min`, `demand`, `margin`, `coverage`, `daysOut`, `needsCost`, `supplierId` y `supplier`. Cada grupo contiene `supplierId`, `supplier`, `total` y `lines` con cantidad asignada positiva.
- Los avisos incluyen `kind`, `id`, `name`, `amount`, `qty`, `date` y `unit` cuando corresponde. El identificador refiere a un corte en `cut`, un pedido en `pay`, un lote en `expiry` o un producto en `stock`.

### Escrituras por POST a /supply

Cada mensaje lleva un `requestId` único de 8 a 100 letras ASCII, números, guiones o guiones bajos. Las respuestas devuelven `id`, `action`, `order` y, salvo en el alta, `event`. Las acciones posteriores usan la versión del pedido confirmada por el servidor. Se admiten de 1 a 500 renglones por solicitud, sin repetir productos. Cada cantidad es un entero de 1 a 999999. Para productos medidos agrega `unit` con `kg` o `L`.

Ejemplo de alta con datos ficticios.

```json
{"requestId":"compra-fruta-01","action":"create","supplierId":1,"lines":[{"id":3,"qty":10,"cost":650}]}
```

Recepción de 8 con pago externo parcial. Sustituye los identificadores, la versión y el vencimiento por valores válidos del negocio de prueba.

```json
{"requestId":"entrega-fruta-01","action":"receive","id":1,"version":1,"lines":[{"id":3,"qty":8,"cost":710}],"invoice":"A-012","paid":1000,"method":"Externo","due":"2027-01-31"}
```

Con pago cero envía `"paid":0`, omite `method` e incluye `due`. Al pagar toda la entrega, omite `due`. Para efectivo, usa `"method":"Caja"` y agrega `box` y `shiftId` del turno abierto.

Cancelación de las dos piezas pendientes.

```json
{"requestId":"faltante-fruta-01","action":"cancel","id":1,"version":2,"note":"El proveedor no entregará las dos piezas restantes."}
```

Abono al saldo tras la cancelación.

```json
{"requestId":"pago-fruta-01","action":"pay","id":1,"version":3,"amount":4680,"method":"Externo"}
```

Si se pierde una respuesta, consulta `attempt` o repite exactamente la misma solicitud con el mismo identificador. Reutilizar el identificador con otros campos produce conflicto. Cuando un pedido cambia en otro equipo, vuelve a consultar sus entregas y su saldo antes de decidir la siguiente acción. Un reintento recupera el comprobante original, cuyo saldo puede ser anterior al actual.

## Migración y comprobaciones

SQLite v10 conserva las órdenes en `op_documents` y agrega `supply_events` y `supply_debts`. Los pedidos pendientes anteriores pueden empezar a recibirse con el nuevo flujo. Una vez recibidos en partes, el cierre completo por la ruta antigua `/purchases` se rechaza. Las órdenes históricas cerradas se muestran con `legacy=true` y no crean deudas ni pagos retroactivos. Para ellas, cero pago registrado significa que el historial antiguo carece del desglose.

La escritura del pedido, las existencias, el costo, la deuda, la salida de caja, la auditoría y la respuesta idempotente comparten una transacción. La verificación de respaldo concilia cantidades por producto, importes, asignaciones de abonos, saldo por evento y movimiento de caja. Antes de actualizar una instalación, usa el [procedimiento de actualización y reversión](backend/README.md).

Desde la raíz se pueden ejecutar las pruebas aisladas con `cargo test --locked --offline --manifest-path backend/Cargo.toml supply_tests`. Cubren la entrega de 8 sobre 10, pedidos anteriores, abonos, cierre de caja, aislamiento de sucursal y permisos, revisión de margen, entrega en gramos, presupuesto, duplicados, avisos del dueño y recuperación de respaldo.

### Validación pendiente en tiendas

- Invita al menos a tres dueños a probar las sugerencias durante dos semanas. Antes de empezar, toma dos semanas comparables como referencia. Para cada tienda usa el mismo conjunto de productos activos y registra a la misma hora los productos sin existencia disponible.
- Calcula el porcentaje de días con faltantes dividiendo la suma de productos agotados en cada observación entre la suma de productos revisados. Compara cada tienda con su propia referencia. Anota cambios de surtido, promociones y entregas demoradas.
- Verifica con el dueño que la sugerencia cabe en su presupuesto, que puede preparar el pedido por proveedor y que las piezas aún en camino no se vuelven a pedir. Ensaya una entrega incompleta y coteja costo, recibo, deuda y efectivo al corte.
- Pide al dueño elegir tres acciones del resumen y llegar al detalle de cada una. Registra el tiempo y cualquier dato que tuvo que buscar fuera del resumen. Estas mediciones requieren uso en tienda y no se deducen de las pruebas automatizadas.
