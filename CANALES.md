# Canales y entregas

El propietario puede registrar entregas locales desde **Canales y entregas** en Caja o **Más → Canales y entregas** en móvil. La sucursal debe estar conectada y sincronizada. Estas órdenes llevan su propio registro. El cobro es externo y el dinero del cajón se mantiene separado. Las entregas creadas aquí son independientes de los pedidos para recoger en la tienda de Wallet.

**Mercado Libre permanece desconectado por defecto.** El conector consulta la API mexicana solo cuando el dueño solicita una operación y el servidor tiene una cuenta autorizada. Nunca publica inventario, cambia estados en Mercado Libre, hace cobros ni envía reembolsos. Se probó con documentos ficticios y un transporte simulado. Falta el piloto autorizado.

## Entrega de una venta local

1. Elige **Nueva entrega** y selecciona un artículo por pieza con costo registrado, sin envase y con existencias disponibles fuera de lotes. Cada pedido admite un SKU y varias piezas. Si se necesita un pedido con varios productos, este piloto aún no sirve para ese caso.
2. Escribe una referencia única, la fecha de hoy o de los próximos 90 días, horario y punto de entrega. Usa la ubicación mínima necesaria. La ubicación se conserva en el servidor con el pedido. No anotes datos bancarios, contraseñas ni números de tarjeta.
3. Revisa el precio unitario vigente, número de piezas, la comisión total y lo que te cobra el repartidor. Confirma para reservar. La mercancía sigue en la sucursal, pero deja de estar disponible para una venta nueva. Mientras siga **Reservado** puedes cancelar.
4. Al entregar el paquete al repartidor, pulsa **Confirmar salida**. La reserva se convierte en salida de inventario. Marca **Confirmar entrega** cuando hayas verificado la entrega y el pago por fuera de la caja.
5. Ante una devolución, comprueba el reembolso externo y recibe físicamente la mercancía. Registra cuántas piezas vuelven a estar en condiciones de venta, cuánto te reembolsaron de comisión y el transporte adicional. Una entrega fallida en ruta se revierte completa. Las entregas locales ya completadas admiten devoluciones parciales.

No vuelvas a registrar estas entregas como ventas de mostrador. El historial de canales, su resumen y sus márgenes se consultan por separado de las ventas, las cuentas por cobrar y el corte de Caja. Tampoco generan puntos.

## Cómo leer el margen

[Ejemplo de entrega en Caja](outputs/integraciones-fase-5/entrega-escritorio.png)

| Pedido de dos bolsas de café | Importe |
|---|---:|
| 2 × $120 | $240 |
| Costo de dos bolsas a $60 | −$120 |
| Comisión | −$5 |
| Envío pagado por el negocio | −$25 |
| **Margen después del envío** | **$90** |

Si se reembolsa una bolsa y queda apta para la venta, el margen pasa a $30 cuando se conservan la comisión y el envío. Si esa bolsa se pierde, queda una pérdida de $30. El costo se fija al registrar el pedido, aunque cambie la siguiente compra al proveedor. El resumen incluye entregas completadas y devoluciones. Las cifras de los pedidos pendientes son estimaciones. El margen excluye impuestos, gastos generales y costos no registrados.

## Piloto de Mercado Libre

[Ejemplo de una publicación con inventario reservado](outputs/integraciones-fase-5/canal-escritorio.png)

En una base temporal, con `POINT_WALLET_DEMO=1` y sin `POINT_RELEASE=1`, aparece **Simular Mercado Libre**. Usa solo productos ficticios. El simulador comparte el inventario de esa base para poder probar la competencia entre canales. Los pedidos simulados se separan por origen y nunca consultan al proveedor.

1. Crea una pieza con precio de $120 y costo de $60. En **Publicaciones y pedidos → Vincular SKU**, asigna `MLM1234567`, SKU `CAF-500` y reserva una pieza.
2. Intenta vender la última pieza desde otra caja. Debe aparecer agotada. Importar o simular el pedido transfiere la reserva de la publicación a la orden una sola vez.
3. Simula un precio de $155, envío de $30 y comisión de $15. Verifica margen de $50. Confirma la salida y entrega o cancela antes de despachar.
4. Una cancelación previa a la salida devuelve las piezas a la publicación. En el simulador, usa **Conciliar** para reducir la cantidad asignada a cero. En una devolución posterior, indica las piezas aptas para la venta. En una conexión autorizada se conserva también la cantidad que el proveedor volvió a publicar.

### Reserva y conciliación

Antes de vincular una oferta externa, pausa la publicación, comprueba que no tenga ventas pendientes previas y verifica físicamente la mercancía. **Antes de subir stock en Mercado Libre**, registra en Cobrario el total que planeas ofrecer, espera la confirmación de inventario apartado y solo entonces actualiza la publicación desde Mercado Libre. Usa **Conciliar** después del cambio y antes de despachar. Las existencias reservadas se descuentan de la disponibilidad de Caja, LAN y tienda en línea. La escritura de la reserva y el descuento de inventario están serializados en SQLite.

El conector toma como referencia las unidades vendidas al vincular. Conserva existencias para órdenes pendientes de importar aunque la cantidad pública haya bajado. Si el stock observado supera la reserva, necesita disponibilidad local para aumentarla. Una discrepancia o una orden sin correspondencia obliga a revisar la publicación. Para liberar sobrantes en una cuenta conectada, pausa la oferta, déjala en cero, concilia sus ventas y confirma la revisión. La liberación exige que el contador vendido corresponda a las órdenes conciliadas.

El dueño introduce la referencia de una orden pagada posterior al vínculo. Se cotejan vendedor, artículo y SKU, precio, comisión, moneda y flete del remitente. La salida y entrega se verifican con el envío. Una devolución requiere reclamo de la misma orden, cierre y dinero reembolsado, además de la revisión física del dueño. Si faltan datos, el servidor rechaza la operación. Corrige la información en el canal de origen y vuelve a consultar.

**Límites del piloto.** Se admite una unidad por orden externa con una sola publicación estándar MLM, un vendedor por sucursal, pesos mexicanos y hasta 500 vínculos por sucursal. Se excluyen paquetes, variantes, Full, ubicaciones múltiples identificadas y envíos agrupados. No hay importación automática, webhooks ni escritura remota. La protección de la última unidad abarca las existencias que se reservaron previamente. Una modificación independiente en Mercado Libre por encima del cupo, un cambio de oferta o una venta no conciliada pueden crear diferencias. Suspende la publicación mientras se revisan. No pongas en un lote mercancía ya apartada.

### Configuración de solo lectura

El proceso del puente admite `POINT_ML_READONLY_FILE` con la ruta absoluta de un archivo privado, fuera del repositorio, con permisos 0600. Una entrada de ejemplo sin credenciales funcionales sería

```json
[
  {
    "tenant": "comercio-de-prueba",
    "branch": "centro",
    "mode": "test",
    "seller": "123456789",
    "readOnly": true,
    "accessToken": "<credencial temporal de prueba>"
  }
]
```

El administrador del entorno administra la autorización y la rotación fuera de las aplicaciones. El puente relee el archivo en cada solicitud. Nunca escribas un token en la pantalla, el código, pruebas o logs. El vendedor debe corresponder al comercio y sucursal autenticados, y la API debe identificar la cuenta de prueba. La opción `ml` se restringe a una instancia identificada como producción, versión de distribución, sin marca de pruebas y con autorización operativa explícita mediante `POINT_ML_READONLY_LIVE=1`. No se activa en esta entrega. El servidor consulta la identidad de la cuenta y utiliza solo GET a rutas fijas de la API oficial, sin redirecciones. Al quitar la entrada se bloquean las consultas nuevas. Concilia y libera las reservas antes de desconectar.

### Contrato y comprobaciones

- `POST /api/pos/channels-list` admite `{}`, `{before}` para páginas de 100 pedidos, `{id}` para detalle y últimos 100 eventos o `{attempt: requestId}` para recuperar el resultado de una escritura del mismo usuario.
- `POST /api/pos/channels` admite `mode` local o demo, `requestId` único por escritura y acciones `link`, `sync`, `create`, `dispatch`, `deliver`, `cancel` y `return`. Los importes técnicos viajan en centavos. Los cambios exigen el identificador y versión de la publicación o pedido. Los reintentos exactos devuelven el resultado registrado.
- `POST /api/pos/channels-ml` consulta la configuración con `action: "status"`. Para otras acciones, el puente calcula los campos externos desde el proveedor. La aplicación nunca puede invocar directamente la ruta interna. No repitas una operación con otra referencia si la respuesta se pierde. Consulta el estado primero.
- En consola local, tras compilar el binario de depuración Rust y Caja, ejecuta `cargo test --manifest-path backend/Cargo.toml --locked channels_`, `bun --no-env-file test tests/channels-provider.test.ts` y `bun --no-env-file tests/channels-web-e2e.ts`. Para móvil, desde `mobile`, usa `flutter test --no-pub test/channels_test.dart`.
- Antes de ampliar el piloto, cuenta los comercios consultados que venden cada semana en Mercado Libre y los que hacen entregas locales. Contrasta ese dato con sucursales que completan órdenes reales, margen por entrega, devoluciones, diferencias de stock y ventas duplicadas. Excluye simulaciones y cuentas de prueba. Aún no hay mediciones de campo.

La integración toma como referencia la documentación oficial de [usuarios](https://developers.mercadolibre.com.mx/es_mx/servicios-consulta-usuarios), [publicaciones y stock](https://developers.mercadolibre.com.mx/es_mx/producto-sincroniza-modifica-publicaciones), [órdenes](https://developers.mercadolibre.com.mx/es_mx/gestiona-ventas), [costos de envío](https://developers.mercadolibre.com.mx/productos-recibe-notificaciones/mercado-envios-costos-y-cotizaciones), [reclamos](https://developers.mercadolibre.com.mx/en_us/working-with-claims) y [devoluciones](https://developers.mercadolibre.com.mx/es_mx/gestionar-devoluciones).
