# Facturación, recargas y servicios en Caja

Esta integración sirve para probar el flujo de mostrador con datos ficticios. Los XML llevan `valorFiscal="NO"`. Los folios empiezan por `PRUEBA-`. **No hay timbrado, cancelación ante el SAT, recargas reales, pagos externos ni movimientos bancarios.** Confirmar que se recibió efectivo sí genera una entrada en la caja de prueba. Usa una base desechable.

## Activar una tienda de prueba

Sin configuración, las rutas de escritura de proveedores están cerradas. El lanzador solo pasa la configuración en modo demo. Rust rechaza los adaptadores si `POINT_RELEASE=1`. La factura PDF de la antigua demo local es independiente.

```sh
export POINT_API_DB="$(mktemp -d)/prueba.sqlite"
export POINT_PROVIDER_TENANT=fase5
export POINT_PROVIDER_MODE=test
bun --no-env-file run start:rust
```

Crea el negocio ficticio `fase5` en la caja local, abre un turno y registra una venta en efectivo. La cuenta de pruebas está separada por comercio, sucursal y adaptador. El operador necesita permiso para vender, y para ver documentos de ventas fiadas también necesita acceso a Fiado. El propietario puede cancelar documentos y fondear. Los costos y el margen solo aparecen con permiso de finanzas. La visibilidad del historial respeta el permiso para ver ventas de la sucursal.

## Facturar el ticket

1. Abre **Historial de ventas**, elige el ticket y pulsa **Facturar ticket**. También puedes abrir **Facturación** y buscar el número del ticket sincronizado.
2. En caja, usa los datos ficticios precargados. El nombre empieza por PRUEBA. El formulario recoge RFC, nombre, código postal, régimen y uso, que son los campos de referencia descritos en [los requisitos del SAT para solicitar una factura](https://www.sat.gob.mx/minisitio/Factura/solicita_consideraciones.htm).
3. Para el autoservicio genera un enlace privado desde una venta de contado sin devoluciones, cambios ni apartados. Dura 15 minutos, admite un uso y se puede invalidar. Generar otro sustituye al anterior. La página web solo muestra ticket e importe antes de confirmar. Tras la confirmación, descarga el XML. La caja puede volver a abrir su copia. En Flutter se puede consultar, copiar o compartir el contenido XML. Las direcciones de desarrollo en localhost solo funcionan en el equipo que aloja la demo.
4. El XML simula las partidas del ticket, sin sumar depósitos de envases. Para Fiado, genera primero el documento del total. El pago inicial y los abonos registrados en la libreta aparecen por separado bajo **Documentar pago**. Los importes se toman del servidor. Una reversión posterior señala el documento que debe revisarse. Una condonación requiere revisión manual. Para evaluar un proveedor revisa con un asesor el tratamiento de [los pagos diferidos y en parcialidades](https://wwwmat.sat.gob.mx/consultas/92764/comprobante-de-recepcion-de-pagos).
5. Registra una devolución en el ticket, vuelve a abrir sus documentos y genera la nota por el importe devuelto. El sistema conserva el documento original. Si ya se devolvió el ticket completo antes de iniciar la facturación, se bloquea la emisión inicial.
6. Para simular la cancelación, cancela primero las notas y los pagos asociados. Elige un motivo y confirma. Para el motivo 01 ingresa también un folio sustituto de prueba. El simulador registra la relación declarada sin comprobar otro timbre. En producción, la solicitud y la aceptación tienen reglas propias en [el proceso de cancelación del SAT](https://www.sat.gob.mx/minisitio/Factura/cancela_procesocancelacion.htm).

La simulación no genera un CFDI, nota fiscal, complemento de pago o acuse oficial. Antes de ofertar el servicio, confirmar con un asesor los casos de contado, parcialidades, devoluciones, tasas, redondeos, anticipos, sustituciones, condonaciones y cancelaciones. Contratar a un aliado de certificación, acordar el tratamiento de datos y validar sus comprobantes y estados en un entorno autorizado.

## Probar recargas y pago de agua

1. En **Recargas y servicios**, el propietario elige **Fondear saldo de prueba**. Registra un folio único, por ejemplo FONDEO-001, un saldo de $500 y un costo de $1. El fondeo no usa efectivo del cajón.
2. Prueba una recarga de $50 a 5500001234. El simulador admite solo el prefijo 550000, seguido por cuatro dígitos. El costo ficticio del proveedor es el 97 % del nominal. Revisa la referencia y el total antes de confirmar. Usa **Pendiente de consulta** para simular una respuesta perdida.
3. Si la operación está por confirmar, **Consulta el resultado de la misma operación**. El saldo sigue reservado. Si el proveedor la rechaza, se libera la reserva. Si acepta, aparece un folio. Registra el efectivo únicamente después de verificar el folio y recibir el importe. El comprobante muestra la referencia enmascarada. El efectivo aparece como entrada en los movimientos de caja y queda separado de las ventas de inventario.
4. Prueba agua con la referencia PRUEBA-999 por $120. La comisión simulada para el cliente es de $5 y el costo simulado para el negocio suma $2 al nominal. En este ejemplo, tras cobrar ambas operaciones, el saldo disponible es $329.50 y el margen acumulado es $3.50 antes de gastos de atención.
5. Prueba la opción **Rechazada** con otra referencia y revisa que no se cobre, no haya movimiento de caja y no quede saldo retenido por ese intento.

El margen mostrado descuenta los consumos aceptados y el costo de fondeo al efectivo efectivamente registrado. Mientras falten cobros, el margen puede ser negativo. Compara al cierre el efectivo, los folios, las reservas y el saldo contra el estado del proveedor. Si hay algún descuadre, conserva la referencia y escala el caso antes de repetir un servicio o liberar un saldo.

## Contrato técnico

Todas las cantidades monetarias de la API se expresan en centavos MXN. Las fechas de eventos están en milisegundos. Se requiere conexión. El navegador y Flutter evitan enviar estos datos a la cola de ventas o a los respaldos locales del catálogo.

| Ruta POST | Uso |
| --- | --- |
| `/api/pos/providers-list` | Historial por sucursal con paginación `before`. Consulta por `ticket`, obtiene XML con `download` o recupera un resultado con `attempt`. |
| `/api/pos/providers` | Incluye `requestId` y `action`. Documentos con `invoice`, `installment`, `refund`, `cancel`, gestión de enlaces con `link` y `revoke`, servicios con `fund`, `bill`, `topup`, `lookup` y `collect`. |
| `/api/pos/self-invoice` | Acceso temporal a un solo ticket. Solo `preview`, `invoice` y `lookup`, sin cookies, sucursal ni sesión de caja. |

El enlace lleva el secreto en el fragmento. La página lo retira de la barra de direcciones y conserva el contexto de invitado al recargar. El servidor almacena el resumen criptográfico del token y, después de su uso, el del identificador de solicitud del navegador. Una segunda persona con el mismo enlace no puede volver a descargar el XML. No registres estos enlaces ni sus cuerpos HTTP en trazas.

El servidor confirma el registro de la operación y la reserva antes de contactar al adaptador. Una respuesta ambigua mantiene la operación pendiente. El mismo identificador con el mismo contenido recupera el estado actual. Cambiar el contenido con ese identificador produce conflicto. La consulta usa el identificador original del proveedor y nunca vuelve a enviar el cargo. Tras reiniciar el cliente, consulta el historial. Una referencia de agua aceptada o pendiente no admite otro pago en el mismo comercio y modo. Las recargas al mismo número quedan bloqueadas durante 30 minutos y mientras haya un cobro anterior sin resolver. La entrada de efectivo se asocia una única vez al folio, requiere turno abierto y se bloquea durante el conteo ciego. En una caja compartida se exige confirmar la identidad antes de fondear, recargar, pagar el servicio o cancelar un documento.

### Adaptador externo de pruebas en Unix

Selecciona `POINT_PROVIDER_MODE=socket-test` y define `POINT_PROVIDER_SOCKET` con la ruta absoluta de un socket Unix de un proceso local de pruebas. Mantén el socket en un directorio privado del usuario del servicio. Hay una conexión por consulta y un JSON por línea. No envíes credenciales por estas rutas.

```json
{"version":1,"environment":"sandbox","tenant":"fase5","branch":"a","command":"submit","operation":"op-de-ejemplo","action":"topup","scenario":"ok","amount":5000,"debit":4850,"cash":5000,"destination":"5500001234","document":null}
```

El adaptador de prueba debe deduplicar por `operation`. En `lookup` omite el destino y el documento. La respuesta debe replicar exactamente versión, entorno, comercio, sucursal, operación, acción y los tres importes. Para aceptar, devuelve un folio único de prueba. Para rechazar, usa `state: "rejected"`. La ausencia de respuesta, una respuesta incongruente, un folio repetido o un estado desconocido dejan la operación en consulta.

```json
{"version":1,"environment":"sandbox","tenant":"fase5","branch":"a","operation":"op-de-ejemplo","action":"topup","amount":5000,"debit":4850,"cash":5000,"state":"accepted","folio":"PRUEBA-001234"}
```

Si el proceso cae antes del envío o la contraparte desconoce la operación, no se presume rechazo. Verifica el registro en el proveedor. Se necesita una decisión definitiva de esa misma operación para completar la conciliación. No cambies de adaptador para intentar resolverla.

### Pruebas automatizadas

```sh
cargo test --locked --manifest-path backend/Cargo.toml providers::
bun --no-env-file test tests/providers.test.ts
cargo build --locked --manifest-path backend/Cargo.toml
bun run build:point
bun --no-env-file tests/providers-web-e2e.ts
(cd mobile && flutter test --no-pub test/providers_test.dart)
```

La prueba web levanta una base temporal nueva, usa puertos locales aleatorios y verifica el flujo en Chrome. La prueba del adaptador Unix necesita permiso para crear un socket de prueba local. Los widgets móviles usan preferencias y servidor simulados.

## Criterio para pasar a un piloto

Mide por sucursal las solicitudes de factura por cada cien tickets, el porcentaje de autoservicio completado, el tiempo de atención y el costo por documento incluyendo correcciones y soporte. Solicita cotizaciones antes de decidir si incluir el servicio en la mensualidad. Para servicios empieza por una sola referencia verificable y compara margen realizado, costo de fondeo, tiempo de atención, rechazos, pendientes y aclaraciones. No escales con cargos duplicados, saldos sin aclarar o margen negativo. Esta versión no dispone de un modo de producción para el proveedor. Para habilitarlo harán falta contratos, credenciales separadas, cuentas verificadas, conciliación con datos del aliado, pruebas de recuperación, revisión fiscal y aprobación explícita.
