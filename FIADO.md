# Fiado en Cobrario

Guía de la primera fase del [plan de punto de venta](PLAN-POS.md). Disponible en el código de Caja conectada, escritorio, app móvil y Cobrario Wallet. Usa primero un negocio de prueba. Para actualizar una instalación con datos consulta la [migración a SQLite v11](deploy/ci/README.md#actualizar-a-sqlite-v11).

Capturas con datos de prueba de [la cuenta en escritorio](outputs/fiado-fase-1/cuenta-escritorio.png), [la cartera en la web móvil](outputs/fiado-fase-1/cartera-web-movil.png) y [la vista del comprador en Wallet](outputs/fiado-fase-1/wallet.png).

## Cómo usarlo en una tiendita

1. **Elige la sucursal.** Entra como propietario, abre **Fiado** y activa las ventas fiadas en esa sucursal. Comprueba el nombre del local y la caja antes de cobrar. Esta configuración se guarda por separado para cada sucursal.
2. **Abre una cuenta.** Usa un nombre o apodo y un límite. Apunta el número de cuenta en la libreta o dáselo al cliente para distinguir homónimos. El alta, la compra y el abono funcionan sin teléfono, correo ni cuenta de Wallet del comprador.
3. **Si ya te debían**, al crear la cuenta usa **Traer saldo anterior**. Verifica el importe con el cliente, indica la fecha de pago y una referencia interna, por ejemplo «Libreta azul, hoja 44». Confirma una sola vez. Este saldo usa parte del límite. Aparece en el historial como **Saldo inicial** y queda fuera de las ventas, la caja y el inventario.
4. **Entrega la mercancía.** En una caja abierta agrega productos y elige **Vender fiado** desde el cobro. Busca por nombre o número, revisa el disponible y elige el vencimiento. Registra únicamente el efectivo que recibes hoy, incluso $0. Confirma y entrega el comprobante. El ticket registra la venta completa y descuenta las existencias una vez.
5. **Recibe el abono** en cualquier caja abierta de esa sucursal. Desde **Fiado**, busca la cuenta, verifica su número y registra el efectivo. Puedes elegir una deuda concreta o cubrir primero las que vencen antes. A igual fecha se aplica primero el saldo inicial y luego el ticket más antiguo. Revisa el comprobante y el saldo resultante con el cliente.
6. **Para consultar en Wallet**, el dueño confirma la identidad de la persona y genera un código en la cuenta, bajo **Cobrario Wallet**. En **Mis fiados**, el cliente introduce el código, revisa la sucursal y confirma. Puede consultar saldo, vencimientos, movimientos y compras anteriores de esa cuenta. Puede desvincularla en cualquier momento. La libreta del negocio conserva los importes y el historial.

El cliente puede seguir usando el número de cuenta aunque pierda su celular. La caja requiere conexión al servidor para modificar la libreta. Si se pierde la respuesta, recupera el intento pendiente en el mismo equipo antes de volver a cobrar, devolver efectivo o entregar productos. Revisa el folio y el historial ante una discrepancia.

## Qué entra a caja

Ejemplo sin fondo de apertura, por sucursal. Los importes están en pesos.

| Operación | Venta neta acumulada | Efectivo del movimiento | Efectivo acumulado | Saldo pendiente |
|---|---:|---:|---:|---:|
| Entrega de $120 con $20 iniciales | $120 | +$20 | $20 | $100 |
| Abono de $40 | $120 | +$40 | $60 | $60 |
| Devolución de mercancía por $25 | $95 | $0 | $60 | $35 |
| Liquidación por $35 | $95 | +$35 | $95 | $0 |
| Otra devolución por $10 | $85 | −$10 | $85 | $0 |

Cada abono se contabiliza en el turno que recibe el dinero, aunque la venta sea de otro día. La devolución reduce primero la deuda **de ese ticket**, después cualquier importe previamente condonado en él y devuelve solo la diferencia efectivamente pagada. Los artículos devueltos regresan al inventario. Para hacer un cambio se tramitan la devolución y la nueva venta por separado.

**Ventas y conciliación miden cosas distintas.** El informe de ventas muestra el valor neto de la mercancía entregada. En su desglose, Fiado agrupa la parte pendiente y la condonada. La cartera muestra solo el saldo exigible. La conciliación cuenta únicamente el dinero recibido y devuelto. Los abonos y las condonaciones no vuelven a contar como ventas.

Para revisar periodos anteriores y separar a quien vendió de quien recibió el abono, consulta [Cierre y cartera](MOSTRADOR.md#cerrar-y-revisar-diferencias).

## Controles del propietario

| Decisión | Resultado |
|---|---|
| Pausar la sucursal o bloquear una cuenta | Impide nuevos cargos. Permite abonos y devoluciones. Un vencido también detiene nuevos cargos. |
| Cambiar el límite | Se rechaza un límite inferior al saldo. El servidor comprueba el disponible al confirmar cada venta. |
| Cambiar la fecha de un adeudo | Guarda el plazo anterior, el nuevo y el motivo. Una deuda vencida puede reprogramarse por acuerdo con la tienda. |
| Condonar un importe | Reduce la deuda del folio con un motivo obligatorio. Conserva la venta y el efectivo. |
| Corregir un abono | Revierte la última aplicación vigente desde una caja abierta. Confirma el importe y el motivo antes de entregar el efectivo. Para un pago repartido, revierte cada parte en orden inverso. Se detiene ante otro cargo, ajuste, devolución o cambio de plazo posterior. |
| Revisar el día | Consulta lo pendiente, lo vencido, los cargos y los abonos netos por operador. Los atrasos se calculan por deuda, en grupos de 1 a 7, 8 a 30 y más de 30 días. La vista de escritorio permite exportar la cartera en CSV. |
| Administrar Wallet | El código dura diez minutos y sirve una vez. El propietario puede anularlo, emitir otro o desvincular la cuenta. Un nuevo código invalida el anterior. El QR normal de tickets carece de acceso a la libreta. |

El permiso **Fiado** se concede expresamente al personal de la sucursal. Permite leer sus cuentas y movimientos. Junto con **Vender** permite fiar y recibir abonos. Para devolver siguen vigentes la visibilidad del ticket y la autorización o permiso de devolución. El propietario conserva las altas, saldos anteriores, límites, bloqueos, cambios de plazo, condonaciones, reversos, control de Wallet y desglose por empleado. Los motivos internos son privados.

## Alcance de esta fase

- Crédito comercial decidido por la tienda, sin intereses, pagos automáticos ni financiamiento de Cobrario. Anticipos y abonos en efectivo. El saldo no se comparte entre sucursales.
- La fecha sugerida es editable. El servidor admite desde el día de la operación hasta 365 días después, con el mismo calendario local que usa la caja.
- Una cuenta privada de Wallet admite una libreta por sucursal. La vinculación permite consultar. La tienda conserva la decisión de autorizar cada cargo. Las ventas fiadas permanecen separadas de los puntos y los tickets ordinarios de Wallet.
- El fiado ordinario requiere la API conectada y queda fuera de los turnos LAN. El crédito no se combina con pedidos en línea, una autorización de terminal ni el QR de fidelización en el mismo cobro. Consulta [cómo reservar cupo para fiar sin red, preparar avisos y resolver aclaraciones](COBRO.md).
- Antes de un piloto real faltan pruebas en los equipos físicos del comercio, revisión de los permisos y avisos de privacidad, y una actualización coordinada de API, Caja, Wallet y app móvil. Los cambios no activan el servicio en negocios existentes.

## Contrato de la API

Solicitudes POST bajo `/v1/pos` con la sesión de personal y la sucursal seleccionada. Todos los importes viajan en centavos de MXN, las horas en milisegundos y las fechas en `YYYY-MM-DD`. Cada escritura lleva `requestId` único. Las modificaciones de cuenta llevan `id` y `version`. Las operaciones con efectivo y las ventas fiadas requieren `box` y `shiftId` abiertos.

| Ruta | Datos |
|---|---|
| `/credit-list` | Cuerpo vacío para la cartera. Usa `id` para las deudas y los últimos 100 movimientos. Pasa `before` para continuar. `reversible` señala el folio que puede corregir el propietario. |
| `/credit-list` con `attempt` | Recuperación de una venta, devolución, abono o reverso con el mismo identificador de operación, sucursal y operador. Comprueba los permisos actuales. |
| `/credit` | `action` admite `enable`, `create`, `update`, `invite`, `unlink`, `pay`, `reverse`, `adjust` y `reschedule`. El alta admite `opening` opcional con `amount`, `due` y `note`. |
| `/sales` | Agrega `credit` con `id`, `version` y `due`. El importe `received` coincide con `payments.Efectivo` y debe ser menor que el total. |
| `/refunds` | Envía el folio, las líneas, `expectedCredited` y `expectedOutstanding`. La respuesta separa `creditReduction`, `waivedReduction` y efectivo. |
| `/v1/credit` de Wallet | Sesión privada de comprador. Acciones `preview`, `accept`, `list`, `history`, `consent`, `dispute` y `unlink`. La vista pública y el QR ordinario quedan separados. |
| `/continuity-list`, `/continuity` | Consulta el [contrato de cupos, permisos de contacto y aclaraciones](backend/SALES.md#pagos-externos-y-continuidad). Cada folio indica si se puede ver desde la Wallet vinculada. |

La compra, existencias, saldo, abono, caja, auditoría y respuesta de cada comando se confirman en una sola transacción. Dos cajas con la misma versión no pueden gastar dos veces el cupo. Un conflicto exige volver a consultar la cuenta. Los identificadores negativos se reservan para el saldo inicial de esa cuenta y se presentan como **Saldo inicial**. Los folios positivos corresponden a ventas. Las copias verificadas comprueban saldos contra movimientos y ventas y descartan las invitaciones pendientes.

## Verificación local

Desde la raíz, con las dependencias instaladas, Chrome y el SDK Flutter del proyecto. Las integraciones crean bases temporales.

```sh
cargo test --locked --manifest-path backend/Cargo.toml
bun --no-env-file test tests
bun run test:credit
bun run test:credit:mobile
```

Las [pruebas de servidor](backend/src/credit_tests.rs) cubren migración v6, permisos, aislamiento, homónimos, dos cajas, 100 reintentos, abonos, vencidos, devoluciones, correcciones, restauración y arqueo. También hay recorridos de [Caja en Chrome](tests/credit-web-ui.cjs), [Wallet vía HTTP](tests/credit-wallet-e2e.ts) y [Flutter conectado](mobile/test/credit_live_test.dart).
