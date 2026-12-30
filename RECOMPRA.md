# Recompras y compras autorizadas en Cobrario Wallet

La tienda recibe pedidos para recoger. Un carrito compartido permite que otra persona revise los productos y confirme su propio pedido. Una autorización, en cambio, permite que alguien compre en mostrador y entregue el ticket al titular de otra Wallet. En ambos casos quien recoge o compra debe pagar en caja.

## Volver a pedir la despensa

1. Abre **Mis pedidos y recompras** en Wallet. Elige una compra o abre su ticket y pulsa **Repetir compra**. También puedes repetir un pedido entregado. La tienda debe tener su catálogo publicado y aceptar pedidos.
2. Revisa el precio anterior, el de hoy y las unidades disponibles. Si falta leche entera, por ejemplo, puedes elegir deslactosada, bajar la cantidad o quitar el producto. Cada cambio exige tu aprobación. Si vuelves a modificarlo, tendrás que aceptarlo de nuevo.
3. Para encargar la compra a otra persona, pulsa **Compartir carrito** y **Crear enlace de un uso**. Desde el catálogo público el camino es **Ver pedido → Compartir carrito → Crear enlace de Wallet**. La persona que reciba el enlace necesita iniciar sesión en Wallet para revisarlo y enviarlo. Comparte el enlace solo con quien deba ver los productos.
4. Para hacer el pedido, revisa dónde recogerlo, elige un horario y confirma el total actualizado. La tienda recibe la solicitud una sola vez. Si cambia el precio, se agota una pieza o cambia el lugar de entrega antes de confirmar, actualiza el carrito y vuelve a revisarlo.
5. Espera el estado **Listo** antes de ir. Paga en efectivo al recoger. El ticket y los puntos del programa de la tienda corresponden a la Wallet que envió el pedido.

**Si se corta internet**, abre el mismo enlace o consulta **Mis pedidos y recompras**. Al recuperar una operación con respuesta incierta, Wallet comprueba el folio antes de mostrar la opción de enviar. Si ya lo confirmó otra cuenta, el enlace deja de dar acceso al pedido.

### Qué ve la tienda

En **Pedidos**, Caja de escritorio y móvil muestran la ventana solicitada, el distintivo **Recompra** y el número de recompras de la lista filtrada. Se cuentan pedidos originados en una compra anterior o en un pedido entregado. Se excluyen los cancelados. Un pedido pendiente suma al contador de pedidos, pero solo al cobrar se registra una venta.

- Abrir, editar o compartir el carrito deja las existencias libres. Al enviar se aplica la reserva ordinaria de 15 minutos. Al pasar a **En preparación** se valida y confirma la disponibilidad. **Listo** permite escanear y cobrar. Cancelar libera la reserva.
- Para entregar, comprueba el folio y los artículos según el flujo habitual. La cuenta que envió el pedido ya está vinculada. Caja rechaza un segundo vínculo. Si los precios dejan de coincidir, revisa el pedido con el cliente antes de cancelarlo y solicitar una nueva confirmación. No cambies los productos por tu cuenta.
- Las ventanas son solicitudes de media hora que se muestran en la hora del dispositivo. Se sugieren cuatro horarios próximos mientras la tienda acepta pedidos. No hay calendario de aforo, promesa de entrega a domicilio ni calendario de festivos.
- El catálogo ofrece artículos por pieza. Revisa y sustituye o quita las partidas a granel del ticket original. Cada carrito vence a las 24 horas de su creación si nadie lo envió. La lista de Wallet muestra los últimos 100 pedidos y borradores disponibles.

## Dar permiso para comprar o canjear puntos

**Antes de empezar**, cada persona necesita su propia sesión real de Wallet. La persona titular debe tener al menos una compra vinculada a esa sucursal. La demostración y el modo sin conexión quedan fuera de estos flujos.

1. Quien va a comprar abre **Compras autorizadas → Mi código para recibir una invitación**. Copia su código personal y lo comparte únicamente con la persona que le dará permiso. Nunca envíes el PIN ni una captura del QR temporal.
2. El titular pulsa **Autorizar a alguien**, elige la tienda, pega el código y escribe un nombre privado. Fija el cupo de compras en pesos, el máximo de puntos canjeables y el plazo de 1 a 90 días. Con 0 puntos solo permite compras. Confirma tras revisar los datos.
3. La otra persona actualiza **Compras autorizadas**, revisa los límites y acepta o rechaza la invitación. Al aceptar permite que el titular reciba los tickets completos de las compras que haga con ese permiso.
4. En mostrador usa **QR para comprar** antes de pagar en efectivo o **QR para canjear puntos** en Recompensas. Cada código vence como máximo en dos minutos y sirve para una operación en la sucursal elegida. Crear otro invalida el anterior, incluso si ya se escaneó.
5. El titular puede **Revocar autorización** en cualquier momento. La persona invitada puede dejar de usarla. Ambas partes pueden consultar los últimos 100 movimientos de ese permiso. La persona invitada no recibe el historial, los datos personales, el nombre privado ni los tickets del titular.

### Límites y devoluciones

- El cupo limita el importe acumulado de compras vinculadas al titular. No da acceso a dinero, fiado, crédito ni fondos bancarios. Cada comprador paga sus productos. Caja exige conexión y venta directa en efectivo, sin apartados, ventas pausadas, paquetes ni envases.
- Por ejemplo, si el cupo es de $300 y la primera compra suma $90, quedan $210. Una devolución corrige el ticket y los puntos del titular, pero el cupo sigue en $210. Los canjes tienen un límite independiente y solo consumen puntos disponibles.
- Se admite una autorización activa por titular, persona y sucursal. El titular puede mantener hasta 30 vigentes, incluidas las pendientes de aceptación. Para cambiar límites, revoca y vuelve a invitar.
- Si aparece un rechazo antes de cobrar, conserva los productos en el ticket, comprueba cupo, sucursal y turno y solicita otro QR. Si quedó un intento sin confirmar, consulta su resultado antes de cobrar de nuevo. Los QR de compra y canje no son intercambiables.
- Los puntos se calculan con la configuración de la sucursal al liquidar. Ni el enlace, ni el pedido, ni el mero escaneo generan puntos.

## Integración y comprobaciones

La migración 11 incluye `wallet_baskets`, `wallet_authorizations` y `wallet_passes`. El servidor valida sesión y sucursal, vuelve a verificar la autorización al liquidar y aplica venta, inventario, cupo y ticket en la misma transacción. El POS conserva el identificador técnico para recuperar una respuesta perdida, sin guardar el QR temporal en la cola de venta.

| Ruta | Uso |
| --- | --- |
| `POST /v1/share-cart` | El catálogo público crea un borrador a partir de productos publicados o de un pedido entregado. Devuelve una clave aleatoria. |
| `POST /v1/loyalty` | En sesión privada, `orders`, `repeat`, `review`, `share` y `checkout` gestionan recompras. Un mismo carrito y contenido devuelven el mismo folio. Cambiar una operación ya confirmada da conflicto. |
| `POST /v1/loyalty` | `list`, `grant`, `accept`, `revoke`, `history` y `pass` gestionan autorizaciones. El QR se vincula una sola vez a la sucursal y distingue `purchase` de `gift`. |
| `POST /v1/pos/resolve`, `sales`, `balance` y `gifts` | Caja utiliza los flujos existentes. En canjes solo se muestra el menor entre puntos disponibles y cupo restante. |

Los importes de la API se expresan en centavos y las fechas en milisegundos Unix. Los respaldos revocan permisos, descartan carritos sin confirmar y eliminan pases temporales sin vínculo. Se conservan los vínculos de pases para identificar compras y devoluciones.

### Pruebas locales

Desde la raíz, con dependencias instaladas, Chrome y Flutter disponibles, ejecuta las pruebas con datos ficticios y SQLite temporal.

```sh
cargo test --manifest-path backend/Cargo.toml --locked loyalty_tests
cargo build --manifest-path backend/Cargo.toml --locked
bun run build:wallet:rust
bun --no-env-file tests/loyalty-wallet-e2e.ts --browser
(cd mobile && flutter test --no-pub test/delegated_test.dart)
```

El navegador simula una respuesta perdida una vez registrado el pedido. También prueba la revocación y el acceso desde el catálogo a 320 píxeles. Para guardar capturas locales define `POINT_SAMPLES_DIR` antes de ejecutar el E2E. Las pruebas de Rust cubren carreras de confirmación, sustituciones sin consentimiento, sucursal equivocada, caducidad, revocación después del escaneo, doble uso, devoluciones y asignación de puntos.
