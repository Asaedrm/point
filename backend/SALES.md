# API de caja e inventario

Todas estas rutas reciben JSON por POST bajo `/v1/pos`. La API valida la credencial de servicio y la sesión de personal en `X-Point-Session`. La sucursal y el comercio proceden de esa sesión. El propietario puede seleccionar otra sucursal de su comercio con `X-Point-Branch`. El cliente nunca debe incluir credenciales del servicio en código público.

Para entregar productos hoy y cobrar el saldo después, consulta el [contrato de fiado y abonos](../FIADO.md#contrato-de-la-api).

## Primera venta

Con una sesión de propietario o encargado, registra un producto en `/products`.

```json
{"requestId":"producto-001","name":"Pan","code":"7501000000012","category":"Alimentos","price":1000,"cost":450,"stock":10,"min":3,"image":"1.png"}
```

Abre la caja con `/tills`. Cada importe representa centavos de MXN.

```json
{"requestId":"apertura-001","action":"open","box":"Caja 01","amount":10000}
```

La respuesta devuelve `shiftId`, en este caso `apertura-001`. Usa un identificador aleatorio nuevo en cada apertura. Si el cliente necesita preparar el turno sin conexión, puede generar su propio `shiftId` de 8 a 100 caracteres ASCII alfanuméricos, guiones o guiones bajos y enviarlo en la apertura. Por defecto el servidor toma el `requestId` de la apertura. La clave de turno queda reservada para siempre dentro de la sucursal.

Guarda `shiftId` al crear cada venta, devolución, solicitud de devolución, movimiento de apartado o cierre. Los demás equipos pueden obtenerlo de `boxes` en `/registers` o `/snapshot`. Si llega una escritura sin turno o con otro turno, se devuelve 409 y se conserva el estado de caja. Se puede recuperar el resultado de una escritura previamente aceptada repitiendo exactamente el mismo cuerpo y sesión compatible. Deja los pendientes antiguos sin identificación de apertura para conciliación manual. Asignarles el turno abierto en el momento de sincronizar puede alterar el saldo de otro empleado.

Consulta `/quote` con el identificador devuelto por `/products`. En este ejemplo se obtuvo 1.

```json
{"lines":[{"id":1,"qty":2}]}
```

Confirma el precio unitario que devolvió la cotización al enviar `/sales`.

```json
{"requestId":"cobro-00001","box":"Caja 01","shiftId":"apertura-001","lines":[{"id":1,"qty":2,"price":1000}],"payments":{"Efectivo":800,"Tarjeta":1200},"received":2200}
```

El ticket registra una venta de 20 pesos. La caja conserva 8 pesos en efectivo y devuelve 2 de cambio. La respuesta incluye el folio numérico y la referencia aleatoria `ref` para consultar, cambiar o devolver productos.

Al imprimir sin conexión, el dispositivo genera una referencia con el prefijo `PT1` y 32 dígitos hexadecimales aleatorios. Envía esa referencia en `ref` para ventas y apartados o en `replacementRef` para el nuevo ticket de un cambio. Así el QR se conserva al sincronizar. El folio numérico local es provisional hasta que el servidor confirme la operación.

Si se pierde la respuesta, repite la misma operación con el mismo `requestId` de 8 a 100 caracteres ASCII entre letras, números, guion y guion bajo. Hazlo desde la misma cuenta, función y sucursal. Cambiar los datos o la ruta con la misma clave genera HTTP 409. Cada acción nueva requiere una clave nueva. El cliente debe guardar esa clave antes del primer envío.

## Código opcional y venta a granel

Al crear un artículo puedes omitir `code` o enviar `""`. Para quitar un código existente envía `code: ""` junto con el identificador y la versión. Un código no vacío sigue siendo único por sucursal incluso si el producto está archivado. Usa el `id` de cada producto cuando lo selecciones por nombre. El traspaso requiere un código y la misma unidad en destino. La recogida en tienda requiere escaneo, por lo que solo admite artículos por pieza con código. Un pedido en línea abierto impide quitar el código de sus artículos.

La venta por pieza conserva el formato anterior. Para granel indica `unit` al crear el producto y conserva ese mismo campo en cada línea de compra, cotización, venta, devolución, cambio, apartado, pausa o pedido por WhatsApp. La unidad es inmutable. Las cajas LAN y los canjes de una pieza excluyen el granel.

| Unidad | Stock, mínimo, cantidad y umbral de promoción | Precio y costo |
| --- | --- | --- |
| Omitida | Piezas | Centavos por pieza |
| `kg` | Gramos | Centavos por kilogramo |
| `L` | Mililitros | Centavos por litro |

El máximo de existencias es 999999 en la unidad de almacenamiento. El resumen separa piezas (`units`), gramos (`grams`) y mililitros (`milliliters`). Por ejemplo, para vender 375 gramos de un producto con 1.250 kg disponibles a $79.90 por kilo, da de alta en `/products` y después usa el identificador asignado en `/sales`.

```json
{"requestId":"producto-002","name":"Frijol","code":"","category":"Granos","unit":"kg","price":7990,"cost":3500,"stock":1250,"min":250}
```

```json
{"requestId":"cobro-00002","box":"Caja 01","shiftId":"apertura-001","lines":[{"id":2,"unit":"kg","qty":375,"price":7990}],"payments":{"Efectivo":2996},"received":3000}
```

El servidor redondea al centavo más cercano por línea, con medios centavos hacia arriba. El cliente debe cobrar $29.96 y devolver $0.04 de cambio. El saldo de inventario será 875 g. El abono de una devolución parcial es la diferencia entre los importes redondeados antes y después de devolver. Consulta `refund.lines[].total` para el abono exacto de granel. Cada línea de venta y cada abono deben valer al menos un centavo. Si el remanente valdría cero, devuelve la línea completa.

Al arrancar, la API migra SQLite a la versión 11 en una transacción. La versión 11 añade [tarjeta y efectivo, reembolsos, proveedores, canales y recompras](../INTEGRACIONES.md). La versión 10 incorpora [presentaciones y envases](../INVENTARIO.md) y [compras parciales](../COMPRAS.md). La versión 9 añade conciliación externa, tarifas versionadas y continuidad del fiado. La actualización desde v7 conserva el fiado de la sucursal y reconstruye los totales históricos de venta y cobro. Para bases anteriores a la versión 5 genera un identificador para cada turno abierto, conservando su fondo y saldo. La versión 6 conserva los turnos existentes y separa la [conciliación de membresías](MEMBERSHIPS.md) del registro contable. Los productos anteriores se conservan por pieza. Antes de actualizar una instalación con datos, guarda una copia verificada y actualiza las cajas. Los binarios de servidor anteriores rechazan la nueva versión de la base.

## Consultas

Para listar sin filtros envía `{}`. Sin `finance` se omiten los costos de adquisición y las asignaciones internas de lotes. Consulta los [permisos individuales](README.md#permisos-individuales).

| Ruta | Datos y resultado |
| --- | --- |
| `/catalog` | Devuelve hasta 500 productos por página con importe, existencias, unidades disponibles, versión y promociones. Filtra con `id` o `code`. Avanza con `after` igual al último identificador. Los lotes requieren `inventory`. Los archivados requieren `inventory` o `prices`. Cada página de productos admite cursores `afterLot` y `afterPromotion` para lotes y promociones adicionales. |
| `/quote` | `lines` con 1 a 500 productos distintos y cantidades enteras. El precio es opcional. Si se envía, debe coincidir con el vigente. La consulta no reserva unidades. |
| `/history` | Devuelve `sales` de más reciente a más antigua. Sin `branchSales` se limita al vendedor autenticado, incluso al buscar por folio. `before` permite continuar desde el último identificador. Con `ref` devuelve un solo ticket y sus devoluciones. Una exportación con `export: true` exige permiso de exportar y devuelve `version`. Repite la versión al enviar `before`. Reinicia la exportación ante 409 para evitar mezclar saldos. |
| `/registers` | Cajas y aperturas activas. Con `tills` se consultan cortes propios paginados por `before`. Solo el propietario recibe el fondo, efectivo e historial completo de la sucursal. |
| `/pending` | Carritos pausados y solicitudes de autorización, paginados por `before`. El propietario ve las solicitudes de la sucursal. Los demás usuarios ven las propias. |
| `/movements` | Para administración. Devuelve hasta 500 movimientos en orden ascendente. Envía el último `after` para leer cambios posteriores. |
| `/stocktake` | Para administración. Devuelve el conteo en curso, el mínimo asignado a lotes y los productos cuyo inventario cambió. |
| `/summary` | Para administración. `from` inclusivo y `to` exclusivo, en milisegundos Unix, filtran por fecha de venta. Devuelve importe bruto, devoluciones, total neto, conteo y promedio de tickets con saldo. Las unidades físicas y alertas de mínimos corresponden al momento de la consulta. |

## Operaciones de administración

Todas requieren `requestId`. Los productos requieren `prices`, los movimientos `inventory`, los cierres `tills` y las promociones `promotions`. Solo el propietario puede traspasar entre sucursales y resolver solicitudes de devolución.

Para una venta directa con `sell` y `discounts`, envía en cada línea rebajada `manualDiscount` como porcentaje entero de 1 a 99 y `price` como precio unitario final en centavos. El servidor aplica primero las promociones, luego el descuento sobre ese precio y redondea al centavo más cercano, con mínimo de un centavo. Se excluyen pedidos y apartados.

| Ruta | Campos y reglas |
| --- | --- |
| `/products` | Alta como en el ejemplo. Para editar incluye `id`, `version` actual y los campos que cambian. Usa `archived` para archivar o reactivar. El código UPC-A y su EAN-13 con cero inicial son equivalentes. Las existencias posteriores al alta se ajustan con movimientos. |
| `/stock` | `id`, `action` de tipo `in`, `out` o `waste`, `qty` positiva y `reason`. Una merma sobre lote incluye `lotId`. Sin ese campo solo se restan unidades libres. `version` es opcional y bloquea un ajuste obsoleto. |
| `/lots` | `productId`, `code`, `expiry` en formato AAAA-MM-DD y `qty`. Asigna stock físico sin lote. La venta consume primero lotes vigentes con vencimiento más próximo, luego unidades sin lote. La fecha local del servidor rige vigencias y caducidades. |
| `/counts` | `action: save` guarda hasta 500 líneas con `id`, `version` y `qty` contada. `remove` quita un `id`, `discard` descarta todo y `apply` comprueba versiones y aplica el conjunto en una transacción. |
| `/transfers` | `id`, `qty` y `destination` con el identificador de la sucursal destino. Transfiere existencias sin lote e identifica el producto por código. |
| `/promotions` | `productId`, `name`, `min`, `percent` de 1 a 99, `start` y `end` como fechas inclusivas y `active`. Incluye `id` para editar. Se aplica el mayor descuento elegible con redondeo al centavo. |
| `/tills` | `create` registra una caja cerrada. `open` abre o crea con el fondo `amount`. Los clientes actuales cierran con `/cash`. Por compatibilidad, `close` con `shiftId` y `amount` se admite solo para el propietario fuera del modo compartido y sin conteo pendiente. |

## Mostrador y cierre

Todas las rutas siguientes son POST bajo `/v1/pos`. Las escrituras de `/counter` y `/cash` participan en la transacción y el registro de `requestId` descritos arriba. Repite el cuerpo original al recuperar un intento. Los nombres de las acciones se envían sin espacios adicionales. Los importes se expresan en centavos y las cantidades a granel en gramos o mililitros. Consulta la [guía del operador](../MOSTRADOR.md).

| Ruta | Contrato |
|---|---|
| `/counter-list` | Con `{}` consulta solicitudes y lotes recientes. Con `rows` valida hasta 500 altas sin modificar inventario. Con `attempt` consulta el resultado propio de una operación de catálogo, equipo o venta con descuento. |
| `/counter` | `request` conserva el `code` desconocido para revisión. `dismiss` resuelve la solicitud por `id`. `import` valida e inserta todas las `rows` de una vez. `undo` archiva un lote íntegro sin uso por `id`. Los lotes requieren `prices` e `inventory`, y los costos requieren `finance`. `shared` con `enabled` booleano solo lo cambia el dueño. |
| `/cash-list` | Con `tills` lista movimientos y cortes propios. Acepta `box`, `from` y `to` como fechas locales inclusivas, hoy por defecto. Para recuperar un intento propio manda `attempt`. El dueño también puede filtrar `actor` y `age` y recibe `summary`. |
| `/cash` | Requiere `tills`, `box` y `shiftId`. Para `in`, `out` o `expense` envía `amount` positivo y `concept`. `expense` requiere también `finance` y `category`. El resultado incluye folio, turno y operador. |
| `/revalidate` | Contraseña de la sesión actual en `password`. Usa `unlock=true` para desbloquear sin autorizar ninguna operación. En modo compartido, la confirmación para una acción sensible vence en 120 segundos y se consume con la primera operación protegida confirmada en la misma sesión, persona y sucursal. Evita almacenar la contraseña o ponerla en la cola. |
| `/drawer` | Reserva una apertura para `ticket`, `box` y `shiftId`, mediante la sesión del vendedor. La respuesta positiva autoriza un único pulso al imprimir. Una respuesta perdida se trata como reserva consumida. Las copias omiten el pulso. |

Para el cierre, envía `action=count` y `pieces` con la denominación en centavos como clave y el número de piezas como valor. Por ejemplo, `{"5000":1,"1000":2}` suma $70. Si vuelve `recount=true`, guarda el `id` y solicita un segundo conteo con un nuevo `requestId` y ese `firstId`. Un cambio del efectivo invalida el primer conteo. El operador original o el dueño pueden terminarlo. La diferencia final queda en el corte y en auditoría.

En `summary`, `sold` es venta neta, `collected` son cobros netos y `cash` es la parte en efectivo. `charged` son nuevos cargos de fiado y `paid` son abonos menos reversos. `incoming`, `outgoing` y `expenses` registran movimientos del cajón y `difference` suma las diferencias de los cierres. `age` admite vacío, `current`, `week`, `month` u `older` y restringe únicamente `balance` y `overdue` al final de `to`, según quién originó la deuda. Cuando `partialAttribution` es verdadero, hay registros anteriores sin operador que solo se incluyen en el total del equipo. Si `truncated` es verdadero reduce el rango de fechas para revisar el detalle. Los totales cubren el periodo completo.

## Operaciones de venta

- `/sales` requiere `box` y `shiftId`. Valida la caja abierta, el stock vigente, el precio de cada línea y la suma de los pagos. La distribución admite efectivo, fiado habilitado y pagos externos verificados manualmente según el contrato de cada operación. El [conector de Point](../INTEGRACIONES.md) requiere alta privada por sucursal y validación previa. Una orden verificada puede incluir una parte en efectivo. La demostración permite registrar también Tarjeta, Transferencia y NFC. El piloto autoriza la terminal virtual únicamente para el negocio configurado. Solo permite excedente en `received` cuando hay efectivo. `paymentRef` es una referencia opcional de conciliación. El servidor registra medios de pago declarados y no realiza cobros bancarios.
- `orderId` en la venta enlaza un pedido listo y marca su entrega en la misma transacción. `walletToken` vincula la entrega privada del comprobante y las actualizaciones por devolución. El cliente obtiene este token en `/resolve`.
- `/paused` recibe `action: hold`, `box`, `lines` y opcionalmente `walletToken`. Para recuperar usa `resume` e `id`. Se vuelve a cotizar. Si falla la recuperación, la pausa continúa guardada. `discard` elimina la pausa.
- `/approvals` recibe `action: request`, `ref`, `box` y `shiftId` de un vendedor sin `refunds`. El propietario responde con `action: approve` o `reject` e `id`. La autorización se consume una vez al confirmar la devolución de ese usuario, comprobante y caja. Al cerrar la caja vencen las solicitudes pendientes y las autorizaciones sin usar. Una devolución también invalida las demás autorizaciones abiertas para ese mismo ticket.
- `/refunds` recibe `ref`, `box`, `shiftId` y `lines` con `id` y `qty` a restituir. Incluye `expectedCredited` con la suma en centavos de las devoluciones anteriores, inicialmente cero. Si otra caja ya modificó el saldo, el servidor responde 409 antes de reponer unidades. Las solicitudes antiguas que omiten el campo conservan el control por `requestId` y el límite de unidades. Opcionalmente `replacement` contiene las líneas nuevas con su precio vigente para un cambio. El crédito se asigna primero al efectivo y luego a los demás medios originales. Las unidades vuelven al lote de origen. Si no se puede confirmar la reposición, el ticket, la caja y el inventario conservan su estado anterior.

Las pruebas de este módulo se ejecutan desde `backend/` con `cargo test --locked sales::`.

## Presentaciones, envases y compras

El [contrato de presentaciones y envases](../INVENTARIO.md#contrato-de-caja) detalla los campos de venta y devolución, `/retail` y `/retail-list`. Consulta [compras](../COMPRAS.md) para `/supply` y `/supply-list`. Ambos flujos requieren una sesión en la sucursal, importes en centavos y un `requestId` distinto por escritura. Conserva el identificador y el contenido si se interrumpe una operación.

## Pagos externos y continuidad

La [guía operativa](../COBRO.md) incluye los pasos en Caja, móvil y Wallet. Las cantidades de la API van en centavos. Para cada escritura conserva el mismo `requestId` y contenido al reintentar. Para consultar un intento usa `POST /continuity-list` con `{"attempt":"…"}` desde la misma cuenta y sucursal. Recibir el resultado anterior no debe volver a abrir el selector para compartir.

- **Pago externo**. En `/sales` incluye `"external":{"reference":"TR-000123","verified":true}` y un único medio por el total, por ejemplo `"payments":{"Transferencia":12050},"received":12050`. También admite `Tarjeta`. Requiere verificación del operador. La referencia es única por negocio. No adjuntes `credit`, `orderId` ni `paymentRef`.
- **Cotejo**. En `/continuity-list` consulta los cobros recientes con `{}` o valida `{"rows":[{"method":"Transferencia","reference":"TR-000123","amount":12050}]}`. Para confirmar, manda esas filas a `/continuity` con `action: "match"` y `requestId`. Ambas operaciones sobre filas requieren Finanzas. Se vuelven a validar entre 1 y 500 filas y se aplica el lote entero una sola vez.
- **Seguimiento**. El dueño envía `account` y `version` junto con cada acción a `/continuity`. Usa `consent` con `enabled` y, al activar, `startHour` y `endHour`. Usa `remind` con `message` revisado, `dispute` con `ticket` y `question`, o `resolve` con `id` del folio y `answer`. Consulta en `/credit-list` la versión, los folios y el motivo si el aviso no está disponible.
- **Reserva**. El dueño usa `action: "reserve"` en `/continuity` con `account`, `version`, `device`, `box`, `shiftId`, `amount` y `due`. Guarda la clave aleatoria del dispositivo en ese equipo. El servidor conserva su huella. La respuesta incluye `reservation` y la hora `now` de referencia en milisegundos. Consulta `/continuity-list` con `device` para identificar las reservas del equipo mediante `mine`.
- **Sincronización**. Conserva cada venta en orden. Envía a `/sales` los datos del turno y artículos, `"payments":{"Efectivo":0},"received":0` y `credit` con `id` de la cuenta, `due`, `reservation` numérica, `seq`, `device` y `createdAt` de emisión estimado desde la hora del servidor. Comprueba `credit.provisional` contra el folio local. Ante conflicto conserva la cola y detén el avance. Después de sincronizar todos los folios, usa `action: "release"` en `/continuity` con `device`, `id` de la reserva y la secuencia siguiente `next`. El vencimiento por sí solo no libera saldo.

## Recuperar un pago en la terminal de prueba

1. El cliente conserva el intento y los productos antes de enviar la orden. El servidor exige al menos una caja abierta en la sucursal para iniciar el cobro y reserva el intento por negocio, sucursal y operador. Si todas cierran, se puede seguir consultando una orden con folio. Durante los primeros 15 segundos otro envío que todavía no tenga folio recibe 503. Si no se obtuvo folio, solo se admite la misma clave de creación durante los primeros cinco minutos. A partir de ese momento revisa el proveedor antes de cualquier otra acción.
2. La pasarela guarda el folio del proveedor antes de activar el evento simulado. Si se corta la comunicación, consulta `GET /api/pos/terminal/pending` con la misma cuenta y sucursal. Reanuda mediante `POST /api/pos/terminal` con el intento, importe, líneas y folio originales. Un cambio de operador no transfiere la autorización.
3. Las unidades se mantienen reservadas durante 15 minutos desde el inicio de un intento pendiente. Si existe una aprobación o una observación verificada de acreditación, se mantienen hasta resolver la operación. Liberar la reserva provisional por tiempo no autoriza un nuevo cobro. Las ventas y cotizaciones en línea vuelven a comprobar el inventario. Las cajas desconectadas podrían seguir mostrando existencias anteriores.
4. Una aprobación se puede usar una sola vez. Después de cinco minutos es necesario consultar de nuevo la misma orden. El servidor rechaza resultados tardíos que contradicen una devolución observada desde el inicio de la consulta. Una notificación por sí sola nunca genera un ticket ni revierte una venta.
5. El consumo de la aprobación, el inventario, el comprobante, Wallet y la clave de reintento se confirman juntos. Ante una respuesta perdida, vuelve a enviar exactamente la misma venta con su `requestId`. Si la terminal y el servidor discrepan, conserva la referencia y escala a conciliación. No cambies a efectivo ni crees un segundo intento para resolver la duda.

El simulador prueba estos pasos con datos ficticios. La habilitación de una terminal física requiere validar por separado sus estados, la recuperación y la conciliación con el proveedor real.

### Revisar una copia sin contactar al proveedor

Tras crear y verificar una [copia privada](README.md#copia-y-recuperación), el responsable del servidor puede revisar un negocio y una sucursal por sus identificadores internos. Ejecuta desde la raíz, en una máquina aislada y con la copia ya descifrada. Evita guardar el resultado en registros compartidos.

```sh
bun --no-env-file scripts/reconcile-point.ts /ruta/privada/respaldo.sqlite NEGOCIO SUCURSAL
```

La consulta es de solo lectura. En `attempts` aparecen los intentos abiertos, las observaciones contradictorias y las discrepancias entre el importe de la orden y los tickets. `externalReference` permite buscar la operación original aunque falte el folio. Los importes están en centavos. `observedPaid` y `observedRejection` indican que se recibió alguna observación de ese tipo en el historial. Para conocer el estado actual se debe consultar al proveedor. `unlinked` identifica tickets Point sin intento asociado. `openLan` muestra el turno compartido abierto y cuántas operaciones llegaron al servidor. La consulta cubre el estado de la copia y carece de información posterior. Un resultado vacío nunca autoriza un segundo cargo.

## Turno compartido por red local

Una nueva reserva en `/lan/open` requiere `box`, el `shiftId` de esa apertura, la `session` LAN y el `secret` del anfitrión. Tauri conserva los identificadores durante la preparación. Al recuperar una apertura interrumpida usa los valores originales. El QR de emparejamiento proporciona al teléfono un enlace temporal al anfitrión. El secreto del servidor permanece en la computadora.

La reserva bloquea el cierre ordinario mientras haya operaciones LAN por confirmar. `/lan/sale` conserva la referencia impresa `PT1` y comprueba la sesión, prueba del anfitrión, secuencia y líneas. `/lan/close` confirma que recibió todas las ventas y libera la sucursal. El cierre de caja ordinario requiere después el mismo `shiftId` y el conteo de efectivo. Las reservas LAN previas a la actualización conservan su sesión y pueden terminar de sincronizar y cerrarse.

## Exportación por páginas

Para generar su propio CSV a partir de los tickets, el cliente solicita `POST /v1/pos/history` con `{"export":true}`. Conserva la primera `version` y envía `{"export":true,"version":42,"before":101}` en cada página siguiente, sustituyendo 42 por esa versión y 101 por el último `before`. Termina al recibir la página vacía con `before: null`. Si una escritura cambia la versión, el servidor devuelve 409. Descarta el archivo incompleto y comienza desde la primera página.

Una cuenta con `export` puede llamar a `POST /v1/pos/export` con `{"kind":"inventory","limit":100}` para inventario activo o `{"kind":"sales","limit":100}` para el historial. Se aceptan de 1 a 500 filas por página. El CSV de ventas incluye importes originales, devoluciones, neto, estado y saldo por medio de pago. Los dos archivos expresan importes en pesos con dos decimales.

1. Escribe el valor `csv` de la primera respuesta en un archivo temporal UTF-8. Incluye marca de codificación y cabecera.
2. Si `after` contiene un número, envía los mismos parámetros con ese `after` y la `version` de la primera página. Añade únicamente el nuevo bloque `csv` al archivo. Así el cliente solo conserva una página en memoria.
3. Cuando `after` sea `null`, cierra el archivo y publícalo. Si recibes 409 por un cambio en la sucursal, descarta el archivo temporal y vuelve a empezar.

El servidor escribe las celdas entre comillas, duplica las comillas internas y antepone un apóstrofo a valores que comiencen con signos de fórmula. Los datos originales permanecen intactos en SQLite.
