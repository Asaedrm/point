# API de caja e inventario

Todas estas rutas reciben JSON por POST bajo `/v1/pos`. La API valida la credencial de servicio y la sesión de personal en `X-Point-Session`. La sucursal y el comercio proceden de esa sesión. El propietario puede seleccionar otra sucursal de su comercio con `X-Point-Branch`. El cliente nunca debe incluir credenciales del servicio en código público.

## Primera venta

Con una sesión de propietario o encargado, registra un producto en `/products`.

```json
{"requestId":"producto-001","name":"Pan","code":"7501000000012","category":"Alimentos","price":1000,"cost":450,"stock":10,"min":3,"image":"1.png"}
```

Abre la caja con `/tills`. Cada importe representa centavos de MXN.

```json
{"requestId":"apertura-001","action":"open","box":"Caja 01","amount":10000}
```

Consulta `/quote` con el identificador devuelto por `/products`. En este ejemplo se obtuvo 1.

```json
{"lines":[{"id":1,"qty":2}]}
```

Confirma el precio unitario que devolvió la cotización al enviar `/sales`.

```json
{"requestId":"cobro-00001","box":"Caja 01","lines":[{"id":1,"qty":2,"price":1000}],"payments":{"Efectivo":800,"Tarjeta":1200},"received":2200}
```

El ticket registra una venta de 20 pesos. La caja conserva 8 pesos en efectivo y devuelve 2 de cambio. La respuesta incluye el folio numérico y la referencia aleatoria `ref` para consultar, cambiar o devolver productos.

Al imprimir sin conexión, el dispositivo genera una referencia con el prefijo `PT1` y 32 dígitos hexadecimales aleatorios. Envía esa referencia en `ref` para ventas y apartados o en `replacementRef` para el nuevo ticket de un cambio. Así el QR se conserva al sincronizar. El folio numérico local es provisional hasta que el servidor confirme la operación.

Si se pierde la respuesta, repite la misma operación con el mismo `requestId` de 8 a 100 caracteres ASCII entre letras, números, guion y guion bajo. Hazlo desde la misma cuenta, función y sucursal. Cambiar los datos o la ruta con la misma clave genera HTTP 409. Cada acción nueva requiere una clave nueva. El cliente debe guardar esa clave antes del primer envío.

## Consultas

Para listar sin filtros envía `{}`. Los cajeros reciben precios de venta sin costos de adquisición ni asignaciones internas de lotes.

| Ruta | Datos y resultado |
| --- | --- |
| `/catalog` | Devuelve hasta 500 productos por página con importe, existencias, unidades disponibles, versión y promociones. Filtra con `id` o `code`. Avanza con `after` igual al último identificador. Encargados y propietarios ven también lotes y productos archivados. Cada página de productos admite cursores `afterLot` y `afterPromotion` para lotes y promociones adicionales. |
| `/quote` | `lines` con 1 a 500 productos distintos y cantidades enteras. El precio es opcional. Si se envía, debe coincidir con el vigente. La consulta no reserva unidades. |
| `/history` | Devuelve `sales` de la sucursal de más reciente a más antigua. `before` permite continuar desde el último identificador. Con `ref` devuelve un solo ticket y sus devoluciones. |
| `/registers` | Cajas abiertas y cerradas. Encargados y propietarios obtienen además fondos, efectivo y cortes paginados por `before`. |
| `/pending` | Carritos pausados y solicitudes de autorización, paginados por `before`. El propietario ve las solicitudes de la sucursal. Los demás usuarios ven las propias. |
| `/movements` | Para administración. Devuelve hasta 500 movimientos en orden ascendente. Envía el último `after` para leer cambios posteriores. |
| `/stocktake` | Para administración. Devuelve el conteo en curso, el mínimo asignado a lotes y los productos cuyo inventario cambió. |
| `/summary` | Para administración. `from` inclusivo y `to` exclusivo, en milisegundos Unix, filtran por fecha de venta. Devuelve importe bruto, devoluciones, total neto, conteo y promedio de tickets con saldo. Las unidades físicas y alertas de mínimos corresponden al momento de la consulta. |

## Operaciones de administración

Todas requieren `requestId`. El encargado y el propietario pueden administrar productos, movimientos, cierres y promociones. Solo el propietario puede traspasar entre sucursales y autorizar una devolución de cajero.

| Ruta | Campos y reglas |
| --- | --- |
| `/products` | Alta como en el ejemplo. Para editar incluye `id`, `version` actual y los campos que cambian. Usa `archived` para archivar o reactivar. El código UPC-A y su EAN-13 con cero inicial son equivalentes. Las existencias posteriores al alta se ajustan con movimientos. |
| `/stock` | `id`, `action` de tipo `in`, `out` o `waste`, `qty` positiva y `reason`. Una merma sobre lote incluye `lotId`. Sin ese campo solo se restan unidades libres. `version` es opcional y bloquea un ajuste obsoleto. |
| `/lots` | `productId`, `code`, `expiry` en formato AAAA-MM-DD y `qty`. Asigna stock físico sin lote. La venta consume primero lotes vigentes con vencimiento más próximo, luego unidades sin lote. La fecha local del servidor rige vigencias y caducidades. |
| `/counts` | `action: save` guarda hasta 500 líneas con `id`, `version` y `qty` contada. `remove` quita un `id`, `discard` descarta todo y `apply` comprueba versiones y aplica el conjunto en una transacción. |
| `/transfers` | `id`, `qty` y `destination` con el identificador de la sucursal destino. Transfiere existencias sin lote e identifica el producto por código. |
| `/promotions` | `productId`, `name`, `min`, `percent` de 1 a 99, `start` y `end` como fechas inclusivas y `active`. Incluye `id` para editar. Se aplica el mayor descuento elegible con redondeo al centavo. |
| `/tills` | `box` y `action`. `create` registra una caja cerrada. `open` abre o crea con el fondo `amount`. `close` recibe `amount` contado y registra el corte con esperado y diferencia. |

## Operaciones de venta

- `/sales` valida la caja abierta, el stock vigente, el precio de cada línea y la suma de los pagos. Admite Efectivo, Tarjeta, Transferencia y NFC. Solo permite excedente en `received` cuando hay efectivo. `paymentRef` es una referencia opcional de conciliación. El servidor registra medios de pago declarados y no realiza cobros bancarios.
- `orderId` en la venta enlaza un pedido listo y marca su entrega en la misma transacción. `walletToken` vincula la entrega privada del comprobante y las actualizaciones por devolución. El cliente obtiene este token en `/resolve`.
- `/paused` recibe `action: hold`, `box`, `lines` y opcionalmente `walletToken`. Para recuperar usa `resume` e `id`. Se vuelve a cotizar. Si falla la recuperación, la pausa continúa guardada. `discard` elimina la pausa.
- `/approvals` recibe `action: request`, `ref` y `box` de un cajero. El propietario responde con `action: approve` o `reject` e `id`. La autorización se consume una vez al confirmar la devolución de ese usuario, comprobante y caja. Al cerrar la caja vencen las solicitudes pendientes y las autorizaciones sin usar.
- `/refunds` recibe `ref`, `box` y `lines` con `id` y `qty` a restituir. Opcionalmente `replacement` contiene las líneas nuevas con su precio vigente para un cambio. El crédito se asigna primero al efectivo y luego a los demás medios originales. Las unidades vuelven al lote de origen. Si no se puede confirmar la reposición, el ticket, la caja y el inventario conservan su estado anterior.

Las pruebas de este módulo se ejecutan desde `backend/` con `cargo test --locked sales::`.

## Exportación por páginas

El propietario y el encargado pueden llamar a `POST /v1/pos/export` con `{"kind":"inventory","limit":100}` para inventario activo o `{"kind":"sales","limit":100}` para el historial. Se aceptan de 1 a 500 filas por página. El CSV de ventas incluye importes originales, devoluciones, neto, estado y saldo por medio de pago. Los dos archivos expresan importes en pesos con dos decimales.

1. Escribe el valor `csv` de la primera respuesta en un archivo temporal UTF-8. Incluye marca de codificación y cabecera.
2. Si `after` contiene un número, envía los mismos parámetros con ese `after` y la `version` de la primera página. Añade únicamente el nuevo bloque `csv` al archivo. Así el cliente solo conserva una página en memoria.
3. Cuando `after` sea `null`, cierra el archivo y publícalo. Si recibes 409 por un cambio en la sucursal, descarta el archivo temporal y vuelve a empezar.

El servidor escribe las celdas entre comillas, duplica las comillas internas y antepone un apóstrofo a valores que comiencen con signos de fórmula. Los datos originales permanecen intactos en SQLite.
