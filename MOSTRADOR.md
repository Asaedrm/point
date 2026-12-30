# Mostrador y cierre de caja

Guía de la [fase 2](PLAN-POS.md) para Caja conectada en escritorio y la app móvil. Prueba primero con una sucursal de ensayo. La apertura, las ventas y el inventario conservan sus controles de turno. Para enviar solicitudes, importar, mover efectivo, confirmar identidades y hacer el corte por denominación, trabaja con conexión al servidor.

## Empezar a vender

1. **Selecciona la sucursal y abre tu caja.** Registra el dinero que dejas para dar cambio. Si otro operador ya abrió la misma caja, elige esa apertura. Evita volver a registrar el fondo como entrada.
2. **Elige Vista rápida.** En escritorio está en el menú lateral y en móvil, en **Más**. Los cajeros con permisos básicos de sucursales con equipo compartido empiezan en esta vista. Los accesos a Vender, Fiado y Caja dependen de los permisos. Usa Más para el resto. Marca con la estrella los productos de mayor rotación y entra a **Favoritos**.
3. **Escanea o toca el producto.** En escritorio el buscador vuelve a aceptar lecturas. Si aparece un código desconocido, escribe nombre y precio. La unidad inicial es pieza. Indica la existencia completa, incluida la unidad que estás vendiendo. Para granel usa kg o L. Guarda y agrega al ticket. Si tienes 12 cafés y vendes uno, al cobrar deben quedar 11.
4. **Si falta permiso**, solicita el alta del código al encargado. El resto del ticket se conserva. El encargado revisa las solicitudes en **Inventario** o en **Importar CSV y solicitudes**. Tras el alta vuelve a buscar el código. Evita cobrar un artículo distinto para completar el ticket.
5. **Cobra y revisa el cambio.** En escritorio puedes volver a Vender con F2 y abrir el cobro con F4. Para vender a cuenta, usa [Fiado](FIADO.md) con el alias o folio del comprador. El celular sigue siendo opcional.

[Vista rápida de escritorio](outputs/mostrador-fase-2/rapida-caja.png) · [Venta en móvil](outputs/mostrador-fase-2/venta-movil.png) · [Alta en móvil](outputs/mostrador-fase-2/alta-movil.png) · [Alta en navegador](outputs/mostrador-fase-2/alta-caja.png)

## Cargar el catálogo una sola vez

En escritorio abre **Inventario → Importar catálogo**. En móvil entra a **Importar CSV y solicitudes**. Descarga o copia la plantilla, o usa este [CSV de ejemplo con tres productos](outputs/mostrador-fase-2/catalogo-ejemplo.csv). Sustituye los ejemplos antes de importar.

- Guarda el archivo como CSV UTF-8. Si usas Excel, configura la columna de códigos como texto desde el inicio para conservar los ceros. Usa importes en pesos sin símbolo. En kg y L se admiten hasta tres decimales en la existencia.
- Incluye código, nombre, precio y stock. Categoría, costo, mínimo y unidad son opcionales. Deja costo vacío si careces de permiso de Finanzas. Puedes dar de alta **hasta 500 productos nuevos por lote**.
- Revisa la [vista previa](outputs/mostrador-fase-2/importar-caja.png), corrige las filas marcadas y vuelve a cargar el archivo. El servidor comprueba otra vez los códigos antes de guardar el lote completo. Respeta los productos existentes.
- Si te equivocaste, deshaz el lote desde el historial de importaciones antes de usarlo. Los productos se archivan, las existencias iniciales se revierten y los códigos se liberan. Las solicitudes que el lote había resuelto vuelven a estar disponibles. Una venta, una edición, una cotización vigente u otra referencia activa puede impedir la reversión de todo el lote. En ese caso revisa los artículos afectados y corrígelos en Inventario.

## Efectivo durante el turno

En escritorio entra a **Cajas → Mover efectivo**. En móvil ve a **Más → Caja y cortes** y elige la operación. Revisa el nombre de la caja. Captura importe y concepto, y conserva el comprobante.

| Si ocurre esto | Registra | Efecto |
|---|---|---|
| Entran $100 para cambio | Entrada | Sube el efectivo $100. Las ventas siguen iguales. |
| El dueño se lleva $50 | Retiro | Baja el efectivo $50. Los gastos siguen iguales. |
| Se pagan $80 de insumos con el dinero del cajón | Gasto de caja y categoría Insumos | Baja el efectivo $80 y se registra un único gasto en Finanzas. |
| Se paga un servicio desde otra cuenta | Gastos en Finanzas | Registra el gasto y conserva el efectivo del cajón. |

Ejemplo con fondo de $200, cobros en efectivo por $300 y los tres primeros movimientos de la tabla. Al cerrar se esperan $470. Si pagaste desde caja, evita volver a capturar el mismo gasto en Finanzas.

## Cerrar y revisar diferencias

1. Termina los cobros y comprueba los pendientes de sincronización. Toca **Cerrar caja** en escritorio o **Contar y cerrar turno** en móvil. Cuenta todo el efectivo, incluido el fondo. Escribe cuántos billetes y monedas tienes de cada valor. Para una caja vacía confirma expresamente el cero.
2. Si hay diferencia, cuenta otra vez sin conocer la cantidad esperada. Puede terminar quien inició el conteo o el propietario. Si cambia el efectivo entre ambos conteos, hay que volver a empezar.
3. El cierre muestra el efectivo esperado, el contado y la diferencia. Una diferencia de –$9 significa que faltan $9. El dueño puede consultar ambos conteos, responsable y turno. La diferencia se conserva en la auditoría. Los avisos de corte dependen de la configuración de [notificaciones](NOTIFICACIONES.md).
4. Como dueño, abre **Cierre y cartera** en escritorio o **Historial de caja** en móvil. Elige sucursal, caja, fechas y operador. Los empleados con permiso de caja solo consultan sus propios movimientos y cortes. Si aparece un aviso de registros antiguos sin operador, quita ese filtro para ver el total completo. Si hay muchos movimientos, acorta el periodo para revisar el detalle.

[Conteo en móvil](outputs/mostrador-fase-2/corte-movil.png) · [Historial móvil](outputs/mostrador-fase-2/caja-movil.png) · [Conteo en navegador](outputs/mostrador-fase-2/corte-caja.png) · [Filtros](outputs/mostrador-fase-2/cierre-caja.png)

**Cómo leer el cierre.** Si Lucía vende $300 fiando $250, ese día vendió $300 y cobró $50. Si mañana Raúl recibe $80, su turno registra $80 cobrados y $80 de abonos. El saldo del cliente baja a $170. El abono ya está incluido en lo cobrado. La cartera se calcula al final del día seleccionado y se asigna a quien originó la deuda. La antigüedad filtra el saldo y los vencidos en cuatro grupos, al corriente, 1 a 7 días, 8 a 30 y más de 30. El efectivo excluye cobros con tarjeta o transferencia.

## Compartir el equipo

El dueño activa **Equipo compartido** por sucursal en **Configuración** de escritorio o en **Caja y cortes** de móvil. Usa una cuenta por persona. Concede solo los permisos que necesita para vender, fiar, administrar cajas o modificar precios y existencias. El gasto de caja requiere también Finanzas.

- Bloquea el equipo al alejarte. El bloqueo automático se activa tras cinco minutos sin actividad. Para volver a entrar necesitas conexión y tu contraseña.
- Cambia de operador al entregar el equipo. Sincroniza primero los pendientes. Cada persona entra con sus permisos y sus propios datos de trabajo.
- Las ventas con descuento manual o fiado, los retiros, los gastos de caja, los ajustes o reversos de fiado y la desactivación del equipo compartido piden confirmación adicional. Desbloquear la pantalla por sí solo no autoriza estas acciones.

## Ticket térmico y cajón

Desde Cajas o Caja y cortes abre **Impresora térmica**. Elige el ancho de papel de 58 u 80 mm. En la aplicación de escritorio y en móvil puedes indicar la IPv4 privada de una impresora ESC/POS. Usa una red local de confianza. El envío directo usa TCP 9100 sin cifrado. La impresión del sistema permite aprovechar una impresora instalada. En el navegador usa la impresión del sistema.

1. Revisa la vista previa e imprime una prueba. Verifica papel, acentos, totales y folio. La prueba no acciona el cajón.
2. Si el cajón está conectado a la impresora y es compatible con cajón 1, pin 2, activa la apertura al imprimir en efectivo. Revisa el ajuste en cada dispositivo y sucursal.
3. Solo la primera impresión directa de una venta de efectivo elegible puede solicitar apertura, con el mismo operador y turno, durante cinco minutos. Las copias, las pruebas y la impresión del sistema mantienen el cajón cerrado. Si se interrumpe el envío después de autorizar la apertura, comprueba el cajón físicamente y reimprime como copia. Evita repetir la venta.

## Si se pierde la conexión

Vuelve a la misma sucursal con la misma cuenta y recupera el resultado pendiente antes de volver a capturar. Conserva los datos de la app hasta ver el comprobante. Si el turno cambió, revisa los folios y el historial con el dueño. No reasignes un movimiento del turno anterior a la nueva apertura.

## Antes de usarlo con clientes

Las pruebas de software usan datos temporales. Completa esta validación en la tienda con datos de ensayo y sin desconectar un equipo de producción.

- En cada dispositivo mide diez ventas de tres artículos desde el primer escaneo hasta ver el cambio. Ordena los tiempos y promedia los dos centrales. La meta es una mediana de 20 segundos o menos. Repite el ejercicio con un producto desconocido y busca una mediana menor a 30 segundos sin perder el carrito.
- En dos cajas y dos sucursales, vende fiado, cobra en otro turno y devuelve una parte. Comprueba que los saldos, el gasto, los retiros y los dos cortes correspondan a su sucursal. Verifica el aviso del propietario con una diferencia intencional.
- Prueba ambos anchos de papel, un lector real, efectivo, tarjeta, doble toque, copia y recuperación tras un fallo de red. Cuenta las aperturas del cajón. Solo debe haber una en la primera impresión elegible.
- En un equipo de ensayo con respaldo, simula pérdida de red y apagado antes y después de la confirmación de una venta, un movimiento y un corte. Tras volver a abrir, recupera el intento y contrasta folios, existencias, cartera y efectivo. Detén el piloto si falta un movimiento, se duplica, se cruza de sucursal o se heredan permisos.

Para repetir las pruebas locales de integración ejecuta `bun run test:counter` y `bun run test:counter:mobile`. Consulta la [migración a SQLite v11](deploy/ci/README.md#actualizar-a-sqlite-v11) antes de actualizar una instalación con datos.
