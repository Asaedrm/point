# Cobrario

[CI/CD y actualizaciones de escritorio](deploy/ci/README.md) · [Portales de staging](INFORME-PORTALES-STAGING.md) · [Informe de Tienda personalizada](INFORME-PLUS-STAGING.md) · [Plan de salida a producción](ROAD-TO-PRODUCTION.md) · [Estado y pruebas pendientes](PRODUCCION.md) · [Despliegue de staging](deploy/staging/README.md)

Punto de venta en español para comercios con varias cajas y sucursales. El [backend Rust](backend/README.md) comparte caja, inventario, compras, reportes, tienda y Wallet mediante SQLite. En el modo conectado la web, Tauri y Flutter conservan una copia local y una cola de cambios para operar sin red durante la sesión. Los importes se guardan en centavos de MXN.

**Esta revisión está en pruebas.** Usa comercios ficticios y pagos simulados. Los negocios entran por [App](https://app.cobrario.com/). Los equipos que aún operan en [Caja](https://caja.cobrario.com/) conservan el acceso para sincronizar y consultar comprobantes. El [cambio voluntario por terminal](ACCESO.md#cambio-voluntario-de-caja-a-app) empieza con una sucursal piloto.

[Admin](https://admin.cobrario.com/) está reservado al titular de Cobrario. Los compradores entran en [Wallet](https://wallet.cobrario.com/). Comprueba el [estado de la API](https://api.cobrario.com/readyz) y la versión instalada antes de usar los enlaces. La [portada](https://cobrario.com/) se compila con [Astro](marketing/).

## Integraciones y recompra

La [guía de la fase 5](INTEGRACIONES.md) explica el pago mixto con Point, las pruebas de facturación y servicios, la recompra en Wallet, los permisos de compra y las reservas por canal. Incluye las condiciones para habilitar cada proveedor y las [capturas de Caja y Wallet](outputs/integraciones-fase-5/).

## Fiado por sucursal

El propietario puede activar **Fiado** en cada sucursal desde Caja o la app móvil. El cliente puede comprar y abonar sin celular. Si desea consultar su cuenta en Cobrario Wallet, el dueño le entrega un código de un solo uso. El registro de movimientos requiere conexión. Consulta la [guía de fiado](FIADO.md) y las [fases del punto de venta](PLAN-POS.md).

## Mostrador y cierre de caja

La [guía de mostrador](MOSTRADOR.md) explica la vista rápida, el alta al escanear, la [carga inicial por CSV](outputs/mostrador-fase-2/catalogo-ejemplo.csv), el corte por denominación, los retiros, los gastos de caja y el historial de fiado. Incluye las instrucciones para equipos compartidos, impresora térmica y cajón. Antes de actualizar una instalación con datos sigue el [procedimiento de migración a SQLite v11](deploy/ci/README.md#actualizar-a-sqlite-v11).

## Inventario y resurtido

La [guía de la fase 4](INVENTARIO.md) muestra cómo vender paquetes sin duplicar productos, recibir envases y pesar por importe. Para elegir qué comprar con el dinero disponible, registrar entregas incompletas y revisar vencimientos, sigue la [guía de compras](COMPRAS.md).

## Cobro y continuidad

La [guía de la fase 3](COBRO.md) muestra cómo registrar transferencias y pagos con terminal externa, [cotejar un extracto CSV](outputs/cobro-fase-3/extracto-ejemplo.csv), atender aclaraciones en Wallet, preparar recordatorios y reservar cupo para fiar sin internet. La [conciliación de membresías](backend/MEMBERSHIPS.md) conserva la tarifa y vigencia de cada pago.

## Probar el candidato local

Sigue la [preparación del candidato](admin/SOPORTE.md#candidato-local) para crear o reutilizar los datos de **La Veracruzana** y **Papel y Tinta**. Hay cuentas separadas de operador, propietarios y comprador. Los datos de acceso se guardan en archivos privados fuera de Git. Si el candidato ya existe y tienes los artefactos compilados, inicia `bun --no-env-file scripts/serve-candidate.ts`.

1. Abre [Caja](http://127.0.0.1:4601/) con la propietaria de La Veracruzana, que tiene Plus. Revisa su sucursal y las existencias. En **Tienda en línea** comprueba qué artículos se han publicado.
2. En otro navegador abre el enlace de la tienda y prepara un pedido. Comprueba que el enlace de Papel y Tinta muestra la pausa de Esencial. También puedes usar [Wallet](http://127.0.0.1:4603/) con la cuenta de comprador para probar la entrega de tickets.
3. En **Pedidos** acepta y prepara el pedido. Al recoger, comprueba el folio y escanea cada unidad antes de cobrar en efectivo. Verifica que exista un ticket y que el stock se haya descontado una sola vez.
4. En **Mi negocio** revisa las ventas por sucursal. Abre **Ayuda y soporte → Pedir ayuda** y envía un caso de prueba. Desde Wallet usa **Ayuda y mis casos → Abrir caso** para enviar otro como comprador.
5. En otro perfil abre [Admin](http://127.0.0.1:4604/) con la cuenta de plataforma. Completa el [primer ingreso del titular](ACCESO.md#primer-ingreso-del-titular) con el autenticador de pruebas y conserva los códigos del candidato. Revisa **Resumen** y responde en **Soporte**. Comprueba que cada solicitante recibe su propia respuesta y que las notas internas solo aparecen en Admin.

El [estado del candidato](http://127.0.0.1:4602/readyz) debe indicar `local-staging`. El servidor local usa enlaces de tienda de Wallet. Los [subdominios públicos](deploy/staging/wildcard/README.md) requieren una configuración distinta en el servidor remoto.

## Inventario inteligente y suscripciones

Consulta el [plan de evolución](EVOLUCION.md) para los niveles Esencial, Pro y Plus, las pruebas del VPS, la proyección de los 200 GB y las condiciones del piloto. En **Inventario** puedes combinar categoría, existencias y ventas netas. En Pro y Plus selecciona un día y una hora en las gráficas. Los filtros se reflejan en el CSV.

Con las suscripciones de prueba habilitadas, el propietario administra su plan desde **Configuración → Planes y suscripción** en Caja o **Más → Suscripción** en Flutter. En **Mi negocio**, el propietario con Plus compara las ventas netas de sus sucursales en 7, 30, 90 o 365 días. Solo el titular de plataforma gestiona campañas de cupones de prueba en Admin. Las activaciones se simulan sin cargos. Consulta la [guía de pruebas](deploy/staging/README.md#probar-suscripciones).

En **Avisos del negocio** el propietario puede activar las [notificaciones de Firebase](NOTIFICACIONES.md) en las plataformas configuradas. Esencial incluye 300 envíos de pedidos por mes, Pro amplía a 3 000 y agrega stock bajo, y Plus llega a 12 000 con cortes y devoluciones. El cupo se comparte por negocio y cada envío a un dispositivo cuenta una vez. El permiso termina para esa sesión al salir o al vencer. En Tauri se indica cómo activarlas desde el navegador.

En web y escritorio el formulario de producto permite dejar **Sin categoría**, aceptar una sugerencia o reutilizar una categoría del negocio. Selecciona **Inventario → Asignar categoría** para clasificar varios artículos. El celular conserva las categorías existentes y permite dar de alta productos sin clasificarlos. Pro y Plus habilitan **Informe PDF** con métricas y demanda. El PDF de Android se centra en las unidades del inventario filtrado.

Para vender desde una Mac y un Android sin internet en Plus, abre **Caja local · Plus** en el escritorio con la cuenta del propietario y vincula el celular al mismo turno. [Preparar la sucursal, probar la última unidad y recuperar una venta](deploy/staging/README.md#caja-local-plus).

## Acceso y registro

El alta pública de negocios pide nombre, sucursal, dirección privada y correo. Brevo envía un código de seis dígitos. El propietario puede añadir ubicación aproximada con permiso o usar solo la dirección. La verificación en dos pasos es opcional para el personal del comercio en **Configuración** y obligatoria para el titular de Admin.

Wallet conserva su cuenta de comprador con celular y PIN. Su verificación utiliza correo y SMS cuando están habilitados ambos proveedores. La [guía de acceso](ACCESO.md) explica cómo reproducir el registro de Caja por correo con códigos locales, configurar TOTP y probar recuperación, biometría y llaves de acceso. `bun run check:identity` comprueba la configuración sin contactar a los proveedores.

## Tienda conectada y recogida

**Solo Plus vigente habilita la tienda, el catálogo público y los pedidos nuevos en línea.** La suscripción cubre todas las sucursales del negocio. Cada una puede personalizar colores, logotipo, portada, horarios y datos públicos, y tiene su propio catálogo, QR, estadísticas e indicaciones de recogida. Al vencer Plus se conservan el diseño, los pedidos anteriores, los nombres reservados y el inventario. El sistema reserva un alias como `laveracruzana.cobrario.com` y mantiene el enlace de Wallet mientras se verifica su DNS, certificado y proxy. Los cambios confirmados llegan por WebSocket. Un pedido nuevo aparta stock en la web durante 15 minutos. Al aceptar el pedido la reserva también se aplica a las cajas conectadas. El inventario físico baja al cobrar. Consulta el [flujo de publicación y escaneo](deploy/staging/SHOPS.md).

La terminal virtual de Mercado Pago Point México se usa en pruebas autorizadas. El [conector para terminal física](INTEGRACIONES.md) está desactivado por defecto y pendiente de validación en tienda. La distribución normal admite efectivo, fiado habilitado y [registro de pagos externos](COBRO.md) verificados manualmente. Consulta los [resultados del entorno de pruebas y los requisitos antes de cobrar con tarjeta](PRODUCCION.md#mercado-pago-en-méxico).

## Tema claro y oscuro

Pulsa la luna o el sol en la barra superior de la caja web, escritorio, Cobrario Admin, Wallet y la tienda. En la app de teléfono y tablet, abre **Más** y usa el botón junto a **Mi negocio**. También puedes cambiar el tema desde el acceso a caja. El ticket digital y las páginas de códigos de prueba tienen un botón de texto.

El tema inicial es claro. Cada instalación o sitio guarda la elección localmente. Las pestañas del mismo origen se actualizan juntas. Los códigos QR y las impresiones conservan su fondo claro.

## Arranque

Desde la raíz, ejecuta `bun install --frozen-lockfile`. La web usa Angular 21 y el CLI de Angular con Node 22.19 y Bun. El escritorio usa la misma interfaz empaquetada por Tauri 2. Flutter tiene su propio proyecto en [mobile](mobile/README.md).

| Comando | Resultado |
| --- | --- |
| `bun run start` | [Caja web](http://localhost:4200) y [Cobrario Wallet](http://localhost:4203) con datos compartidos de demostración |
| `bun run start:rust` | [Caja](http://localhost:4301) y [Wallet](http://localhost:4303) con acceso de personal, caja, inventario, pedidos y Wallet en Rust. Requiere Cargo y un compilador de C |
| `POINT_EMAIL_ONLY=1 bun run start:identity` | Alta por correo con código local para Caja. Usa una base temporal y la [configuración de prueba](ACCESO.md#probar-sin-enviar-mensajes) para incluir TOTP |
| `bun scripts/release.ts --staging` | Genera los tres clientes en `dist/staging` sin publicarlos. Las [pruebas del candidato](PRODUCCION.md#pruebas-locales) requieren también el servidor Rust compilado |
| `bun run backend` | API privada independiente en el puerto 4300. Configura [la credencial de servicio](backend/README.md#api-independiente) |
| `bun run desktop:rust` | Tauri en desarrollo con la misma caja y el servidor Rust. Arráncalo en lugar de `start:rust` si usas escritorio y web juntos |
| `bun run mobile:rust` | Flutter con el servidor anterior. En Android por USB ejecuta primero `adb reverse tcp:4303 tcp:4303`. [Guía móvil](mobile/README.md#caja-e-inventario-con-rust) |
| `bun run test:backend` | Pruebas de la API, el puente con Wallet, la recuperación tras una caída y la restauración de una copia |
| `bun run test:backend:browser` | Ventas sin red, recuperación, conflictos de stock, traspasos, pedidos y Wallet en Chrome. Requiere `bun run start:rust` activo con una base de prueba |
| `bun run bench:backend` | Medición HTTP de catálogos, pedidos y ventas autenticadas con datos temporales |
| `bun run wallet` | Solo Wallet y el servicio de datos ficticios para probar con Tauri o Flutter |
| `bun run admin` | [Cobrario Admin](http://localhost:4204), portal independiente de superadministración con datos ficticios |
| `bun run build:admin` | Compila solo el portal en `dist/admin/browser` |
| `bun run test:admin` | Prueba el flujo de administración en Chrome. Requiere `bun run admin` activo |
| `bun run build` | Caja en `dist/point/browser`, PWA en `dist/wallet/browser` y portal en `dist/admin/browser` |
| `bun run desktop` | Tauri en desarrollo con servidor independiente en el puerto 4201. Requiere Rust y las herramientas nativas de compilación del sistema |
| `bun run desktop:build` | Aplicación macOS y ZIP firmado para uso local en `src-tauri/target/release/bundle/macos/` |
| `bun run mobile` | Flutter en un teléfono o simulador disponible |
| `bun run test` | Pruebas de cálculos, stock, cajas y devoluciones |
| `bun run test:fase2` | Prueba en Chrome de pausas, pagos mixtos, compras, rentabilidad y conciliación. Requiere la caja web en el puerto 4200 |
| `bun run test:fase3` | Pruebas en Chrome de perfiles, permisos, lotes, promociones, apartados, auditoría, factura PDF y comunicación simulada con Tauri. Requiere la caja web en el puerto 4200 |
| `bun run test:fase4` | Prueba en Chrome los seis módulos, el QR de garantía, la recuperación de un canje interrumpido y un pedido desde el navegador del comprador. Ejecuta primero `bun run start` |
| `bun run test:fase5` | Prueba en Chrome los cinco flujos de caja e inventario de la fase 5 en anchos de 320 a 1920 px. Requiere la caja web en el puerto 4200 |
| `bun run test:theme` | Comprueba temas y tamaños de pantalla en Chrome con los archivos de `bun run build`, sin servidor |
| `bun run test:layout` | Verifica la caja en Chrome con tickets largos, lectores y cambios de tamaño. Requiere la caja en el puerto 4200. |
| `bun run test:browser` | Prueba de interfaz con Google Chrome. Requiere la web en el puerto 4200. Usa una sesión aislada |
| `bun run test:ticket` | Lee el QR generado por la web y descarga el PDF desde otro navegador. Requiere Chrome, `bun run start` y una dirección IPv4 privada |
| `bun run test:registro` | Comprueba la migración de ventas antiguas, el CSV, los cobros anónimos, la separación entre caja y Wallet y el cartel reutilizable. Requiere Chrome, `bun run start` y Wi-Fi. |
| `bun run test:wallet` | Prueba con Chrome y datos temporales independientes. Requiere la caja en el puerto 4200 y Wallet compilada. |

## Cobrario Admin

El [Admin conectado](http://localhost:4304/) de `bun run start:rust` requiere una [cuenta privada de plataforma](admin/SOPORTE.md#permiso-de-plataforma-y-descuentos) y una clave `POINT_TOTP_KEY` estable. Para probarlo con una cuenta ya creada, usa el [candidato local](admin/SOPORTE.md#candidato-local) en el puerto 4604. La compilación de staging permite instalar la app desde un navegador compatible.

El superadmin autorizado mediante `POINT_SUPER_ADMIN` entra en el [Resumen de plataforma](admin/SOPORTE.md#resumen-de-plataforma). Puede consultar membresías por plan, sucursales, estado de las tiendas en línea y gráficas de visitas y pedidos de 30, 90 o 180 días. En **Operación de Cobrario** consulta ventas netas sincronizadas, totales de Wallet y atención por canal. También puede gestionar tiendas, responder casos, consultar diagnósticos auditados y administrar cupones de prueba cuando estén habilitados.

El [mapa interno por estado](admin/SOPORTE.md#mapa-interno-por-estado) está desactivado por defecto. Solo cuenta negocios que autorizan participar desde [Configuración de Caja](ACCESO.md#participación-en-el-mapa) y muestra rangos a partir de cinco negocios distintos por entidad. La dirección y las coordenadas privadas quedan fuera del cálculo.

### Demostración independiente de Admin

Ejecuta `bun run admin` y abre [el portal de demostración](http://localhost:4204). Pulsa **Entrar al panel** con la cuenta precargada. El acceso es una simulación en el navegador. El portal usa datos propios de demostración y funciona con la caja, Wallet y la API apagadas.

- En **Resumen** elige un comercio y un periodo de 7, 30 o 90 días para compararlo con el intervalo anterior. **Exportar** descarga el desglose diario en CSV. En las listas exporta todas las filas filtradas.
- **Crecimiento** muestra la adopción de Wallet y pedidos. **Suscripciones** calcula el ingreso mensual recurrente con las cuotas de los comercios activos. Los importes están en MXN.
- En **Comercios** abre una ficha para ver sus sucursales y cajas. Prueba a suspender y reactivar el comercio y revisa **Auditoría**. La operación conserva las ventas anteriores. **Inventario** muestra las existencias actuales.
- La sesión y los cambios simulados se conservan en la pestaña al recargar. **Mantener sesión iniciada** recuerda el acceso en ese navegador hasta cerrar sesión. Las suspensiones, revisiones de alertas y acciones del administrador siguen limitadas a la pestaña.

Las pruebas de cálculo de esta demostración se ejecutan con `bun test tests/admin-data.test.ts`. Para probar la autorización del servidor usa la [verificación del panel conectado](admin/SOPORTE.md#verificación-reproducible).

## Primera venta con Rust

Inicia `bun run start:rust` y abre [la caja](http://localhost:4301). Pulsa **Crear un negocio**. Abre **Caja 01** en **Cajas**, registra un producto con existencias en **Inventario** y cóbralo en **Punto de venta**. En otra sesión entra con la misma cuenta y comprueba que la venta se actualiza por WebSocket. **Actualizar** permite repetir la consulta. La demo previa permanece separada y no se importa automáticamente.

Ante un corte de luz, una terminal sin respuesta o un ticket pendiente, consulta la [guía de recuperación para caja y soporte](CONTINUIDAD.md). La [guía de sincronización](backend/README.md#operación-sin-conexión) detalla la resolución de conflictos. Los recorridos de demostración siguientes emplean los puertos 4200 y 4203.

## Ayuda y atención de casos

En web y escritorio, **F1** o **Ayuda y soporte** abre la guía del módulo actual. El propietario y el personal conectado pueden enviar un caso y consultar respuestas desde el negocio. Los compradores usan **Ayuda y mis casos** en Wallet. Solo el titular gestiona la bandeja de ambos canales en [Admin → Soporte](https://admin.cobrario.com/#soporte). Consulta la [guía de soporte](admin/SOPORTE.md#guías-de-ayuda-y-seguimiento) y el [plan del piloto](PLAN-SEPARACION-PORTALES-COBRARIO.md).

## Fase 5 · Caja e inventario

La caja web y Tauri mantienen el acceso a **Punto de venta** al recorrer el menú lateral. En ventanas estrechas usa **Vender** en la cabecera. Desde el resumen usa **Nueva venta** o **Continuar venta**. **F2** vuelve al lector y **F4** inicia el cobro. En Flutter el carrito azul de la barra inferior muestra las unidades pendientes al salir de la venta. La caja web, el escritorio y Flutter conectado guardan los productos del carrito activo en el equipo. Usa **Pausar** para dejar una venta pendiente de forma intencional.

### Caja en pantallas grandes y tablets

En web y escritorio, desde 600 × 500 píxeles de ventana, la caja muestra el catálogo y el ticket lado a lado. Puedes recorrer ambas listas por separado. El buscador, el total, las unidades y **Cobrar** permanecen a la vista. Al escanear un producto repetido se muestra la línea que cambió. En ventanas más pequeñas, **Ver ticket** abre el detalle. En [Flutter para tablets](mobile/README.md#tablets) puedes alternar entre cámara y catálogo manteniendo abierto el ticket.

En catálogos grandes, la caja web muestra 36 productos por bloque. La búsqueda y el escáner consultan todas las páginas. Las [mediciones de Caja](RENDIMIENTO-CAJA.md) comparan carga e interacción en tres tamaños de pantalla con CPU limitada y detallan las pruebas físicas pendientes.

### Probar una venta

1. En **Vender → Catálogo** marca un producto con la estrella y activa el filtro de favoritos. La selección se guarda por sucursal. En Flutter el filtro está en el buscador. La cámara de **Venta exprés** sigue disponible sin pasar por el catálogo.
2. Agrega dos refrescos y pulsa **Cotizar** en el ticket. La vigencia inicial es de siete días y se puede ajustar de 1 a 30. Al guardar se vacía el ticket sin cobrar ni reservar existencias. El PDF contiene los precios, productos, folio y vigencia.
3. Abre **Cotizaciones** desde el menú o **Más** en Flutter. Usa **Pasar a venta** para revisar las cantidades y los precios actuales. Una cotización vencida o enviada antes se puede usar como plantilla. Solo confirmar el cobro genera una venta.
4. En **Historial** abre el ticket y elige **Repetir venta**. Revisa los precios y las unidades disponibles. Se excluyen las unidades devueltas y la Wallet anterior. Si hay otro ticket en curso, puedes confirmar que se guarde en pausa.

### Trabajar con inventario

Usa un perfil de propietario o encargado. Los accesos están en **Inventario** y en el menú lateral o **Más**.

- En **Nuevo producto** deja el código vacío para vender por nombre. Para usar el lector, captura un código existente o pulsa **Generar** y guarda. Los códigos generados son de uso interno, con 13 dígitos, prefijo 2 y dígito de control. También se comprueban artículos archivados. Cada sucursal mantiene su propio catálogo.
- Elige **Pieza**, **Kilogramo** o **Litro** al crear el producto. Para proteger su historial, la unidad queda fija al guardar. Captura precios y costos por pieza, kg o L. Para vender 375 g en Caja web o escritorio, selecciona el producto y escribe 0.375 kg o elige g e introduce 375. Para vender 250 ml en Flutter, indica 0.250 L. Se admiten hasta tres decimales y un máximo de 999.999 kg o L por artículo y sucursal.
- En **Inventario → Existencias** filtra artículos sin código, a granel o por unidad. La venta por nombre funciona aunque haya varios artículos sin código. Para vincular sucursales en un traspaso se requiere código. La tienda con entrega por escaneo publica solo piezas con código. La caja LAN admite venta por pieza.
- En **Etiquetas de barras**, web y escritorio permiten asignar un código faltante, editar el encabezado, mostrar u ocultar nombre y precio, elegir las guías de corte y descargar el PDF. Elige hasta 100 copias por producto y 500 en total. Imprime al 100 % en A4 de 95 × 34 mm o 190 × 34 mm, o en rollo térmico de 58 × 40 mm si el código cabe. Flutter conserva el formato A4. La impresión utiliza Code 128 y muestra el código legible.
- **Conteo físico** suma una unidad por lectura en productos por pieza. En granel, captura la cantidad indicada en pantalla. La web usa kg o L y Flutter usa g o ml. En web usa un lector que envíe Enter, en Tauri también puedes usar el teléfono como lector con **Vincular con PC** y en Flutter puedes abrir la cámara. Puedes introducir una cantidad exacta, incluso cero. Un campo sin contar deja el stock intacto. El borrador se guarda por sucursal. Revisa las diferencias antes de confirmar. Si cambiaron las existencias o el código, vuelve a contar ese producto. Los ajustes respetan los lotes y quedan en Movimientos.

## Fase 4 · Ventas y fidelización

Usa el perfil de propietario para ver todas las opciones. En la web y el escritorio pulsa **Buscar módulo** o usa ⌘ K o Ctrl K. En el teléfono abre **Más**. El cobro exprés sigue disponible sin identificar al cliente.

### Probar un pedido desde otro teléfono en la demo

Este recorrido usa la demostración aislada. Para validar reservas, actualización por sucursal y escaneo al entregar usa la [tienda conectada](deploy/staging/SHOPS.md).

1. Ejecuta `bun run start` en la Mac. Conecta el equipo del comprador a la misma red privada. Para usar Android como caja, deja activo el [enlace USB](mobile/README.md#cobrario-wallet).
2. Abre **Tienda en línea → Compartir tienda** en la caja. Escanea el QR con el teléfono del comprador. El catálogo muestra los productos que elegiste publicar. Vuelve a compartirlo para actualizar precios y existencias.
3. Agrega artículos sin iniciar sesión. Abre **Ver pedido** y elige **Tienda en línea** o **WhatsApp**. El segundo canal muestra el mensaje de prueba. El envío se simula dentro de Cobrario. Conserva el folio para la recogida.
4. En la caja de origen, abre **Pedidos → Traer pedidos**. Inicia la preparación y marca el pedido como listo. El comprador puede consultar el avance en **Actualizar estado**. Si se interrumpe la conexión, pulsa **Traer pedidos** para reenviar los cambios.
5. Verifica el precio y la disponibilidad antes de cobrar en efectivo al recoger. En esta demostración el pedido se crea sin reservar unidades. El cobro descuenta el inventario y genera el ticket.

### Probar puntos y garantías con una sola venta

1. En **Garantías** configura 30 días de cobertura y las condiciones para Refresco Cola 600 ml. Vende cinco unidades a $20 y asigna al cobro el celular de prueba **55 1234 5678**.
2. Abre **Puntos y garantías** en [Cobrario Wallet](http://localhost:4203/). Con el programa inicial, $100 netos suman 10 puntos. En **Recompensas** consulta el saldo con el QR personal o el celular y confirma el canje. Se descuenta una unidad del regalo. Puedes cambiar el producto, la meta y el importe por punto para ventas futuras.
3. En **Garantías** lee el QR del ticket de Wallet o del PDF. Registra una solicitud y revísala con el encargado. El ticket conserva las condiciones de la compra aunque cambies la política. Aceptar una garantía no mueve dinero. Las devoluciones se procesan en la venta original y ajustan la cobertura y los puntos.

Cada instalación y sucursal lleva su propio programa. El comprador puede reunir varios tickets en la misma Wallet. La tienda consulta el saldo sin acceder al perfil del cliente.

### Planificar una compra

En **Reabastecimiento** elige 7, 14 o 30 días. La sugerencia usa el promedio diario de unidades vendidas netas de devoluciones de los últimos 14 días, descuenta existencias y compras pendientes y permite revisar las cantidades antes de crear una orden. El **Asistente IA** responde preguntas sobre ventas, inventario y reposición mediante reglas locales. La demo no envía mensajes a WhatsApp, solicitudes a proveedores ni datos a un modelo externo.

## Fase 3 · Control de la tienda

En web y escritorio usa el menú lateral. En Android e iOS abre **Más**. Los datos de cada instalación se guardan en el dispositivo. El propietario puede [personalizar los permisos de cada empleado](ACCESO.md#permisos-del-personal). Los cajeros consultan sus ventas con independencia de la caja que hayan utilizado. El cambio de perfil y las autorizaciones son simulaciones locales sin autenticación real.

### Prueba de caja en dos minutos

1. En [Promociones](http://localhost:4200/#promociones) crea una oferta de 25 % para **Refresco Cola 600 ml** desde dos unidades, vigente hoy. Escanea dos veces `7501000000012` en **Vender**. Con los precios de la demo el total baja de $40 a $30. Quita una unidad y comprueba que vuelve a $20. Si coinciden ofertas, se aplica el mayor descuento válido.
2. Vuelve a agregar la segunda unidad. Si deseas recibir el ticket en Wallet, vincúlala antes de reservar. Pulsa **Apartar** en el ticket, o **Cobrar → Apartar** en Flutter, elige la fecha de entrega e ingresa $5. El apartado conserva el precio y retira las unidades de la venta. **Pausar** conserva el carrito con el stock disponible para otros compradores.
3. En [Apartados](http://localhost:4200/#apartados) localiza el folio, abona $10 y liquida los $15 restantes. Cada abono se concilia en la caja y el día que lo recibió. El ticket se genera al entregar y muestra el ahorro y los abonos. Los anticipos, abonos y cancelaciones se simulan en efectivo. Cancelar requiere permisos de venta y devolución directa. Reintegra las existencias y lo pagado.
4. Abre el ticket en **Historial → Facturar ticket** o elige una compra en [Facturación](http://localhost:4200/#facturas). Usa datos ficticios. El primer PDF muestra el receptor. El registro comercial guarda solo folio, ticket, fecha e importe. Las copias posteriores omiten los datos del receptor. En macOS el PDF se guarda en Descargas. La factura de demostración carece de validez fiscal y no se timbra ante el SAT.

### Supervisión y existencias

- En [Equipo](http://localhost:4200/#equipo) crea o desactiva perfiles. Pulsa tu nombre al pie del menú o **Más → Cambiar operador** en móvil. Ana Martínez es propietaria, Omar Luna es encargado y Sofía Cruz es cajera.
- Con Sofía cobra una venta y solicita una devolución o cambio de ese ticket. Cambia a Ana y abre [Modo propietario](http://localhost:4200/#propietario) para comparar sucursales, revisar alertas y resolver la solicitud. Regresa a Sofía y abre el mismo ticket en la misma sucursal y caja. La autorización se consume al confirmar. Revisa los movimientos en [Auditoría](http://localhost:4200/#auditoria).
- En [Lotes y mermas](http://localhost:4200/#lotes) asigna unidades del stock existente a un lote. Cobrario avisa cuando faltan siete días o menos, utiliza primero los lotes con vencimiento más próximo y bloquea las unidades vencidas. Para un apartado exige vigencia hasta la entrega. Registrar una merma descuenta unidades y refleja el costo en **Finanzas**.

## Fase 2 · Operación comercial

Las simulaciones se ejecutan en el dispositivo. Cada instalación tiene su propio historial por sucursal. La terminal, el lector NFC y los depósitos SPEI se prueban con controles de aprobación, rechazo y reintento sin mover dinero ni pedir datos bancarios.

### Probar en caja

1. Agrega un refresco de $20 y una leche de $28.50. **Cobrar → Confirmar cobro** acepta el efectivo exacto. También puedes elegir un billete para ver el cambio.
2. Para dividir los $48.50, elige **Dividir pago** en web o escritorio, o **Mixto** en Flutter. Ingresa $20 en efectivo y pulsa **Resto** junto a Tarjeta. La terminal simulada recibe $28.50. También puedes combinar transferencia y NFC. Si ingresaste primero el efectivo y falta dinero, usa el atajo para combinarlo.
3. Prueba **Simular rechazo → Reintentar → Simular aprobación**. Para SPEI prueba **Sin depósito**, reintenta y elige **Simular depósito**. Puedes cancelar y corregir los importes. Los pasos parciales solo existen mientras se simula el cobro. El inventario y los totales cambian una vez que se aprueban todas las partes.
4. Revisa el desglose en el ticket y su PDF. Si elegiste Cobrario Wallet, el comprador también lo encontrará en su cuenta. El CSV de ventas incluye los importes netos por método.
5. Pulsa **Pausar** para atender a otra persona. En web y escritorio, **F3** pausa el ticket o abre las ventas en pausa si el actual está vacío. En Flutter el botón cambia a **Retomar** cuando el ticket se vacía. Los folios son locales a la sucursal. Al retomar se revisan precios y existencias. Los productos en pausa siguen disponibles para otros compradores.

### Administrar la tienda

En móvil, abre **Más** para entrar a los tres módulos. En web y macOS están en el menú lateral.

- [Compras](http://localhost:4200/#compras) permite registrar proveedores y armar pedidos de varios artículos. La demo incluye un pedido de 24 leches. Recibirlo actualiza el stock, los movimientos y el costo unitario una sola vez. Cancelarlo conserva las existencias.
- [Finanzas](http://localhost:4200/#finanzas) muestra las ventas netas, costo de mercancía vendida, gastos y utilidad estimada de hoy o del mes. Los gastos se registran por concepto y categoría, sin retirar dinero del cajón. Se guarda el costo vigente al vender. Los tickets anteriores a la actualización usan el costo disponible al migrar.
- [Conciliación](http://localhost:4200/#conciliacion) compara los cobros menos las devoluciones por día y caja. **Importar reporte demo** carga los movimientos electrónicos. Cuando hay una venta de tarjeta de ejemplo elegible, el reporte simula un abono pendiente e indica el ticket. Marca el abono como recibido o deja la diferencia abierta. Captura el efectivo neto, excluyendo el fondo de caja, y guarda la revisión. El ejercicio excluye comisiones bancarias.

En devoluciones mixtas, la demo aplica primero el saldo en efectivo y después tarjeta, transferencia y NFC hasta cubrir el reembolso. En cambios mixtos se reutiliza el importe acreditado y se cobra en efectivo cualquier diferencia a favor de la tienda. En Finanzas las devoluciones ajustan la venta original. En Conciliación cuentan en la fecha y caja de cada movimiento.

## Cobrario Wallet

1. Inicia `bun run start`. Abre [Cobrario Wallet](http://localhost:4203/) para explorar la cuenta pública de Valeria Torres, **55 1234 5678**, y pulsa **Usar PIN de ejemplo**. Para probar tu propia cuenta, entra en [Crear mi Wallet](http://localhost:4203/#registro) con un celular ficticio, elige otro PIN de seis dígitos y escribe tu nombre. Solo se pide el nombre en el primer registro.
2. En [Punto de venta](http://localhost:4200/#vender), agrega un producto y escanea el QR personal con un lector 2D. También puedes abrir **Cobrario Wallet** para buscar por celular, activar la cámara o subir una captura. En Tauri puedes leer el QR desde el celular tras pulsar **Vincular con PC**. Al cobrar, **Asignar por celular** busca el número en Wallet. El PIN se introduce únicamente en el dispositivo del comprador.
3. La caja indica **Wallet vinculada**. Confirma el pago. En Wallet aparecerá el ticket en unos segundos. Pulsa el ticket para obtener el PDF a tu nombre o presentar el QR de cambios y devoluciones en la caja de origen. Los tickets ilustrativos de Valeria solo sirven para explorar.
4. Repite la compra en **Sucursal Norte** con el mismo número. Wallet reúne ambas compras. La caja recibe una referencia de entrega diferente por vinculación. Las devoluciones y los cambios conservan la ruta de entrega de la venta original. Si falla el envío, la caja guarda una copia pendiente y reintenta sin duplicar el ticket.
5. Para invitar al comprador, abre **Configuración → Cobrario Wallet** o **Punto de venta → Cobrario Wallet → Crear Cobrario Wallet**. El QR abre Wallet en el navegador del comprador. Cada comercio puede mostrar o imprimir el mismo QR muchas veces.

En Chrome abre **Cuenta → Instalar Cobrario Wallet** desde localhost o HTTPS. En Android conectado a la Mac ejecuta `adb reverse tcp:4203 tcp:4203` y abre [localhost:4203](http://localhost:4203/) desde el teléfono. Al desconectar el cable se pierde ese enlace. La dirección HTTP de la red local indicada por Bun permite probar la versión web. La PWA guarda la última sesión, el QR y los tickets en ese navegador. Al cerrar sesión se borra la copia local y se cierran las otras pestañas del mismo perfil.

**Alcance de la demo.** El proceso local de Bun en el puerto 4203 simula cuentas, entrega y consultas compartidas. Guarda los datos ficticios en `.tools/wallet-demo.json`, fuera de Git. Usa una red de confianza y datos de prueba. El PIN forma parte de la simulación. No hay verificación real de propiedad del número, recuperación de cuenta, SMS, notificaciones push ni un servicio de producción. La PWA consulta la demo mientras está visible. Puntos y garantías son ejemplos. Los datos operativos de las cajas permanecen separados.

Los catálogos iniciales parten de [20 artículos](mobile/assets/catalog.json) con ilustraciones locales. La primera ejecución crea Sucursal Centro y Sucursal Norte con dos cajas por sucursal. La primera caja está abierta y la segunda cerrada. La fecha del historial se fija al primer inicio para que los tickets sigan siendo los mismos al recargar.

## Venta exprés desde el teléfono

1. Abre las [etiquetas de prueba](public/codigos.html) en otra pantalla o imprímelas. En el celular, entra en **Vender → Venta exprés** y permite usar la cámara.
2. Centra una etiqueta por vez. El último producto aparece arriba del ticket. Para varias unidades del mismo artículo, usa **+**. También puedes retirar el código del visor y volver a presentarlo después de 1,3 segundos. Usa **−** o la papelera para corregir cantidades.
3. Prueba con **Refresco Cola** y **Leche entera**. Pulsa **Cobrar** con el total de $48.50, elige $50 en efectivo y confirma. El cambio será de $1.50. El stock se descuenta al confirmar y se abre el siguiente ticket.
4. **Crear** permite dar de alta un código desconocido. **Catálogo** ofrece búsqueda y selección manual, también sin permiso de cámara. Puedes alternar entre ambos modos sin perder los artículos.

## Usar el celular como lector de la caja

1. Conecta ambos equipos a la misma red local. El teléfono puede usar Wi-Fi y la computadora puede estar por cable. No necesitas USB. Usa una red que permita comunicación entre equipos.
2. En **Cobrario de escritorio** (Tauri), abre una caja y entra en **Punto de venta → Vincular celular**. Si hay varias interfaces de red, selecciona la dirección de la red del teléfono. Permite el acceso a la red local de Cobrario si lo solicita el sistema.
3. En el teléfono, abre **Cobrario → Vincular con PC** desde Resumen o Vender y apunta al QR con la cámara de Cobrario. Este método funciona aunque la cámara del sistema indique que no encuentra una app para abrir el código. El QR es de un solo uso y caduca en dos minutos. Comprueba el nombre de la sucursal y la caja antes de leer productos.
4. Escanea un producto. El teléfono muestra el nombre, la cantidad en el ticket y el total confirmado por la caja. **Sumar otra unidad** repite la lectura. Cobra en la computadora. Si se pierde la conexión, revisa el ticket antes de repetir una lectura.
5. Para terminar, toca **Desconectar** en el teléfono o **Celular conectado → Desconectar celular** en la computadora. Cambiar de caja o salir de Punto de venta en el escritorio también corta el enlace.

La app de escritorio abre una conexión TLS local temporal para un solo teléfono. El QR contiene la dirección de la caja, la huella del certificado temporal y una clave de un solo uso. No compartas el QR. El celular envía códigos, sin transmitir imágenes. La caja aplica su propio catálogo, precios y existencias. El ticket móvil permanece independiente. Este enlace requiere la aplicación de escritorio y no está disponible en la web abierta en un navegador.

## Registrar productos con la cámara

- En el teléfono, abre **Inventario → + Producto**. Toca el lector junto a **Código de barras** y centra una sola etiqueta. La lectura rellena el campo, conserva los ceros iniciales y deja los demás datos intactos. También funciona al editar. Prueba con la [etiqueta para un alta](public/alta.html).
- En la aplicación de escritorio, abre **Inventario → Nuevo producto → Escanear con celular**. En el celular toca **Vincular con PC** y escanea la etiqueta. Puedes volver a escanear antes de guardar. El enlace de inventario se cierra al salir del formulario.

## Corregir el ticket antes de cobrar

- **Web y escritorio**. Usa el signo menos para restar una unidad, la papelera para eliminar la línea o **Quitar varios** para marcar productos completos y retirarlos en una operación. Durante la selección se bloquean nuevas lecturas y el cobro.
- **Celular**. Desliza una línea a la izquierda para quitarla. **Quitar** permite seleccionar líneas completas o ajustar el número de unidades que quieres retirar. En Catálogo, abre primero el ticket usando el botón con el número de unidades.
- **Lector vinculado**. Pulsa **Quitar productos** para ver el ticket de la PC. Confirma las cantidades que quieres retirar. Si la PC modificó el ticket mientras decidías, vuelve a abrir la selección para ver los cambios. El stock se actualiza al cobrar.

## Entregar un ticket digital

Después de cobrar, pulsa **Ticket** en el aviso del celular o **Mostrar QR del ticket** en la computadora. También puedes abrir la venta en **Historial**. El comprador apunta la cámara normal de su teléfono y abre el enlace para descargar el PDF. No requiere Cobrario ni una cuenta. El PDF muestra sucursal, caja, fecha, estado, productos, cantidades, precios, total en MXN y forma de pago. En efectivo incluye importe recibido y cambio.

- **Android, iOS y Tauri**. El QR contiene un enlace HTTP temporal con una ruta aleatoria. Muestra un solo PDF en la red local durante tres minutos o hasta cerrar el QR. Mantén Cobrario abierto y espera a que el comprador termine de descargarlo. Si hay varias redes elige la dirección del Wi-Fi compartido. Usa una red de confianza con comunicación entre equipos. El enlace del PDF es independiente del QR cifrado de vinculación.
- **Web**. El visor genera el PDF en el navegador del comprador. Los datos de la copia están comprimidos en el fragmento del enlace. El PDF compartido por la caja omite nombre, número y referencia de Wallet. Quien conserve el QR puede volver a crear esa copia. La web ofrece descarga directa si el ticket es demasiado largo para el QR. En desarrollo, `bun run start` sirve los archivos estáticos del visor en una dirección privada de la Mac y comunica la dirección a la caja por el puerto local 4202. Reinicia el comando si cambia la red. Si la web se aloja en una URL pública, el QR utiliza esa URL y el comprador puede usar sus datos móviles.

## Privacidad y cobro opcional

La caja vende sin pedir datos. Usa **Quitar** para desvincular una Wallet y **Omitir** para descartar un número desconocido. La caja enmascara el número durante la captura y lo descarta tras la vinculación o al salir del cobro. Los datos de registro se introducen en Wallet. El comercio conserva las ventas, importes, movimientos y devoluciones. El historial admite búsquedas por ticket y producto. El CSV de ventas y las copias públicas de tickets omiten los datos personales.

Al cargar una instalación anterior, Cobrario retira el directorio local y los campos de identificación personal de las ventas de demostración guardadas. Conserva tickets, artículos, existencias e importes. Los perfiles locales antiguos no se convierten en cuentas Wallet. Los archivos exportados y los PDF descargados anteriormente permanecen intactos.

## Cartel para mostrador

- Web y escritorio. Entra en **Configuración → Cobrario Wallet → Imprimir QR**. Revisa la vista previa y elige **Imprimir cartel**.
- Android e iOS. Desde **Resumen** o **Vender**, toca el icono QR de Cobrario Wallet y luego **Imprimir o compartir cartel**.
- El cartel dirige al comprador a Wallet en el puerto 4203 de la Mac. Mantén la demo activa y utiliza el mismo Wi-Fi. Imprime un cartel nuevo si cambia la IP o si tenías un cartel nativo anterior. Los antiguos carteles de la caja web redirigen a Wallet mientras siga disponible la misma dirección del visor web.

## Cambios y devoluciones con el QR del comprobante

El QR de la pantalla de cobro sirve para descargar el PDF. El QR **Cambios y devoluciones** de la última página del PDF identifica la compra y sigue funcionando después de que expira la descarga. Los tickets antiguos se pueden volver a generar desde Historial para añadirlo.

1. Abre la caja en la sucursal y el equipo donde se registró la venta. El comprador puede mostrar el PDF en su teléfono.
2. En Flutter, usa **Historial → Devolver o cambiar con QR** o la cámara de **Venta exprés**. En la computadora, entra a **Devolución o cambio** en Punto de venta o Historial. Puedes usar una cámara, una imagen del QR o un lector 2D que envíe Enter. Si el celular ya está vinculado como lector, apunta al QR en Punto de venta y continúa la operación en la computadora. También se puede abrir una venta desde el historial con **Devolver o cambiar**.
3. Comprueba la compra y elige **Devolución** o **Cambio**. Selecciona **Todo** o **Por producto**. En la selección individual, marca las líneas y usa los botones de cantidad. Al volver a abrir una compra con devolución parcial, **Lo pendiente** selecciona solo las unidades disponibles.
4. Para un cambio, pulsa **Escanear producto nuevo**. Lee una o varias etiquetas con la cámara en móvil, el lector USB o el teléfono vinculado en escritorio. También puedes buscar por nombre. Ajusta cantidades, quita artículos y comprueba si toca cobrar, devolver o entregar sin diferencia. Al confirmar se genera un ticket relacionado, con su propio QR y el desglose correspondiente al cambio.
5. Para una devolución, comprueba el importe y confirma. La devolución se valora al precio original de cada unidad y se registra con su fecha y caja. Cobrario repone las unidades elegidas. En web y escritorio, si se pagó en efectivo se descuenta ese importe de la caja que procesa la devolución. El resumen de ventas y los productos más vendidos reflejan el neto en la fecha de la venta original. El dinero y los pagos son simulados.

En un cambio, el valor a favor se calcula al precio original y lo nuevo al precio vigente. Por ejemplo, un refresco de $20.00 por una leche de $28.50 deja $8.50 por cobrar. Por unas papas de $18.00 se devuelven $2.00. En efectivo la caja registra solo el efecto neto. Los productos nuevos se registran en la fecha del cambio. La selección se mantiene separada de una venta en curso.

El código solo contiene una referencia aleatoria que Cobrario compara con el historial local, sin datos del cliente ni importes. La copia descargada no cambia al devolver un artículo. Una nueva copia conserva la referencia y refleja la devolución. Conservar o fotografiar un código no autoriza un reembolso automático. Una vez devueltas todas las unidades, no se permite volver a confirmar esa compra. El prototipo no sincroniza historiales entre instalaciones.

## Prueba de caja con teclado o lector USB/Bluetooth

1. Entra a **Punto de venta** con F2. En móvil, abre **Vender → Catálogo** y selecciona el buscador.
2. Lee `7501000000012` dos veces. También puedes escribir el código y pulsar Enter después de cada lectura. El lector debe emular un teclado USB o Bluetooth y enviar Enter al final.
3. El ticket debe mostrar dos refrescos por $40.00. En web y escritorio, F4 abre el cobro. En móvil, pulsa **Cobrar**. Indica $50.00 en efectivo para obtener $10.00 de cambio.
4. Descarga el PDF y escanea su QR de devoluciones. Devuelve una unidad, verifica que el saldo sea $20.00 y vuelve a escanear. Solo quedará una unidad para devolver. Al confirmar, el stock debe volver al valor inicial.
5. En inventario, sube el stock de leche de 4 a 15. La alerta desaparece al superar su mínimo de 10. En web y escritorio también puedes transferir existencias a otra sucursal y registrar un cierre de caja.

## Alcance de la demostración sin Rust

- El resumen usa la fecha local. La semana empieza el lunes. Los productos destacados se ordenan por unidades vendidas. Se excluyen las ventas devueltas. La web compara días, semanas y meses hasta el día equivalente del periodo anterior.
- La web y el escritorio incluyen entradas, salidas, conteo físico, traspasos, archivo y recuperación de productos, entrega a Wallet, altas de cajas y sucursales, arqueo, historial, tickets virtuales y exportación CSV de inventario y ventas. El registro de movimientos se inicia con los cambios del usuario. El stock inicial ya incorpora el historial de muestra.
- En Flutter se puede vender, enviar tickets a Wallet, consultar tickets, cambiar y devolver productos, revisar el resumen y las alertas, crear y editar productos, contar existencias, consultar movimientos y seleccionar o abrir y cerrar las cajas de ejemplo. El menú Más reúne compras, gastos y conciliación. Las altas de sucursales y cajas se gestionan en web y escritorio.
- Los cambios se guardan localmente por origen en la web y Tauri, y en las preferencias de la aplicación Flutter. El ticket activo se conserva en memoria. Las ventas en pausa se guardan al cerrar y volver a abrir la app. La caja carece de sincronización de inventarios entre equipos, control de concurrencia, cuentas reales, cobro bancario y emisión fiscal. Wallet reúne las copias de los tickets vinculados en la demo local. Usa datos ficticios.
- **Configuración → Restablecer demo** reinicia la aplicación web o de escritorio actual. En móvil se restablece borrando los datos de la aplicación.

## Diseño

La interfaz usa DM Sans y los iconos [Lucide](public/lucide-license.txt). El azul identifica acciones y selección. Las alertas de stock se distinguen con texto, cantidad y color. Las guías de revisión utilizadas fueron [Unslop de Damir Sokolovsky (@heydamir)](https://github.com/heydamir/unslop) y [Unslop Anything de Erkam Yaman](https://github.com/erkamyaman/unslop-anything).

## Protección de credenciales

En una copia nueva y de confianza instala los controles de este repositorio desde la raíz. Revisa primero si ya tienes hooks propios. El instalador verifica la descarga para macOS o Linux y deja Gitleaks dentro de `.tools/`.

```sh
sh scripts/install-gitleaks.sh
git config --local core.hooksPath .githooks
python3 -B scripts/check-secrets.py history
python3 -B tests/secret-guard.py
```

El control de commit revisa el índice. El de push revisa cada referencia saliente, incluidos los mensajes y las versiones intermedias. Las pruebas crean repositorios temporales y usan valores ficticios. Mantén las credenciales en archivos privados ignorados y deja vacíos los valores sensibles de `.env.example`.

GitHub Actions ejecuta Gitleaks después de recibir cada push y en los pull requests. Las compilaciones corren en paralelo. El despliegue requiere que pasen Gitleaks y las pruebas de los dos perfiles. Los hooks se activan por copia de trabajo y pueden omitirse. Si una credencial llega al remoto, revócala y reemplázala. Borrarla en el siguiente commit conserva la versión anterior. Para investigar un aviso usa la regla, el archivo y la línea, sin publicar el valor. Las excepciones deben limitarse a valores de prueba verificados y sus rutas.
