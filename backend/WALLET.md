# Point Wallet en Rust

La API guarda las cuentas, sesiones, vínculos de caja, comprobantes, garantías y canjes en la misma base SQLite que el punto de venta. Una venta autenticada, la actualización de existencias y su entrega a Wallet comparten la misma transacción. En el modo de demostración con la caja local, el cliente conserva la entrega pendiente y la reintenta.

## Aclaraciones y autorización de avisos

En `POST /v1/credit`, `dispute` usa `id`, `version`, `ticket` y `question`. El ticket debe pertenecer a la cuenta vinculada. También se admite la referencia del saldo inicial de papel. Una aclaración abierta pausa los avisos sin alterar el adeudo. La consulta de historial devuelve los folios de esa Wallet y la respuesta del comercio. Al cambiar de Wallet, el nuevo vínculo no hereda las conversaciones del anterior.

Para autorizar o revocar avisos, `consent` usa `id`, `version` y `enabled`. Al quitar el vínculo se revoca el permiso. El aviso se prepara individualmente en la tienda. El acceso a [Mis fiados](../COBRO.md) exige la sesión vinculada.

## Probar

1. Ejecuta `bun run start:rust` desde la raíz. Abre [Wallet](http://localhost:4303/#registro) y regístrate con un teléfono ficticio, un PIN de seis dígitos y un nombre.
2. En [la caja de demostración](http://localhost:4301/?demo=1#vender) agrega un producto, vincula el QR o el teléfono de Wallet y cobra. Comprueba que el ticket llega a la Wallet del comprador. Usa **Reenviar** para probar que el ticket siga apareciendo una sola vez.
3. Devuelve una parte del ticket y revisa el crédito, los puntos y las unidades con garantía. Un reenvío antiguo no debe deshacer la devolución.
4. Cierra la sesión con conexión activa. La próxima lectura con esa sesión recibe HTTP 401.

El arranque integrado activa `POINT_WALLET_DEMO=1` para la cuenta pública de Valeria y el puente de la caja de prueba. Arrancar el binario directamente sin esa variable deshabilita la cuenta pública y las rutas de caja sin sesión de personal. La [guía de Flutter](../mobile/README.md#point-wallet) explica la prueba en Android por USB.

## Cuentas y sesiones

En la [compilación de producción](../PRODUCCION.md), el navegador solo recibe un identificador en el campo `session`. Para leer el historial y recibir avisos por WebSocket el puente comprueba también la cookie HttpOnly del comprador. La cuenta pública está deshabilitada.

Wallet invoca `/mock/<acción>` en el puente local. El puente valida el origen y adjunta la credencial privada para llamar por POST a `/v1/<acción>`. Usa JSON. Las rutas de cuenta solo aceptan el origen de Wallet en el puente.

| Acción | Campos | Resultado |
| --- | --- | --- |
| `login` | `phone`, `pin`, `name` opcional | Perfil y sesión o uno de los indicadores `needsName`, `invalidPin`, `reservedPin` |
| `demo` | `{}` | Sesión de la cuenta de muestra cuando está habilitada |
| `read` | `session`, con `since`, `before` y `revision` opcionales | Perfil y una página de cambios |
| `logout` | `session` | Revoca esa sesión y responde `{"ok":true}` incluso si ya se cerró |

- Los teléfonos mexicanos se normalizan al prefijo 52 y diez dígitos. Los demás llevan prefijo internacional con signo `+`. El PIN 123456 y el teléfono de la demo quedan reservados. El alta privada usa Argon2id. Se admiten seis intentos por teléfono y treinta en total por minuto para las cuentas privadas.
- Cada dispositivo recibe una sesión distinta. Se conservan los resúmenes SHA-256 de hasta ocho sesiones privadas por cuenta, con caducidad a los treinta días. Las sesiones de muestra caducan en un día. Si se cierra la sesión sin conexión, se borra la copia del navegador pero la revocación del servidor requiere conexión.
- En la versión de distribución el alta exige los códigos de celular y correo. El acceso por PIN no da de alta cuentas. La PWA guarda el identificador opaco y vuelve a consultar el perfil y los tickets al abrirse. La demostración mantiene el historial sin conexión. Consulta la [guía de identidad](../ACCESO.md) para recuperar el acceso y administrar las llaves.

## Historial y cambios

La primera respuesta de `login`, `demo` o `read` incluye `profile`, `session`, `tickets`, `redemptions` y `revision`. Cada entrega nueva, devolución o canje aceptado avanza la revisión de esa cuenta. El histórico se conserva sin un límite fijo de tickets por comprador.

Cada página contiene hasta 100 documentos o 512 KiB de contenido. Un comprobante mayor se entrega solo. Cuando aparece `next`, pide otra página a `read` enviando el valor de `next` como `before` y la misma `revision`. Si llega HTTP 409, descarta las páginas parciales y reinicia la lectura. La PWA reúne las páginas antes de publicar la actualización a otras pestañas.

En la siguiente sincronización envía `since` con la última revisión incorporada por completo. Conserva ese valor en todas sus páginas. Reemplaza los comprobantes por `ref` y agrega los canjes nuevos. Una lectura sin cambios devuelve listas vacías. Si se agota la cuota del almacenamiento local, la PWA conserva la sesión y el perfil e intenta descargar el historial de nuevo al abrirse con conexión.

## Caja y fidelización

La caja autenticada usa `/v1/pos/resolve` y `/v1/pos/balance`. La sucursal se obtiene de la sesión de personal. La entrega y el canje se ejecutan dentro de las operaciones de venta y regalo del servidor. El puente de demostración admite por separado `resolve`, `deliver`, `balance` y `redeem` bajo `/v1/`. Ambos modos usan vínculos independientes, incluso con el mismo comprador.

La respuesta de `resolve` contiene únicamente un token nuevo por vínculo o `null` cuando no hay coincidencia. Los puntos pertenecen al comprador y a la sucursal. La caja puede consultar el saldo o efectuar un canje durante los primeros 15 minutos del vínculo. Cada token admite un canje. Un reintento idéntico con el mismo identificador devuelve el resultado aceptado sin descontar de nuevo. Los vínculos de entrega siguen disponibles para reintentar comprobantes, cambios y devoluciones.

El servidor calcula los puntos sobre el importe neto en centavos y conserva las condiciones de garantía de la venta. Si una devolución revierte puntos ya gastados, los nuevos abonos compensan primero el saldo negativo. El saldo que la caja puede gastar nunca baja de cero.

Ejecuta `cargo test --manifest-path backend/Cargo.toml --locked wallet::tests` para comprobar acceso, revocación, separación de sucursales y modos, devolución parcial, canjes simultáneos y paginación.
