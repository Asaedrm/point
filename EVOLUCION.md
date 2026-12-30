# Cobrario · Plan de evolución y piloto en México

**Recomendación de lanzamiento.** Mantener la venta diaria gratis y cobrar por entender la demanda y coordinar sucursales. Probar **Esencial $0, Pro $79 y Plus $149 MXN al mes por negocio**. Empezar con tiendas de abarrotes y mostradores que ya tengan un celular con cámara. Una primera venta debe poder hacerse sin comprar lector ni terminal.

Esta versión se publicó y se verificó en staging el 27 de diciembre de 2026 UTC. Las suscripciones de prueba simulan importes y vencimientos. No generan cargos, renovaciones ni ingresos. La promoción a producción requiere verificación independiente.

## Qué recibe cada comercio

| Plan | Necesidad del dueño | Funciones del candidato |
| --- | --- | --- |
| Esencial | Saber qué reponer y cobrar aun si falla internet | Caja web, escritorio y móvil, escaneo, lector local, venta en efectivo durante la sesión, categorías, búsqueda, stock bajo, más y menos vendidos, 7 o 30 días |
| Pro | Decidir cuánto preparar y a qué hora cubrir el mostrador | Todo lo anterior, hasta 90 días, desglose de unidades por producto, día de la semana y hora e informe PDF |
| Plus | Coordinar varias tiendas y detectar temporadas | Todo lo anterior, hasta 365 días, comparación de ventas netas entre sucursales en **Mi negocio** y caja local compartida entre escritorio y Android |

El precio cubre el negocio. El rol sigue determinando qué datos puede ver cada empleado. Los periodos limitan la consulta de inventario. Al volver a Esencial se conservan tickets y existencias.

- **Gratis.** El escaneo y la continuidad de la caja reducen la barrera de entrada. Conservar también las devoluciones, la resolución de pendientes y la exportación. Evitar bloquear una venta por alcanzar una cuota mensual.
- **Pro.** Una tienda puede filtrar bebidas, elegir viernes y consultar las 18 h. Si el ahorro mensual en mermas o reposición supera $79, hay un motivo concreto para pagar. Medirlo con el dueño durante el piloto.
- **Plus.** El valor adicional se justifica si la comparación cambia una compra o un traspaso entre locales. En un solo local, probar si atender una fila desde el celular evita perder ventas sin comprar otra computadora.
- **Lectura de las cifras.** El ranking cuenta unidades netas, incluye productos activos con cero ventas y resta devoluciones del intervalo original. Revisar días agotados antes de retirar productos con pocas ventas. La API usa el desplazamiento UTC actual del equipo para todo el periodo. Una próxima versión debe guardar la zona horaria por sucursal y distinguir la hora de venta sin red de la hora de confirmación también en la cola individual. Los tickets de caja compartida ya conservan la hora local de venta ajustada con la hora del servidor.

### Referencias de mercado

Alegra México publica POS Lite a $199 MXN mensuales más IVA e incluye CFDI. Su oferta anual para clientes nuevos reduce el equivalente mensual a $149.25 durante el primer año. Cobrario todavía carece de timbrado fiscal operativo. La comparación orienta el precio de entrada y no implica equivalencia funcional. [Alegra México, precios de POS](https://www.alegra.com/mexico/precios/)

Loyverse ofrece inventario esencial gratuito y cobra USD 25 mensuales por tienda por inventario avanzado, con funciones de compras y transferencias. Esa estructura respalda mantener gratis el control básico y cobrar por herramientas de gestión. Su unidad de cobro es distinta. [Loyverse, gestión de inventario](https://loyverse.com/es/advanced-inventory)

Los precios de Cobrario son hipótesis para validar. Antes de publicar tarifas definitivas, confirmar costos contratados, tratamiento de impuestos y precio final mostrado al comercio.

## Cómo probar el candidato

1. En el celular, dar de alta tres productos sin pedir categoría. Escanear uno dos veces, cobrar en efectivo y devolver una unidad. Comprobar una unidad neta y dos productos sin ventas. En web, asignar dos categorías, combinar categoría y orden ascendente, exportar el CSV y cotejarlo.
2. En Esencial, confirmar que la API restringe los periodos superiores a 30 días. Activar Pro desde **Planes y suscripción** o **Más → Suscripción**. Comparar una hora contra los tickets de esa franja. Activar Plus y validar dos sucursales con ventas distintas. Cancelar y comprobar que los datos permanecen.
3. Con la cuenta autorizada de plataforma, abrir **Cupones de suscripción** en Admin. Probar un mes gratis de Pro, un descuento fijo y uno porcentual. Definir fecha inicial inclusiva, fin exclusivo, plan, cupo global y estado. Se permiten de 1 a 12 meses gratis y un canje por código y negocio.
4. Probar un cupón con un único uso. Cotizar en dos negocios, confirmar simultáneamente y comprobar un solo canje. Repetir la confirmación ganadora con la misma solicitud después de perder la respuesta. Probar además pausa, fecha vencida, plan incorrecto y edición concurrente.
5. El descuento fijo o porcentual afecta al primer mes. La vigencia marca cuándo se canjea y el beneficio comienza al confirmar. En staging una nueva activación reemplaza el periodo vigente. En producción definir antes el tratamiento de saldo pendiente, prorrateo, reembolsos y cambios de plan.

### Sin conexión y red local

- **Incluido en Esencial.** Iniciar con internet, cargar la sucursal y comprobar **Al día**. La sesión dura hasta 12 horas desde el inicio. Durante el corte se pueden encolar ventas en efectivo. El historial descargado puede ser parcial. Al reconectar, el servidor revalida rol, precios, caja y stock. Dos cajas desconectadas pueden intentar vender la última unidad. Conservar y resolver la cola antes de borrar datos o cambiar de cuenta.
- **También gratis.** El teléfono puede ser una caja autónoma o funcionar como lector del escritorio Tauri por Wi‑Fi local con QR temporal y TLS. Como lector envía códigos al ticket del escritorio. La vinculación no replica la base entre cajas. El inicio en frío, los cambios de plan y las consultas nuevas de Wallet requieren conexión. [Operación sin conexión](backend/README.md#operación-sin-conexión)
- **Caja local Plus en pruebas.** La computadora dirige la venta en efectivo y el celular lleva su propio carrito. El servidor reserva la sucursal en línea y rechaza la escritura de otra caja sobre el mismo inventario. Se requiere una sola sucursal, una computadora y un Android en la misma red privada. Si el Wi-Fi falla, el teléfono se detiene. La computadora conserva los tickets en SQLite y los reenvía en orden. La caja queda reservada hasta la confirmación del cierre con internet. [Guía de ensayo y recuperación](deploy/staging/README.md#caja-local-plus)

### Categorías e informes de pago

Permitir guardar el producto sin interrumpir el cobro. El celular conserva la clasificación existente sin mostrarla. En web y escritorio, el campo propone la categoría de productos con la misma primera palabra y, si no hay precedentes, una opción de un diccionario local. Por ejemplo, «Leche entera» puede sugerir «Lácteos». Si el comercio ya usa «Refrigerados» para leche, se prefiere su nombre. Una coincidencia ambigua queda a elección del usuario. La sugerencia se aplica al aceptarla. El filtro **Sin categoría** permite ordenar el catálogo por tandas después. En web y Mac se puede marcar el grupo visible, revisar el número de artículos y aplicar una categoría. Cada modificación conserva la versión de su producto. Si hay conflicto hay que revisar qué artículos quedaron pendientes.

La generación de PDF es viable desde Pro porque el archivo se compone en el dispositivo y no necesita almacenamiento permanente en el VPS. En web y Mac, **Inventario → Informe PDF** consulta ventas netas, devoluciones, tickets con saldo y ticket promedio de la sucursal. Distingue los totales de la tienda del análisis de unidades filtradas por producto, día y hora. En Android se comparte el informe de inventario filtrado. Se necesita una consulta actual del plan y de los datos. Pro permite hasta 90 días y Plus hasta 365. Se mantienen los tickets básicos sin costo. Las consultas del resumen y del detalle son independientes, por lo que para conciliar se recomienda generar el informe después de sincronizar y terminar el turno.

Para el piloto conviene medir cuántos usuarios terminan su primer informe, si repiten a la semana siguiente y si lo usan para definir compras. Una posible ampliación de Plus sería comparar sucursales en el mismo PDF. La comparación actual está en **Mi negocio** en la aplicación del comercio.

## Qué midieron las pruebas de rendimiento

Ejecutar desde la raíz con `cargo build --manifest-path backend/Cargo.toml --locked --release` y después `bun backend/capacity.ts`. El [ensayo reproducible](backend/capacity.ts) solo crea bases temporales. Se ejecutó en macOS ARM64, Bun 1.4.3, API Rust optimizada por HTTP local, SQLite WAL con sincronización FULL, una sucursal, 20 productos y ocho solicitudes concurrentes.

| Venta en efectivo | Tickets | Crecimiento por ticket | Ventas/s | Mediana | Percentil 95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Un artículo | 5 000 | 1 942 B | 642 | 11.24 ms | 24.01 ms |
| Cinco artículos distintos | 5 000 | 4 446 B | 550 | 12.31 ms | 28.81 ms |

Cada base partió de 475 136 B. Tras consolidar el WAL, los archivos midieron 10 186 752 y 22 704 128 B. Incluyen movimientos, auditoría, índices y 5 000 registros de idempotencia por caso. Reenviar el primer ticket conservó el total. Se excluyeron Wallet, pagos externos, TLS, la interfaz y el puente de Bun. El ensayo del VPS se describe por separado.

Después de apagar la API se distribuyeron los mismos tickets en 30 días simulados de 8 a 20 h, UTC−6. El crecimiento resultante fue de 2 009 y 4 656 B por venta. El [agregado de inventario](backend/src/membership.sql) guarda unidades por producto y tramos de 15 minutos. Ambas consultas dieron los mismos 1 680 grupos. Se alternaron 30 mediciones por consulta con SQLite 3.51.0 de Bun.

| Consulta por producto, día y hora | Leer JSON de tickets | Leer agregados | Mejora de mediana |
| --- | ---: | ---: | ---: |
| Un artículo | 8.59 ms | 1.82 ms | 4.71 veces |
| Cinco artículos | 32.35 ms | 5.43 ms | 5.96 veces |

Esta mejora corresponde a la lectura SQL. Los agregados añaden trabajo al guardar y devolver. Antes de aumentar recursos, medir escrituras, lectores concurrentes y memoria con catálogos grandes. La consulta actual admite hasta 100 000 combinaciones. Al acercarse al límite, agregar por producto o franja en el servidor y paginar resultados. La [copia por sucursal](backend/SNAPSHOT.md) también tiene límites de tamaño.

### Medición del VPS de staging

El [ensayo aislado del VPS](deploy/staging/isolated-bench.ts) arrancó la imagen de la API sobre un duplicado de la copia de seguridad, con red externa desactivada y los límites de CPU, RAM y procesos de staging. Se vendieron cinco productos por ticket en efectivo. Ocho solicitudes concurrentes completaron 1 000 tickets, 5 000 unidades y $50 000 MXN ficticios. Se comprobaron el total, las existencias finales y las unidades de cada producto. Ninguna de esas ventas se guardó en el negocio de staging.

| Medición | Mediana | Percentil 95 | Alcance |
| --- | ---: | ---: | --- |
| Escritura directa en Rust dentro del VPS | 10.88 ms | 17.24 ms | 676 tickets/s en una ráfaga de unos 1.5 segundos, sin proxy ni internet |
| Inventario por HTTPS desde la Mac | 60.88 ms | 66.82 ms | 24 lecturas secuenciales de 30 días en Esencial, 24 productos con ventas, tras publicar la web |

La primera ronda de 24 lecturas HTTPS dio 61.40 ms de mediana y 78.40 ms en el percentil 95. Estas pruebas cortas permiten detectar regresiones. No establecen capacidad sostenida, número de comercios simultáneos ni garantías de servicio. El puente tiene un límite global de 3 600 solicitudes por minuto, equivalente a 60 solicitudes por segundo en promedio. Cada venta puede generar varias consultas. Antes de abrir al público, medir el flujo completo, revisar el límite por negocio y aislar el tráfico de informes del de caja.

## Cuánto cabe en el VPS

La lectura de Coolify mostró 239 GiB de disco total, 218 GiB disponibles, 7.5 GiB de RAM con 5.2 GiB disponibles, sin memoria de intercambio y 3.2 MiB en el directorio SQLite con sus copias. El [contenedor de API](deploy/staging/compose.yaml) tiene un límite de 1.5 CPU y 768 MiB. Esa disponibilidad es puntual y compartida.

Presupuestar los **200 GB decimales** indicados por el propietario. Asignar provisionalmente 80 GB a la base activa, 80 GB a una copia completa transitoria y 40 GB a WAL, migraciones y margen. Mantener las copias históricas fuera del VPS y eliminar la copia transitoria solo después de verificar la externa. Recalcular si otros servicios consumen ese espacio.

Usar entre 6 000 y 8 000 B por venta como hipótesis inicial con holgura. En 80 GB caben entre 10 y 13.3 millones de tickets equivalentes antes de descontar datos ajenos a ventas. Revisar semanalmente el crecimiento por negocio incluyendo Wallet, catálogos, devoluciones y registros. Evitar guardar imágenes y PDF pesados en SQLite.

| Comercios activos | Tickets diarios por comercio | Crecimiento anual a 8 000 B | Días hasta 80 GB desde vacío |
| ---: | ---: | ---: | ---: |
| 100 | 50 | 14.6 GB | 2 000 |
| 1 000 | 20 | 58.4 GB | 500 |
| 1 000 | 50 | 146 GB | 200 |

Con 1 000 comercios, 8 % de pago, 100 tickets diarios por cliente de pago y 20 por gratuito, se generan 26 400 tickets diarios y **77.1 GB al año**. Preparar ampliación o archivo antes de esa escala. Conservar los agregados necesarios para comparar 365 días con los 365 anteriores y validar devoluciones de tickets archivados.

Activar alertas al llegar a 40, 56 y 68 GB activos. Adelantar la ampliación si quedan menos de 90 días según el crecimiento de las últimas cuatro semanas. Medir también espacio realmente libre, tamaño del WAL, antigüedad del último respaldo restaurable y uso máximo de RAM. Una sola máquina sigue siendo un punto de fallo.

## Economía mensual y sensibilidad del precio

Escenario ilustrativo en MXN antes de impuestos. Sustituir los supuestos por facturas, tiempos de soporte y condiciones del proveedor. Un negocio activo registra al menos una venta en los últimos 30 días. La proporción de pago cuenta solo negocios con pago confirmado. Las pruebas gratuitas quedan en el denominador.

- Suponer $1 800 al mes fijos entre VPS ($800), respaldos y monitoreo ($300) y operación ($700). Añadir $1.50 por negocio activo y $11 por negocio de pago para soporte adicional. Simular una comisión de cobranza de 4 % más $3 por mensualidad.
- Con 80 % de los clientes de pago en Pro y 20 % en Plus, el precio medio es $93. Con 8 % de descuentos efectivos, el ingreso medio sería $85.56 y quedarían $68.14 por pagador tras comisión y soporte adicional.
- El saldo mensual estimado es `pagadores × 68.1376 − activos × 1.50 − 1 800`. Excluye adquisición, desarrollo, impuestos, contracargos y sueldo completo del fundador. Representa cobertura de operación, previa a esos gastos.

| De 1 000 activos | Pagadores | Cobros tras descuentos | Saldo mensual estimado |
| ---: | ---: | ---: | ---: |
| 2 % | 20 | $1 711 | −$1 937 |
| 5 % | 50 | $4 278 | $107 |
| 8 % | 80 | $6 845 | $2 151 |
| 12 % | 120 | $10 267 | $4 877 |

**Punto de equilibrio con 1 000 activos.** Se requieren 49 pagadores. Cambiando un supuesto a la vez, hacen falta 60 si todos eligen Pro, 63 con descuentos del 25 %, 58 al duplicar el soporte adicional o 137 al sumar $6 000 de trabajo mensual. Mantener el precio durante el piloto y limitar descuentos antes de reducir la tarifa.

Un mes gratis para 20 cuentas Pro representa hasta $1 580 de valor de lista concedido. Comparar con un grupo sin cupón y medir pagos acumulados a 90 días por comercio invitado. Separar cotizaciones, activaciones, pruebas gratuitas y cobros liquidados en el panel financiero.

## Hitos y criterios para avanzar

| Etapa propuesta | Trabajo | Evidencia para avanzar |
| --- | --- | --- |
| Semana 1 · Integridad en staging | Usar datos ficticios en web, Mac y teléfono. Ensayar desconexión, conflictos, revocación y cupos. | 100 reintentos sin duplicados, cero cruces de datos entre negocios y ventas netas conciliadas con tickets y devoluciones. |
| Semana 2 · Capacidad y recuperación | Probar en una copia aislada con los límites del VPS, 25 ventas/s durante 30 minutos, picos de 75/s y consultas de reportes. Restaurar una copia cifrada externa en otra ruta. | Objetivos de venta p95 menor a 500 ms, errores del servidor menores a 0.1 %, sin caída por memoria y sin pérdida de operaciones confirmadas durante la prueba. Demostrar recuperación en 60 minutos con pérdida máxima de 15 minutos ante desastre. |
| Semanas 3 y 4 · Piloto guiado | Invitar a 20 tiendas a ensayar con catálogo ficticio, incluyendo cinco con varias sucursales. Observar primer escaneo, ticket, reposición y comparación. | Al menos 16 completan su primera venta en menos de 10 minutos sin ayuda. Al menos 10 consultan el ranking dos veces por semana. Documentar qué decisiones cambiaron. |
| Antes de cobrar | Separar dominios, datos y secretos de producción. Proteger almacenamientos locales, verificar identidad, instalar alertas y preparar reversión. Integrar pagos de suscripción con confirmaciones verificadas del proveedor y conciliación. | Validar altas, renovaciones, cancelaciones, contracargos y eventos repetidos o fuera de orden. Desactivar activaciones simuladas. Exigir conciliación completa con el proveedor en pruebas y aprobación explícita de producción. |
| Primeros 90 días comerciales | Medir por cohorte retención a 30 días, proporción de pago, costo de soporte, descuentos y bytes por ticket. | Objetivos iniciales de 60 % de retención y 8 % de pago entre activos. Si la proporción cae por debajo del equilibrio recalculado, revisar adopción, costo de soporte y mezcla de planes antes de ampliar la captación. |

Pausar la expansión ante ventas perdidas, accesos entre negocios, cobros duplicados o una restauración fallida. Conservar pendientes locales y volver a una versión compatible con el esquema vigente. Consultar la [guía de staging](deploy/staging/README.md) y los [requisitos de producción](PRODUCCION.md).
