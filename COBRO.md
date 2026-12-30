# Cobro y continuidad

Guía de la [fase 3](PLAN-POS.md) para escritorio, móvil y Cobrario Wallet. Practica con una sucursal de prueba. Ten una caja abierta y sincronizada. Los importes en las pantallas y en el CSV son pesos mexicanos.

| Tarea | Pantalla de ejemplo |
| --- | --- |
| Registrar un pago externo | [Escritorio](outputs/cobro-fase-3/transferencia-escritorio.png) · [App móvil](outputs/cobro-fase-3/pago-externo.png) |
| Cotejar un extracto | [Escritorio](outputs/cobro-fase-3/extracto-escritorio.png) · [App móvil](outputs/cobro-fase-3/conciliar-extracto.png) · [Archivo de práctica](outputs/cobro-fase-3/extracto-ejemplo.csv) |
| Usar el cupo sin internet | [Escritorio](outputs/cobro-fase-3/cupo-escritorio.png) · [Web en celular](outputs/cobro-fase-3/cupo.png) · [App móvil](outputs/cobro-fase-3/cupo-offline.png) |
| Consultar una aclaración | [Wallet del cliente](outputs/cobro-fase-3/wallet-aclaracion.png) |

## Me pagaron por transferencia o con otra terminal

1. En **Vender** agrega los productos y pulsa **Cobrar → Transferencia o terminal externa**. Elige el medio. Usa una sola forma de pago para el importe completo.
2. **Verifica el pago en tu banco o en tu propia terminal.** Revisa que el importe y la operación correspondan a este cobro. Una imagen enviada por el comprador no acredita el depósito. Si la operación sigue pendiente, conserva el ticket y espera el resultado antes de entregar o volver a cobrar.
3. Captura la referencia completa, marca la confirmación y registra el pago. Usa entre 3 y 80 caracteres, letras sin acento, números, punto, barra, guion o guion bajo. Conserva los ceros iniciales. Cobrario rechaza una referencia ya usada en el negocio, incluso con mayúsculas distintas o en otra sucursal.
4. El comprobante indica verificación manual. La venta reduce inventario y suma a lo vendido y cobrado. El efectivo del cajón queda igual. Si se pierde la respuesta, revisa el intento y el folio antes de repetir.

El registro requiere internet. Cobrario no mueve fondos al anotar el cobro. Para una devolución, registra los artículos devueltos y comprueba el reintegro con el medio externo correspondiente. La devolución queda separada del importe original. El cambio de productos en el mismo ticket externo está deshabilitado.

## Cotejar el extracto

Hace falta permiso de Finanzas. En escritorio entra a **Finanzas → Conciliar extracto**. En móvil abre **Pagos externos** en la sección de Finanzas.

1. Descarga el extracto de tu banco o terminal. Prepara un CSV en UTF-8 con solo las columnas del [ejemplo](outputs/cobro-fase-3/extracto-ejemplo.csv). Admite hasta 500 cobros de una sucursal por lote. Quita nombres, números de cuenta, comisiones, retiros y movimientos ajenos a este lote.
2. Usa `Transferencia` o `Tarjeta`, la referencia de la operación y el importe original en pesos, sin símbolo ni separador de miles. Si usas una hoja de cálculo configura la referencia como texto. Se necesita el detalle por operación cuando el proveedor agrupa un depósito por día.
3. Revisa los tickets y el total de la vista previa. Si hay una diferencia de importe o medio, una referencia inexistente, repetida o ya conciliada, revisa el archivo y vuelve a cargarlo. Al confirmar se vuelve a validar todo en una sola operación.
4. Comprueba el resultado por referencia. Conciliar un cobro no crea una segunda venta. Si el registro indica una devolución, coteja también su reintegro en el proveedor.

## Recordar un pago sin molestar al cliente

**El cliente decide.** En **Fiado**, el propietario abre la cuenta y entra a **Recordar pago** o **Recordatorios**. Si el cliente dio permiso, registra el horario acordado. En una cuenta vinculada el cliente también puede autorizar o retirar los avisos desde **Mis fiados** en Wallet. Los avisos empiezan desactivados. La franja inicial va de 9 a 19 horas según la zona horaria del servidor, configurada para Ciudad de México en los contenedores del proyecto.

1. Revisa el texto y el saldo. Adapta el mensaje al cliente.
2. Pulsa **Preparar para compartir** o **Preparar y compartir**. Comprueba el destinatario y envía tú el texto por el medio acordado. Puedes usar la copia manual cuando el equipo no ofrece un selector de aplicaciones.

Se registra cuándo se preparó el aviso, sin guardar el número del destinatario. La preparación cuenta como el aviso de ese día incluso si se cancela el envío. Ese registro no confirma la entrega. Antes de confirmar, el servidor revisa de nuevo autorización, versión de cuenta, horario, saldo y aclaraciones abiertas. Si la cuenta está liquidada, existe una disputa o ya hubo un aviso ese día, se bloquea otro. Un mensaje copiado o entregado a otra aplicación queda bajo el control de quien lo comparte.

En cuentas vinculadas se incluye el acceso privado a **Mis fiados**. El enlace abre Wallet y exige la cuenta vinculada para consultar el saldo de esa tienda. El enlace no contiene teléfonos, importes, códigos de invitación ni credenciales.

## El cliente tiene una duda sobre un ticket

- En Wallet, entra en **Mis fiados**, elige la tienda y abre la compra o el saldo inicial. Toca **Pedir aclaración**, escribe la duda y envíala. Aparecerá un folio. [Ver una aclaración de ejemplo](outputs/cobro-fase-3/wallet-aclaracion.png).
- Sin celular, el dueño puede abrir el folio desde **Fiado → cuenta → Aclaraciones** e indicar el ticket o saldo inicial que se revisa. Conserva el folio para consultarlo en tienda.
- El dueño revisa el historial, escribe la respuesta y cierra la aclaración. Revisa el canal en el folio. Si aparece **Visible en la Wallet del cliente**, el cliente podrá leerla en su cuenta privada. Si aparece **sin acceso desde Wallet**, indícale la respuesta en el mostrador. Si hace falta corregir el saldo, registra por separado el abono, devolución o ajuste con su comprobante. Responder por sí solo conserva el saldo.
- Una solicitud abierta pausa los recordatorios de la cuenta entera. Si se desvincula la Wallet, se revocan los avisos y una Wallet distinta no recibe las conversaciones de la anterior.

## Fiar cuando falla internet

Este modo es opcional y se prepara **antes de perder conexión**. Se usa desde la cuenta del dueño con una apertura de caja vigente. En una misma sucursal se puede reservar para varios clientes en un único equipo, operador y turno. Está separado del turno compartido por LAN. La clave de la reserva se conserva en el almacenamiento local del dispositivo. La aplicación necesita volver a iniciar sesión con internet si se cierra o se vence la sesión.

1. **Con internet**, entra en Fiado, elige una cuenta al corriente y reserva el cupo en este dispositivo. Indica cuánto separar y la fecha de pago. En equipo compartido confirma tu contraseña. La reserva permite emitir folios durante cuatro horas. La fecha de pago de la compra se fija por separado.
2. **Si se interrumpe la red**, agrega los artículos y elige **Fiado sin conexión** o **Usar cupo sin conexión** al cobrar. Confirma el número de cuenta, total, fecha de pago y saldo disponible. Se fía el ticket completo, sin anticipo, descuentos manuales ni QR de fidelización. Conserva el folio provisional, por ejemplo `R42-1`.
3. **Al volver la conexión**, entra con la misma cuenta, sucursal y equipo. Sincroniza en orden y comprueba que cada folio tenga su ticket definitivo. Verifica los saldos antes de entregar el equipo a otra persona. El cliente verá el cargo en Wallet cuando llegue al servidor. La caja estima la hora de emisión con el reloj del equipo y la última hora recibida del servidor. Evita cambiar la hora durante la desconexión.
4. **Antes del corte**, revisa los folios y libera cada reserva desde Fiado. El vencimiento detiene la emisión de folios nuevos. La parte sin usar sigue apartada hasta conciliar, aunque se agotaran las cuatro horas o se haya consumido el importe completo.

**Ejemplo.** Ana tiene un límite de $500 y debe $100. Al separar $150, las demás cajas solo pueden fiarle $250. Si compra $80 sin red, al sincronizar debe $180 y quedan $70 apartados. Al liberar esos $70, el disponible vuelve a $320, suponiendo que no hubo otros movimientos.

**Si falla la sincronización**, conserva el dispositivo, la sesión, el almacenamiento y los comprobantes. El cupo protege el límite de crédito. Apagar el fiado o bloquear al cliente no revoca un cupo ya reservado en el equipo sin red. Para detener su uso, sincronízalo y libera el cupo en ese equipo. Los precios y existencias se revisan al sincronizar y pueden haber cambiado. Revisa el primer folio en conflicto y corrige la causa antes de seguir. No captures otra venta por la misma mercancía. Si se pierde el dispositivo original, conserva el respaldo y los folios y escala el caso a soporte. Los datos que nunca salieron de un dispositivo perdido no se pueden reconstruir desde el servidor.

## Plan del negocio

Los importes actuales se mantienen. La tarifa se identifica por versión y fecha. Un pago conciliado conserva su vigencia aunque después cambie el precio. Una renovación respeta el tiempo ya pagado. Cancelar conserva el acceso hasta terminar las vigencias cubiertas. Al vencer, el negocio mantiene el acceso a la libreta y a los abonos según los permisos de cada usuario. Un reembolso de membresía se registra en la conciliación del plan, aparte del efectivo y los tickets de clientes.

Consulta el [procedimiento de membresías](backend/MEMBERSHIPS.md) y la [actualización a SQLite v11](deploy/ci/README.md#actualizar-a-sqlite-v11) antes de actualizar instalaciones con datos. La prueba local usa comercios y comprobantes ficticios. No se activan débitos automáticos ni se cambia el plan comercial al instalar el código.

## Prueba de aceptación en tienda

- Con una cuenta de prueba y dos equipos, intenta reservar desde ambos. Solo el primero puede usar el cupo. Interrumpe internet, emite dos folios, vuelve a abrir la app, sincroniza y repite la consulta. Contrasta inventario, saldo y cierre. Comprueba también el vencimiento antes de sincronizar.
- Para practicar registra una transferencia de $120.50 con referencia `TR-000123` y un pago por terminal externa de $48.00 con referencia `T-123456`. Comprueba que suman $168.50 en el [CSV de ejemplo](outputs/cobro-fase-3/extracto-ejemplo.csv). Repite una referencia y modifica un importe para comprobar que ningún error aplica una parte del lote. Después coteja con un extracto del comercio obtenido en el entorno autorizado.
- Verifica con el cliente el horario antes de preparar cualquier aviso. Abre un folio, intenta preparar un recordatorio, responde, liquida el saldo y revisa que los avisos permanezcan bloqueados. Comprueba el selector de aplicaciones del equipo sin enviar mensajes a terceros.
- Para repetir las integraciones locales usa `bun run test:continuity` y `bun run test:continuity:mobile` desde la raíz con las herramientas del proyecto instaladas.
