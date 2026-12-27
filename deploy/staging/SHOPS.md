# Tienda en línea y recogida en staging

**Solo Plus vigente permite publicar, mostrar el catálogo y recibir pedidos nuevos en línea.** El plan cubre al negocio. Cada sucursal conserva su propio inventario, selección de productos, diseño, enlace, pedidos y estadísticas. Los pedidos anteriores se pueden consultar, preparar, cancelar y entregar en cualquier plan.

## Piloto desplegado

| Negocio ficticio | Acceso público | Resultado esperado |
| --- | --- | --- |
| La Veracruzana | [laveracruzana.cobrario.com](https://laveracruzana.cobrario.com/) | Plus activo, diseño y catálogo disponibles, pedidos habilitados |
| Papel y Tinta | [papelytinta.cobrario.com](https://papelytinta.cobrario.com/) | Esencial, tienda pausada, alias conservado, sin diseño público, catálogo ni pedidos nuevos |

Solo estos dos alias tienen rutas HTTPS individuales en staging. Se mantiene `POINT_STOREFRONT_DNS=0` con `POINT_STOREFRONT_ALIASES=laveracruzana,papelytinta`. Las demás sucursales Plus comparten la tienda en `https://wallet.cobrario.com/#tienda/<código>`. El QR usa el enlace que devuelve la API. Reservar una dirección en la aplicación no crea un registro DNS.

**El comodín `*.cobrario.com` sigue inactivo.** IONOS exige una suscripción adicional para la API y falta acreditar que la credencial permita modificar exclusivamente el TXT del desafío. La [guía de certificados](wildcard/README.md) cubre permisos, ensayo DNS-01, activación, renovación y reversión para cuando se cumplan ambas condiciones. Mantener los alias individuales y los servicios de Caja, Wallet, API y administración. Antes de habilitar el indicador global, verificar TLS, HTTPS y WSS con un tercer alias, la separación entre negocios y las rutas de servicio. Volver a cero recupera los enlaces de Wallet para las tiendas fuera de la lista. Los QR ya impresos con dominio requieren conservar DNS, certificado y proxy.

## Preparar y compartir una tienda

1. En Caja elige la sucursal que prepara los pedidos. Sincroniza existencias, precios, ofertas y códigos de barras. Abre **Tienda en línea**. En Flutter entra por **Más → Tienda en línea**. El propietario y los encargados pueden gestionar el catálogo y publicar. Solo el propietario cambia el diseño y el alias.
2. En **Tienda personalizada** revisa la dirección sugerida o comprueba otra. Añade descripción, color, logotipo, portada, horarios, ubicación pública y contacto. Revisa la vista previa y pulsa **Guardar personalización**. El nombre visible es el de la sucursal. La ubicación pública se escribe expresamente. La dirección privada y las coordenadas del negocio se mantienen separadas. Los horarios son informativos.
3. El primer guardado reserva el alias y prepara un borrador. Si la tienda ya está publicada y abierta, los cambios de diseño se muestran al actualizar. Puedes hacer un primer cambio de dirección y después esperar 30 días entre cambios. Los alias anteriores siguen ligados a la misma sucursal. En el piloto conserva los dos nombres de la tabla.
4. En **Editar catálogo** indica dónde recoger, selecciona hasta 500 productos, abre la tienda y guarda. Los productos nuevos requieren selección expresa. La tienda oculta los artículos archivados, agotados y las unidades de lotes vencidos. Los artículos seleccionados reaparecen al reponer existencias.
5. Comprueba que hay al menos un artículo disponible. En Caja pulsa **Publicar tienda** para obtener el QR. Para recuperarlo más tarde usa **Compartir tienda**. En Flutter usa **Guardar y compartir** o **Compartir tienda** para publicar. Copia el enlace o descarga el QR en PNG desde Caja. Flutter permite compartir el enlace y guardar el QR en PDF.
6. Escanea el QR con otro dispositivo antes de imprimirlo. Confirma sucursal, diseño, instrucciones de recogida y precios. Para pausar temporalmente, desactiva la apertura en el catálogo y guarda. Al reabrir una tienda ya publicada se mantiene el código.

## Comprobar un pedido y su entrega

Realiza las pruebas que modifican inventario en una base desechable o en un negocio de prueba autorizado. Las comprobaciones del piloto que se indican al final no requieren comprar ni alterar los dos planes.

1. Desde la tienda añade dos unidades de un artículo con código de barras. Confirma y conserva el folio. El comprador paga en efectivo al recoger. El pedido web no realiza cargos en Mercado Pago. Para seguirlo vuelve al mismo navegador y enlace. Los pedidos recientes se guardan por origen.
2. En **Pedidos** de la sucursal busca el folio. Un pedido **Nuevo** aparta las unidades en la web durante 15 minutos. Mientras siga sin aceptar, el mostrador puede venderlas. Al caducar el apartado el pedido sigue visible. Aceptarlo requiere existencias y precios válidos. Acuerda cualquier ajuste con el comprador antes de continuar.
3. Pasa a **En preparación** y después a **Listo**. Verifica el estado en el navegador del comprador. Las unidades quedan protegidas también en las cajas conectadas. En una prueba separada cancela y comprueba que la disponibilidad se recupera sin generar una venta.
4. Coteja el folio y escanea cada unidad con el lector de la caja o la cámara en Flutter. Comprueba que un código ajeno, una cantidad incompleta o un exceso impiden entregar. Reinicia el conteo si hace falta. Se permite introducir códigos manualmente, de modo que la validación identifica mercancía y cantidad sin certificar el dispositivo de lectura.
5. Con la caja abierta, confirma el efectivo y pulsa **Cobrar y entregar**. Comprueba un solo ticket, el estado **Entregado**, la liberación de la reserva y la reducción del inventario físico en dos unidades. Ante una respuesta perdida, sincroniza y consulta el ticket antes de repetir. La venta y la entrega se confirman en una sola transacción.

Wallet recibe cambios por WSS y vuelve a consultar cada 30 segundos con la página visible. El servidor valida el carrito al recibirlo. Si cambia la cotización o el stock, el comprador debe revisarlo. Los movimientos fuera de línea se reflejan después de sincronizar. Durante un turno de **Caja local** la tienda se pausa hasta conciliar la sucursal. Antes de entregar confirma la sincronización.

## Vigencia, atención y estadísticas

- La cancelación conserva Plus hasta el fin del periodo. El cambio a Pro se aplica al vencer Plus. Si hay Pro ya contratado, se respeta ese periodo. En staging las activaciones son simuladas.
- Desde el vencimiento se ocultan el catálogo y la personalización y se rechazan pedidos nuevos. Durante **30 días de gracia** el alias muestra la pausa. Al terminar, el enlace lleva a la pantalla de estado de Wallet, salvo que el navegador conserve un pedido local para seguimiento. El nombre permanece reservado a la sucursal incluso después de la gracia.
- Al reactivar Plus se recuperan el diseño y los enlaces. Una tienda publicada vuelve a ofrecer productos si quedó abierta, sin suspensión y sin turno local. Los pedidos internos por WhatsApp de Caja son independientes del catálogo público.
- En **Estadísticas** compara 7, 30 o 90 días con el periodo anterior. El propietario ve todas sus sucursales y el encargado solo la seleccionada. Las visitas incluyen recargas y pruebas. La conversión divide pedidos recibidos entre visitas. Las ventas corresponden a entregas agrupadas por fecha del pedido original. Para conciliar caja usa los tickets.
- En **Superadministración → Tiendas en línea** busca el negocio, sucursal o alias actual o anterior. Revisa plan, estado, fechas, perfil en bytes y actividad. Para un problema de publicación comprueba en orden la vigencia, la suspensión, la publicación, la apertura, el turno local, la selección y las existencias.
- **Suspender tienda** bloquea todos los alias de esa sucursal y conserva el seguimiento. **Reactivar tienda** retira la suspensión y vuelve a evaluar las condiciones de apertura. **Reservar nombre** protege un nombre libre. **Liberar nombre** solo retira una reserva manual. Documenta el motivo en 8 a 200 caracteres sin datos sensibles y confirma la acción en el historial. El panel muestra los últimos 30 cambios.

## Migración y compatibilidad

1. Antes de actualizar otra instancia, toma y verifica una [copia consistente de SQLite](../../backend/README.md#copia-y-recuperación). En el piloto revisa también [la copia cifrada y la supervisión de los alias](ops/README.md). Ensaya la actualización sobre una copia aislada. Registra los alias, planes, selecciones, pedidos pendientes y totales de referencia.
2. Al abrir la base, [Rust](../../backend/src/db.rs) ejecuta la [migración de tiendas](../../backend/src/shops.sql) y la de [suscripciones](../../backend/src/membership.sql) en transacción. Conserva los códigos y alias previos, marca los dominios antiguos como publicados y deja privados los códigos creados solo para pedidos manuales. Congela la selección antigua, incluidos los agotados, y recupera reservas de pedidos en preparación y listos.
3. La primera creación de las estadísticas reconstruye hasta 180 días de pedidos web, entregas e importes. Las visitas anteriores quedan sin datos. Abre la copia una segunda vez y comprueba que no se duplican métricas ni reservas. Verifica la política Plus incluso con direcciones y códigos antiguos.
4. Actualiza API, puente, Caja, Wallet y administración de forma coordinada. Verifica los enlaces anteriores y las aplicaciones móviles. Los clientes antiguos pueden pedir el perfil completo y enviar exclusiones. Actualiza Caja antes de modificar el catálogo para disponer de selección explícita y validación al entregar. Consulta los [estados y formatos de API](PLUS-API.md).
5. Ante un fallo, detén las escrituras afectadas y conserva la base actual. Revisa los cambios desde la copia antes de restaurar. Prueba la recuperación en aislamiento y comprueba que la versión de retorno mantiene el control Plus y el seguimiento.

## Índice de pruebas

Desde la raíz, con las dependencias instaladas, Rust, Bun, Node, Chrome, OpenSSL y Flutter disponibles, ejecuta las comprobaciones locales por grupo.

**Backend, migración, aislamiento, permisos, imágenes, QR y recogida**

```sh
cargo test --manifest-path backend/Cargo.toml --locked --offline
cargo clippy --manifest-path backend/Cargo.toml --locked --offline --all-targets -- -D warnings
cargo build --manifest-path backend/Cargo.toml --release --locked
bun test tests/shop-gateway.test.ts tests/shop-pickup.test.ts tests/shop-studio.test.ts tests/growth.test.ts tests/pos-commands.test.ts
bun --no-env-file tests/plus-gateway.ts
python3 -B deploy/staging/wildcard/test_wildcard.py
```

**Caja y superadministración en Chrome, personalización y moderación**

```sh
bun run ng build point --output-path dist/evolution/point
bun run ng build admin --browser=admin/src/production.ts --output-path dist/evolution/admin
bun --no-env-file tests/subscription-e2e.ts --studio
```

**Compra, WSS, escaneo y entrega en Chrome local**

```sh
bun scripts/release.ts --staging
bun scripts/test-shops.ts
bun scripts/test-shops.ts --push
```

El ensayo usa HTTPS local, SQLite desechable y un certificado efímero. La variante `--push` simula el transporte de Firebase. Para medir las lecturas con 100 a 10 000 tiendas usa `bun --no-env-file tests/plus-load.ts` y compara con [las mediciones locales y del VPS aislado](CARGA-PLUS.md). Las ráfagas cortas de lectura no determinan la capacidad de producción.

**Flutter, tablet y PDF**

```sh
(cd mobile && ../.tools/flutter/bin/flutter test --no-pub test/shop_plus_test.dart test/growth_test.dart test/pos_test.dart test/tablet_test.dart)
```

**Solo para comprobaciones remotas autorizadas**

- `bun deploy/staging/verify-pilot.ts --domains` valida staging, sesiones con credenciales privadas del piloto, soporte, planes, inventario visible, ambos alias HTTPS y WSS de la tienda activa. Inicia y cierra sesiones sin crear pedidos ni modificar existencias.
- `node deploy/staging/shops-browser.cjs` abre las dos tiendas en Chrome, comprueba la pausa de Papel y Tinta y mide la presentación de La Veracruzana entre 320 y 1366 píxeles. Genera visitas ordinarias y capturas locales. La emulación de pantalla y CPU se complementa con cámaras, escáneres, QR impresos y teléfonos físicos.
