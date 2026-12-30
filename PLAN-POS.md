# Plan de las 29 mejoras del punto de venta

Los números siguen la comparativa interna de producto. Las cinco fases empiezan por Fiado y la consulta en Wallet. Cada sección indica lo implementado y lo que falta validar en tienda. La tarifa y las suscripciones actuales se mantienen.

## 1 · Fiado por sucursal y Wallet

**Implementado en el código y probado localmente.** La [guía de uso](FIADO.md) explica cómo activarlo, cómo interpretar el corte y qué probar en un comercio piloto.

| N.º | Mejora | Alcance en esta entrega |
|---:|---|---|
| 6 | Libreta por sucursal | Cuenta por alias y folio, saldo de papel opcional, límite, bloqueo y vencimiento. Sin teléfono del comprador. |
| 7 | Entrega hoy y abonos posteriores | Venta completa, anticipo desde cero, abono por deuda o por orden de vencimiento y comprobante. |
| 8 | Devoluciones y excepciones | Deuda antes de efectivo, devolución parcial, cambio de plazo, condonación y reverso por folio con motivo. |
| 9 | Cartera y cierre diario | Saldo, vencidos, antigüedad, cobros y cargos del día por empleado. La fase 2 añade los filtros históricos y el cierre ampliado. |
| 10 | Recuperar sin duplicar | Reintentos con el mismo identificador, consulta del resultado y control de versión. Falta ensayar apagones en cajas físicas. |
| 12 | Mi cuenta en la tienda | Vínculo voluntario, privado y revocable, saldos, movimientos y compras en Wallet. El seguimiento de aclaraciones por folio se incluyó en la [fase 3](COBRO.md). |

**Validación del piloto.** Probar con dos operadores y dos sucursales. Cargar una libreta, vender sin celular, cobrar en otro turno, devolver parcialmente, revisar el corte, perder la respuesta y recuperar el intento. Detener la ampliación si se duplica un movimiento, aparece una cuenta ajena o caja e historial difieren.

## 2 · Mostrador y cierre

**Implementado en escritorio y móvil y probado localmente.** La [guía de mostrador](MOSTRADOR.md) incluye la plantilla y la prueba en tienda. El piloto físico sigue pendiente.

| N.º | Mejora | Alcance en esta entrega |
|---:|---|---|
| 1 | Código desconocido | Alta desde la venta con precio, unidad y existencia, o solicitud al encargado con el mismo código. |
| 2 | Vista rápida por rol | Favoritos, lector, cobro y cambio con accesos según permisos. |
| 3 | Inventario inicial | Hasta 500 artículos nuevos por CSV, vista previa, duplicados, costos y reversión del lote sin uso. |
| 4 | Movimientos de caja | Entradas, retiros y gastos con comprobante, operador y turno. Los gastos de caja afectan Finanzas una vez. |
| 5 | Corte ciego | Conteo de billetes y monedas, segundo conteo si hay diferencia y auditoría del cierre. |
| 9 | Cierre histórico | Sucursal, fechas, caja, operador y antigüedad del saldo. Se distinguen ventas, cobros y cartera al cierre. |
| 10 | Recuperación | Pruebas con pérdida de respuesta, cinco paradas abruptas del servidor temporal y 100 reintentos en dos cajas. |
| 15 | Impresora y cajón | Pruebas de tickets de 58 y 80 mm y de apertura única con receptor TCP simulado. |
| 21 | Equipo compartido | Cambio de operador, bloqueo tras cinco minutos, revalidación y sesiones separadas por sucursal. |

**Metas a validar en tienda.** Mediana de 20 segundos o menos para tres artículos y menor de 30 segundos para el alta. Comprobar los avisos al dueño, el lector, ambos anchos de papel, el cajón y la recuperación tras un apagón con equipos de ensayo.

## 3 · Cobro y continuidad

**Implementado en el código y probado localmente.** La [guía de cobro y continuidad](COBRO.md) explica la operación en escritorio, móvil y Wallet. Se conserva la tarifa actual.

| N.º | Mejora | Alcance en esta entrega |
|---:|---|---|
| 11 | Tarifas y membresías | Versiones por fecha y entorno, conciliación, vigencias, cancelación al terminar el periodo cubierto, reembolsos y acceso a la libreta tras vencer. |
| 12 | Aclaraciones | Pregunta y respuesta por folio desde Wallet o desde el mostrador, incluso para un saldo de papel. |
| 13 | Recordatorio individual | Autorización revocable, horario y revisión previa. Máximo uno al día. Pausa por liquidación o aclaración abierta. |
| 14 | Transferencia y terminal externa | Verificación manual, referencia única, cotejo por medio e importe contra un extracto CSV y devoluciones visibles. |
| 22 | Fiado con conexión intermitente | Cupo por cuenta reservado por el dueño en un solo equipo y turno de la sucursal, folios provisionales ordenados, sincronización y liberación antes del cierre. |

**Antes del piloto.** Contrastar extractos del comercio y probar el selector de compartir y la recuperación en equipos físicos. La conciliación manual de un pago externo se mantiene separada de la autorización bancaria integrada de la fase 5.

## 4 · Inventario y resurtido

**Implementado para escritorio y móvil.** Consulta la [guía de venta y envases](INVENTARIO.md) y el [flujo de compras y resurtido](COMPRAS.md).

| N.º | Mejora | Alcance en esta entrega |
|---:|---|---|
| 16 | Presentaciones y mayoreo | Códigos y precios por presentación, existencias comunes en piezas, precio por volumen, margen mínimo y devolución proporcional. |
| 17 | Envases | Entregados al vender, pendientes y con depósito. Reembolso por ticket con comprobante y movimiento separado de las ventas y del fiado. |
| 18 | Resurtido | Presupuesto, demanda, días sin stock, margen, pedidos en curso y sugerencias para compartir por proveedor. |
| 19 | Compras | Recepción parcial por artículo, factura, costo, revisión de margen, pago inmediato o a plazo, abonos y cancelación de faltantes. |
| 20 | Resumen del dueño | Tres prioridades por sucursal con acceso a diferencias de corte, vencimientos, caducidades y faltantes. |
| 23 | Báscula y venta por importe | Etiquetas EAN-13 con peso o importe, lectura estable por teclado, tara y cálculo de gramos o mililitros. |

**Validación de campo pendiente.** Ensayar con la báscula, el lector, los envases y las etiquetas de la tienda. Medir durante dos semanas con al menos tres dueños los faltantes y el gasto real respecto al presupuesto y a su periodo anterior.

## 5 · Integraciones y recompra

**Implementación y pruebas locales.** La [guía de la fase 5](INTEGRACIONES.md) detalla qué puede probarse hoy con datos ficticios y qué depende de proveedores autorizados.

| N.º | Mejora | Alcance en esta entrega |
|---:|---|---|
| 24 | Tarjeta integrada | Efectivo y tarjeta Point por sucursal en un solo ticket. Recuperación de orden, cotejo manual de comisión y neto, devoluciones totales y parciales. |
| 25 | Facturación | [Autofactura desde el ticket](PROVEEDORES.md), XML de prueba, cancelación, abonos y devoluciones en entorno de ensayo. |
| 26 | Recompra | [Repetir y compartir en Wallet](RECOMPRA.md). Revisar precios, aceptar sustituciones y elegir horario para recoger. |
| 27 | Recargas y servicios | [Recarga y pago de agua de prueba](PROVEEDORES.md) con referencia, fondeo, margen, comprobante y recuperación de pendientes. |
| 28 | Mercado Libre y entrega local | [Reserva por canal](CANALES.md), consulta de pedidos, costos, envío y devoluciones. Conector de lectura y conciliación a petición del dueño. |
| 29 | Beneficios | [Compras autorizadas](RECOMPRA.md) con aceptación, cupo, puntos, QR de un uso, vencimiento y revocación. |

**Pendiente de campo.** Verificar una terminal y depósitos reales por comercio, contratar y validar timbrado y servicios, revisar privacidad y medir demanda, margen y repetición de pedidos con tiendas piloto. Las pruebas locales no habilitan proveedores ni modifican el precio del plan.
