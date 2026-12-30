# Inventario y compras para tienditas

Guía de la [fase 4](PLAN-POS.md) para Caja conectada y la app móvil. Las reglas, las existencias, el dinero y los pendientes corresponden a la sucursal seleccionada. La configuración es opcional. Si vendes todo por pieza, puedes seguir usando el mismo código de siempre.

| Para hacer esto | Escritorio | Móvil |
| --- | --- | --- |
| Configurar paquetes, mayoreo, envases o etiquetas de báscula | Inventario → [Reglas de venta](outputs/inventario-fase-4/paquetes-escritorio.png) | Más → [Presentaciones](outputs/inventario-fase-4/paquetes-mayoreo-movil.png) |
| Registrar un depósito | [Punto de venta](outputs/inventario-fase-4/envases-escritorio.png) → Cobrar | [Envases al cobrar](outputs/inventario-fase-4/envases-movil.png) |
| Recibir una botella otro día | Punto de venta o Cajas → Recibir envases | Más → Envases |
| Pesar o cobrar por pesos | Producto por kg → [Báscula](outputs/inventario-fase-4/bascula-escritorio.png) | Producto por kg → [Báscula](outputs/inventario-fase-4/bascula-movil.png) o [Por importe](outputs/inventario-fase-4/venta-por-importe-movil.png) |
| Armar un pedido con un límite de gasto | Reabastecimiento → [Calcular resurtido](outputs/inventario-fase-4/resurtido-escritorio.png) | Compras y proveedores → [Surtir con presupuesto](outputs/inventario-fase-4/resurtido-movil.png) |
| Recibir una entrega o abonar | Compras → [pedido](outputs/inventario-fase-4/pedido-escritorio.png) → [recepción](outputs/inventario-fase-4/recepcion-escritorio.png) | Más → Compras y proveedores → [pedido](outputs/inventario-fase-4/recepcion-parcial-movil.png) |
| Ver los tres pendientes principales | Resumen → [Por revisar hoy](outputs/inventario-fase-4/prioridades-escritorio.png) | Inicio → [Por atender](outputs/inventario-fase-4/prioridades-movil.png) |

## Cómo vender un paquete y dos piezas

1. Elige el producto por pieza. Agrega una presentación de seis con código propio y precio de $59 por paquete. Si la pieza cuesta $12, puedes dejar el mayoreo desactivado o definir desde cuántas piezas baja de precio.
2. Escanea una vez el código del paquete y dos veces el código de la pieza. También puedes elegir la presentación en pantalla. De las 24 piezas iniciales quedan 16 al cobrar. Con precio normal de $12 por pieza, la venta suma $83.
3. Si hay mayoreo, las ocho piezas cuentan para llegar al mínimo. El paquete conserva su precio y las dos sueltas usan el mejor precio disponible entre promoción y mayoreo. El margen mínimo se valida sobre el precio de venta, con el costo vigente y los descuentos aplicados.
4. Si el cliente devuelve una parte, indica cuántas piezas. Primero se devuelven las sueltas y después se reparte proporcionalmente el importe de los paquetes. El último reembolso completa el importe exacto aunque la división dé fracciones de centavo.

Puedes dar de alta hasta 12 presentaciones por producto. En un mismo ticket puedes combinar varias unidades de una presentación con piezas sueltas del mismo producto. Los paquetes admiten precio propio y quedan fuera del descuento manual. En el [fiado](FIADO.md) conectado sin envases, el cliente vinculado a Wallet puede ver el detalle de su compra a crédito.

## Cómo manejar los retornables

Define el depósito por pieza. Al cobrar, indica cuántos envases trajo el cliente y por cuántos deja depósito. El resto queda pendiente sin cargo, asociado al ticket. Conserva el comprobante incluso si el cliente no tiene celular.

| Ejemplo de ocho refrescos | Importe |
| --- | ---: |
| Un paquete y dos sueltas | $83 |
| Cinco envases entregados y uno pendiente | $0 |
| Dos depósitos de $2 | $4 |
| Total que paga el cliente | **$87** |
| Cambio si entrega $100 | **$13** |

[Ver el ticket de demostración en PDF](outputs/inventario-fase-4/ticket-envases.pdf). Cuando vuelva el cliente, busca el ticket en **Recibir envases** y confirma cuáles llegaron. Si trae los tres, reembolsa $4 y salda el pendiente. El depósito entra y sale del cajón por separado. La venta, la utilidad y el fiado quedan intactos. Devolver un producto y recibir un envase son dos operaciones independientes.

Los envases se registran en venta directa en efectivo con turno abierto. Si sale dinero se requiere permiso de devoluciones. Las reglas de presentación, mayoreo y envases requieren conexión y una caja sincronizada. Evita combinarlas con pedidos, apartados, terminal integrada, reserva de fiado sin conexión o el QR de beneficios en el cobro. Las cajas en red local (LAN) solo incluyen productos sin reglas especiales. Los productos con depósito dejan de ofrecerse en la tienda en línea. Los pedidos previos conservan su flujo de entrega.

## Cómo pesar y vender por importe

[Imprime esta hoja de prueba a tamaño real](outputs/inventario-fase-4/etiquetas-bascula.pdf). Incluye una etiqueta de peso, otra de importe exacto y una tercera que la caja debe rechazar. Pruébalas con un producto de ensayo sin promociones y con el carrito vacío en cada lectura.

- **Por importe.** Con queso a $159.90/kg, pedir $20 equivale aproximadamente a 125 g. La caja muestra el peso y el cobro de $19.99 según el redondeo al gramo. Revisa el resultado antes de agregarlo. Para líquidos se usan mililitros.
- **Con etiqueta.** Asigna al producto por kg o litro un PLU único de cinco dígitos. El formato EAN-13 lleva prefijo, PLU, cinco dígitos de cantidad o importe y dígito de control. Con PLU `00042`, la etiqueta `2000042001254` indica 125 g o ml. La etiqueta `2100042019997` indica $19.99. Si el importe impreso no coincide al centavo con la tarifa actual para una cantidad válida, vuelve a pesar. Cobrario reserva las combinaciones de ambos prefijos y ese PLU para la sucursal, incluso si el dígito de control no es válido. Así una etiqueta dañada no activa accidentalmente una pieza o un paquete.
- **Con báscula.** En el producto por kg elige Báscula. Para una báscula que escribe como teclado, enfoca la lectura y envía `ST,GS,0.375kg` seguido de Intro. Una tara de 25 g deja 350 g. Con `ST,NT` el equipo ya descontó la tara. La caja descarta lecturas inestables, inválidas o de más de 10 segundos. Vuelve a leer después de desconectar. En navegadores compatibles también puedes elegir un puerto USB serie a 9600 baudios. No se envían instrucciones a la báscula.

Antes de usar equipos en tienda, prueba el lector y la báscula con peso conocido, tara, sobrecarga, desconexión y reconexión. Contrasta el precio en pantalla, la etiqueta y una devolución parcial. Las pruebas automatizadas usan tramas simuladas. Falta validar cada modelo físico.

## Cómo decidir qué surtir

Desde el resumen del dueño entra al corte con diferencias, al pago próximo, al lote por vencer o al producto faltante. Se muestran primero hasta tres acciones. Puedes expandir la lista para revisar las demás.

Indica cuánto puedes gastar y cuántos días quieres cubrir. La lista considera ventas netas de 14 días, existencias, pedidos en tránsito, días sin producto, cobertura y margen. Revisa la lista de cada proveedor antes de compartirla o crear el pedido. Compartirla requiere una acción del usuario. Recibir 8 de 10 piezas agrega 8 y deja 2 pendientes. Registra el costo real y el folio, revisa cualquier aviso de margen y elige pagar o dejar un vencimiento. Un pago desde el cajón disminuye el efectivo del turno sin duplicar el gasto.

La [guía de compras](COMPRAS.md) incluye los pasos de recepción, abonos y cancelación de faltantes, el contrato técnico y el piloto de dos semanas con al menos tres dueños.

## Contrato de Caja

Las rutas son relativas a la API de POS autenticada. La sesión fija el comercio, la sucursal y el usuario. Los importes viajan en centavos y las cantidades en piezas, gramos o mililitros. Usa un `requestId` distinto por escritura y conserva el mismo cuerpo e identificador al reintentar. Si cambia la versión en otra caja, actualiza el detalle antes de actuar.

- `/retail` con `action: "configure"`, `id`, `version` del producto y `retail` reemplaza las reglas. Requiere `prices` y `finance`. El objeto incluye `packs` con nombre, código, tamaño en piezas y precio (`name`, `code`, `size`, `price`), `wholesaleQty`, `wholesalePrice`, `deposit`, `plu` y `minMargin` entero de 0 a 99. Cero desactiva el margen mínimo. Cada paquete debe tener al menos dos piezas y valer como mínimo un centavo por pieza.
- `/sales` conserva el [contrato de ventas](backend/SALES.md). Para el ejemplo, este fragmento se suma a la referencia, el identificador de operación, la caja y su turno. `qty` incluye todas las piezas. `received` corresponde al dinero recibido menos los depósitos. El servidor valida los precios y registra los $4 restantes como movimiento separado en la misma transacción.

```json
{
  "lines": [
    {
      "id": 7,
      "qty": 8,
      "price": 1200,
      "retail": true,
      "pack": { "code": "REF-06", "size": 6, "count": 1, "price": 5900 }
    }
  ],
  "containers": [{ "id": 7, "returned": 5, "paid": 2, "deposit": 200 }],
  "payments": { "Efectivo": 8300 },
  "received": 9600
}
```

- `/retail-list` con `{}` devuelve hasta 500 renglones abiertos, el depósito por reembolsar y los pendientes. Muestra los del vendedor o los de la sucursal con `branchSales`. Con `ref` busca el ticket exacto en la sucursal. Cada registro indica `ticket`, `ref`, `id` de producto, `qty`, `paid`, `pending`, `returned`, `deposit` y `version`.
- `/retail` con `action: "return"`, `ref`, `id`, `version` del renglón de envases, `paid`, `pending`, `box` y `shiftId` reduce los contadores y devuelve un comprobante. Requiere `sell` y, si se reembolsa dinero, `refunds`.
- `/retail-list` con `attempt` igual al identificador de una escritura permite recuperar una respuesta perdida de `/retail`, `/sales` o `/refunds` del mismo usuario y sucursal. Para pedidos y pagos consulta [Compras](COMPRAS.md).

## Actualización y pruebas

Sigue el [procedimiento de respaldo y actualización a SQLite v11](deploy/ci/README.md#actualizar-a-sqlite-v11) antes de actualizar una tienda con datos. Coordina la actualización de Caja, Wallet, móvil y servidor.

Desde la raíz, `bun run test:retail` comprueba Caja y Wallet en navegador con una API y datos de prueba. `bun run test:retail:mobile` ejecuta la prueba móvil con el servidor local de distribución. Los datos, tickets y capturas de esta guía son ficticios.
