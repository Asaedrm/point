# Cobrario · Plan de separación de Admin, App y Wallet

> Esta propuesta describe el punto de partida y el orden previsto de los cambios. Consulta la [guía vigente de acceso](ACCESO.md) y los [canales de soporte](admin/SOPORTE.md#guías-de-ayuda-y-seguimiento) antes de seguir las rutas de este documento.

**Estado** · [Publicado en staging](INFORME-PORTALES-STAGING.md). Los pasos descritos a continuación son el plan original. La incorporación de terminales físicas se realiza por separado.

**Objetivo** · Solo el titular de Cobrario entra en Admin. Cada comercio opera su negocio completo en App. Cada comprador gestiona su Wallet. Ambos pueden recibir ayuda sin salir de su portal y el titular contesta desde una bandeja única.

## 1. Qué verá cada persona

| Portal | Quién entra | Inicio y funciones | Límite |
| --- | --- | --- | --- |
| `admin.cobrario.com` | Exclusivamente el titular de Cobrario | Resumen global, membresías, tiendas, actividad, Wallet, soporte, cupones, auditoría y seguridad | Ninguna cuenta de comercio, empleado, especialista o comprador entra aquí. |
| `app.cobrario.com` | Dueño de un comercio | Caja, productos, inventario, compras, devoluciones, clientes, reportes, sucursales, personal, tienda en línea, pedidos, plan, seguridad y ayuda | Solo su negocio. Conserva los límites de su plan y puede aplicar un cupón, sin administrar campañas. |
| `app.cobrario.com` | Cajero y demás personal | Abre directamente Caja. Muestra solo las operaciones permitidas y «Pedir ayuda» | Sus sucursales y permisos actuales. Puede consultar sus propios casos de soporte. |
| `wallet.cobrario.com` | Comprador | QR personal, comprobantes, garantías, beneficios, canjes, cuenta, seguridad y «Ayuda y mis casos» | Solo su cuenta y sus conversaciones. Comprar en una tienda no concede acceso al negocio. |

Si alguien también compra, entra en Wallet con su identidad de comprador. No unir cuentas automáticamente por teléfono o correo. En la portada pública dejar **Entrar a mi negocio** y **Abrir Wallet**. Retirar el enlace público a Admin. Mantener las tiendas públicas, sus direcciones, la consulta de comprobantes por QR y `api.cobrario.com`.

**Ejemplo de atención** · Una cajera reporta desde App que no puede cerrar el turno. Una compradora escribe desde Wallet porque no encuentra un comprobante. El titular ve dos casos en Admin, distingue el origen y contesta cada uno. La cajera y el dueño de su negocio ven la primera conversación. Solo la compradora ve la segunda en Wallet.

## 2. Qué hay que conservar

La revisión del repositorio identifica cuatro dependencias que determinan el orden.

- El [Admin conectado](admin/src/owner.ts) comparte inicio de sesión y funciones con dueños de comercios. Antes de cerrarlo hay que llevar a App la vista de sucursales, comparativas, seguridad y soporte. Conservar las aprobaciones de propietario que ya existen en Caja.
- [Caja](src/app/app.ts) abre la ayuda en Admin. La [API de acceso](scripts/rust-bridge.ts) agrupa las solicitudes de soporte con operaciones privilegiadas. Hay que separar las acciones de quien pide ayuda de las de quien atiende.
- Los [casos actuales](backend/src/support.sql) pertenecen a un negocio y una sucursal. [Wallet](backend/src/wallet.rs) tiene cuentas y sesiones propias. Mantener los folios e historiales actuales y añadir casos de comprador independientes.
- El [servidor web de pruebas](deploy/staging/web.ts) aún no registra App. La [sincronización de Caja](src/app/pos-sync.ts) guarda operaciones en el navegador. El almacenamiento, los permisos y la aplicación instalada dependen del origen. Una redirección inmediata podría dejar ventas pendientes en el dominio antiguo. [Guía de aplicaciones web con varios orígenes](https://web.dev/articles/multi-origin-pwas).

## 3. Orden de implementación

### Etapa 0 · Preparar una vuelta atrás

1. Registrar versiones realmente desplegadas, configuración de acceso, dominios, certificados y rutas. Comprobar DNS y HTTPS de App antes de anunciarla. Probar la restauración de una copia de SQLite en un entorno aislado.
2. Medir accesos correctos, errores, sincronizaciones, ventas, devoluciones, inventario, pedidos, casos y totales del panel. Preparar dos negocios con sucursales, un empleado por negocio, dos compradores y una cuenta de plataforma de prueba.
3. Preparar controles independientes para activar App por comercio, soporte de Wallet y cambio de enlaces. Preparar también una versión de recuperación de Admin que siga siendo exclusiva del titular.

**Para avanzar** · Reproducir una venta sin conexión, sincronizarla una sola vez, abrir un caso y confirmar los mismos saldos e historiales al restaurar la copia de prueba.

### Etapa 1 · Separar los permisos en el servidor

- Validar la identidad interna exacta de `POINT_SUPER_ADMIN`. Configurar y probar el segundo factor y la recuperación del titular antes de exigirlos. Proteger también la entrada web de Admin con una verificación previa reservada al titular. Si falta la configuración, denegar el acceso.
- Separar las sesiones de plataforma, negocio y Wallet en la API compartida. Usar cookies distintas, restringidas al servidor que las emite, y comprobar el tipo de sesión, la identidad y el recurso en cada operación. Aplicar lo mismo al iniciar sesión, renovar, recuperar, cerrar y conectar en tiempo real. [Autorización de OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html) y [gestión de sesiones](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html).
- Mantener una política coherente en [HTTP](scripts/rust-bridge.ts), [WebSocket](scripts/live.ts) y Rust. Una cabecera de origen, un enlace directo o una aplicación móvil jamás conceden privilegios. Al revocar una sesión, cerrar también sus conexiones activas. [Seguridad de WebSocket](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html).
- Reservar desde el servidor resumen global, moderación, cupones, diagnóstico y atención general al titular. Revisar los permisos alternativos de [especialistas](backend/src/support.rs) y [cupones](backend/src/membership.rs). Reasignar los casos abiertos conservando su auditoría. Mantener las cuentas operativas fuera de las estadísticas.
- Publicar primero una API compatible con las versiones actuales. Durante la transición limitar el acceso anterior del comercio a sus funciones propias. Activar el cierre completo de Admin en la etapa 5.

**Para avanzar** · Un dueño de tienda puede seguir operando. Solo el titular con segundo factor obtiene datos globales, incluso mediante solicitudes directas a la API.

### Etapa 2 · Reunir la operación del comercio en App

1. Reutilizar Caja como aplicación principal, con una sola navegación e instalación. Integrar **Mi negocio**, **Sucursales**, **Seguridad** y **Ayuda**. Conservar ventas, cortes, reportes y comparaciones por plan. Abrir ayuda sin perder el carrito.
2. Incorporar App a [orígenes de pruebas](deploy/staging/origins.ts), [configuración del cliente](src/wallet-origins.ts), servidor web, DNS y enrutamiento HTTPS. Clasificarla solo como comercio. Conservar el dominio anterior en paralelo. Revisar inicio con proveedores externos, cámara, notificaciones y enlaces desde móvil y escritorio.
3. Adaptar la ayuda contextual y F1. Usar los casos existentes para crear, listar, leer y responder. El dueño ve los de su negocio. Para el personal, añadir control por autor y sucursal antes de habilitar el envío. Conservar los casos históricos sin autor verificable en la vista del dueño.

**Para avanzar** · Un comercio piloto completa un turno, consulta sucursales, administra productos, atiende un pedido y recibe una respuesta de soporte sin abrir Admin. Un cajero conserva sus restricciones.

### Etapa 3 · Conectar Wallet con la misma bandeja

- En Wallet distinguir **Comprobantes de compra** de **Casos de soporte**. Crear casos y mensajes vinculados a la cuenta autenticada. Conservar el dominio, las llaves de acceso, los QR y las [rutas de tiendas](wallet/src/bootstrap.ts). El catálogo público no da acceso a conversaciones.
- Para ambos portales ofrecer «Pedir ayuda», tema, descripción, folio, estado, respuestas, resolución y reapertura. Mostrar confirmación solo al guardar en el servidor. Reintentar sin duplicar. Si falla el acceso, ofrecer una vía de recuperación con verificación y límites de envío, sin revelar el historial.
- En Admin mostrar **Todos · Comercios · Wallet**, prioridad, antigüedad y pendientes de respuesta. Al responder, identificar el canal y enviar la respuesta solo al hilo correspondiente. Avisar en el portal de origen. Las notas internas quedan fuera de las respuestas y notificaciones.
- No copiar comprobantes completos, contraseñas, códigos, tarjetas ni ubicación a los casos. Si se vincula una operación, verificar que pertenezca al solicitante. Definir conservación y eliminación de mensajes antes de usar datos reales.

**Para avanzar** · Crear dos casos desde cuentas diferentes, contestar ambos en Admin y reabrir uno. Verificar que cambiar el folio no permite leer, responder ni descubrir casos ajenos.

### Etapa 4 · Completar el panel privado

Conservar el [resumen de plataforma](admin/SOPORTE.md), la administración de tiendas y los cupones. Añadir por etapas las cifras que faltan, con periodo y última actualización visibles.

| Indicador | Criterio de aceptación |
| --- | --- |
| Membresías, sucursales y tiendas | Un negocio con varias sucursales cuenta una sola vez por plan. Las tiendas activas se distinguen de las configuradas. |
| Actividad comercial | Conciliar visitas y pedidos. Mostrar ventas netas sincronizadas de los comercios separadas de los ingresos de Cobrario. Identificar datos simulados y dejar sin cifra la facturación no conectada. |
| Wallet y soporte | Contar cuentas reales y actividad agregada. Separar casos abiertos, pendientes y tiempo de primera respuesta por canal. Excluir notas internas. |
| Mapa de concentración | Mantener apagada la recopilación. Conservar la autorización voluntaria por sucursal, los rangos por estado y el mínimo de cinco negocios distintos si se aprueba su activación tras la revisión de privacidad. |

**Para avanzar** · Conciliar los totales con datos de prueba conocidos y comprobar que la versión conectada no carga la demostración.

### Etapa 5 · Cambiar los accesos por grupos

1. Probar primero en staging, luego con una sucursal piloto y después con grupos de comercios. Mantener cada terminal en un solo dominio operativo. Evitar que dos pestañas de dominios distintos cobren en la misma terminal durante el cambio.
2. Por equipo, terminar carritos, sincronizar pendientes, cerrar y conciliar turnos locales compartidos y verificar ventas, efectivo e inventario. Si está desconectado o tiene operaciones pendientes, conservar la instalación anterior y aplazar su cambio.
3. Iniciar sesión en App, validar la sucursal, reinstalar el acceso web si corresponde y solicitar de nuevo los permisos necesarios. Comprobar las notificaciones antes de retirar la suscripción antigua. Nunca copiar credenciales en enlaces ni borrar datos locales pendientes.
4. Avisar del nuevo destino antes del cierre. Cuando todos los comercios tengan sus funciones disponibles en App, cambiar la [portada](marketing/src/pages/index.astro), planes, guías y accesos de ayuda. Cerrar Admin a terceros, retirar permisos de alias antiguos, invalidar sesiones administrativas anteriores y comprobar el acceso del titular. Este cierre puede hacerse aunque algún equipo siga sincronizando en Caja.
5. Mantener `caja.cobrario.com` para sincronización y recuperación de equipos rezagados. Conservar el visor de `#ticket/` para QR impresos. Cuando sea seguro, redirigir temporalmente la entrada normal a App. El navegador debe distinguir el enlace de comprobante antes de redirigir. Probar también `#registro`, `#tienda/` y seguimiento de pedidos.

## 4. Decisión de salida y reversión

| Prueba obligatoria | Bloquea el siguiente grupo si ocurre |
| --- | --- |
| Titular, dueño, empleado, antiguo especialista y comprador desde el mismo navegador, con sesiones vigentes y revocadas | Acceso a Admin o a datos ajenos, cruce de cookies, avisos o notas privadas, o pérdida de acceso del titular. |
| Venta en línea y sin conexión, reintento, devolución, corte, stock y turno compartido | Una operación perdida o duplicada, diferencias de saldo o una cola que ya no puede sincronizar. |
| App y Wallet en navegador e instalación web, Caja de escritorio y móvil, tiendas públicas y enlaces antiguos | Fallo de un recorrido crítico, de un QR ya emitido o del acceso al historial. |
| Casos anteriores y nuevos de ambos canales | Pérdida de mensajes, doble envío, respuesta al destinatario equivocado o incapacidad de contestar. |

Ampliar las [pruebas existentes](package.json) de acceso, soporte conectado, Wallet, tiempo real e inventario y las [verificaciones de staging](deploy/staging/README.md). Comparar errores y sincronización con la referencia inicial durante un ciclo completo de apertura y cierre antes de ampliar el piloto.

**Registro por grupo** · Anotar equipos previstos, migrados y aplazados, operaciones pendientes por origen, diferencias de caja y stock, intentos de acceso indebido aceptados y casos sin respuesta entregada en la prueba. Exigir cero diferencias atribuibles al cambio, cero accesos indebidos y entrega correcta de todas las respuestas de prueba. Cada equipo aplazado debe conservar una vía comprobada de sincronización.

**Si falla una etapa**, detener nuevas migraciones y revertir el componente afectado. Mantener disponibles ambos dominios para sincronizar lo ya cobrado. Si falla el aislamiento, cerrar de inmediato la ruta afectada y revocar las sesiones comprometidas. Conservar Admin exclusivo y la API compatible con ambos historiales. Si se detienen altas de casos, mantener lectura y atención de los ya recibidos. No restaurar una copia antigua sobre ventas o mensajes posteriores.

**Cierre** · Retirar la operación anterior solo tras conciliar todas las terminales conocidas, comprobar el canal para equipos que reaparezcan y conservar compatibilidad con los QR publicados. Documentar versiones, resultados, incidencias y vuelta atrás ensayada antes de pasar a producción.
