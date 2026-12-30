# Cobrario · Separación de portales en staging

[Acceso y segundo factor](ACCESO.md) · [Uso del soporte](admin/SOPORTE.md) · [Plan de migración](PLAN-SEPARACION-PORTALES-COBRARIO.md)

## Despliegue del 29 de diciembre de 2026 UTC

La separación de portales se publicó con la API `point-staging:6260929a623f` y la web `point-web-staging:10fd9dc7d458`. La [actualización posterior de Admin](deploy/staging/README.md) registra las imágenes vigentes y el respaldo previo al reporte de membresías. Solo se modificó staging. Durante el arranque de la API de separación hubo una respuesta HTTP 503. Tras activar App, el monitor de los siete destinos terminó correctamente y el temporizador quedó activo.

**[App](https://app.cobrario.com/) ya es la entrada de negocios.** En IONOS se añadió únicamente el registro A de `app` hacia `66.179.241.24` con TTL de 300 segundos. Coolify dirige HTTPS al puerto interno 8080. Se validó el certificado de Let’s Encrypt y el manifiesto que consulta Caja. La portada y los planes envían al negocio a App. [Caja](https://caja.cobrario.com/) sigue disponible para los equipos anteriores y los comprobantes ya emitidos.

| Comprobación | Resultado |
| --- | --- |
| Migración de la copia aislada en el servidor | Arranque correcto antes de aplicar el cambio en la base activa. Se conservó el respaldo cifrado `pilot-20261229T215855Z.cms`. |
| Base de staging al terminar | Integridad correcta, cero referencias inválidas. Se conservaron 124 ventas con $3,377.50 netos, 71 productos, 7 sucursales, 2 cuentas de Wallet, 3 casos con 8 mensajes y 7 pedidos. Son conteos de tablas que incluyen cuentas de prueba y de operación. El mapa tiene cero autorizaciones registradas. |
| Publicación web | 88 archivos de App y sus 88 copias en Caja, 43 de Wallet y 21 de Admin idénticos a la compilación. Portada, enlaces, redirecciones, políticas de contenido y manifiestos comprobados. |
| Accesos de staging | La API devolvió 403 al intentar entrar en Admin con un comercio y al consultar el resumen durante el alta del autenticador. Se validaron sesiones, cierre, revocación, WebSocket y renovación móvil. |
| Chrome contra staging | Se probó el cambio de Caja a App en un perfil desechable. El servidor confirmó el cierre de la sesión. App solicitó un acceso nuevo y Caja mostró la vía de recuperación. Se abrieron las bandejas de los dos comercios y de Wallet sin entrar en conversaciones. Se comprobaron los pedidos previos, las diferencias de plan y los dos dominios de tienda. La prueba de Admin se detuvo antes de configurar el autenticador del titular. |
| Entorno aislado | 89 pruebas de Rust y 121 de Bun aprobadas. En navegador se verificaron panel, segundo factor, recuperación, gráficas, proveedores simulados y casos de ambos canales con respuestas y reapertura. |

**Seguimiento del piloto** · En la actualización de Admin se comprobó el acceso a las cinco secciones desde una sesión ya autenticada del titular, sin modificar su segundo factor. No se migraron terminales físicas. Queda comprobar por terminal los pendientes, avisos y permisos durante un ciclo de apertura y cierre. No se ha activado la recopilación para el mapa ni se ha emitido una opinión legal sobre su uso.

## Recorridos

| Cuenta | Entrada | Cómo comprobarla |
| --- | --- | --- |
| Titular | [Admin](https://admin.cobrario.com/) | Configurar el autenticador en el primer acceso, conservar los ocho códigos de recuperación y entrar con un código nuevo. Comprobar Resumen, Tiendas en línea, Soporte, Cupones y Seguridad. |
| Propietario | [App](https://app.cobrario.com/) | Abrir Mi negocio y cotejar las sucursales. Entrar a Ayuda y soporte con F1 sin perder el carrito. |
| Personal | Portal del negocio | Probar un caso propio en su sucursal y confirmar que no aparece el de otro empleado. |
| Comprador | [Wallet](https://wallet.cobrario.com/) | Abrir Ayuda y mis casos. Enviar una consulta, leer la respuesta y reabrirla. Los comprobantes de venta siguen en su propia sección. |

**Alcance de las métricas** · Las ventas netas descuentan devoluciones de las ventas sincronizadas de los últimos 30 días UTC y excluyen las cuentas de operación. Las cuentas y comprobantes de Wallet son acumulados y excluyen la cuenta demo. Los canjes muestran 30 días. Los casos pendientes se cuentan sin límite de fecha. La primera respuesta media incluye casos creados en el periodo y contestados públicamente. No se muestran como ingresos los importes simulados de membresías. El mapa sigue sin recopilar ubicación.

**Controles de acceso** · El formulario de identificación de Admin es público. La API valida el titular antes de crear una sesión administrativa y verifica su alcance en cada operación. Una sesión de alta o recuperación no accede a datos del panel. Los antiguos agentes quedan excluidos. El cambio no otorga acceso general a los comercios ni altera los permisos de los dispositivos de Caja. Los permisos de la aplicación instalada, QR y notificaciones se comprueban por equipo.

## Controles y retorno

- En el perfil privado de staging, `appTenants` opcional limita los nuevos inicios de sesión en App al grupo indicado. Omitirlo permite todos los comercios. Un arreglo vacío detiene nuevas entradas en App. Caja conserva la sincronización de equipos anteriores. `pauseWalletCases: true` pausa las altas de casos de Wallet sin cortar la atención de los anteriores. Los cambios del perfil requieren reiniciar la API.
- Para volver temporalmente a los enlaces de Caja, usar la variable web `POINT_APP_PENDING=1` y reiniciar solo la web. En el despliegue actual se retiró esa variable. Antes de retirarla verificar el registro A de App, el certificado de HTTPS, el host web en el puerto 8080 y el manifiesto de migración desde Caja. Después verificar todos los archivos y los dos accesos comerciales.
- Mantener una sola terminal activa por equipo. La marca de cambio se limita al perfil del navegador. Para volver, cerrar y sincronizar primero en App. No borrar el almacenamiento ni desinstalar la versión anterior mientras haya movimientos pendientes.
- Si falla el acceso a App, volver a los enlaces de Caja y mantener la API y la bandeja compatibles. Si falla la separación, cerrar el acceso al servicio afectado y reparar sobre la versión aislada. Evitar volver al Admin compartido. Una recuperación de datos exige conservar y conciliar las operaciones posteriores. La copia saneada descarta sesiones y códigos de recuperación. Conservar la clave del autenticador confirmada y regenerar códigos desde Seguridad después de una restauración.
- Reservar las pruebas de altas, ventas y respuestas para bases temporales o cuentas de prueba designadas. En staging no se cambia el autenticador del titular. El registro de ese dispositivo y su respaldo los completa el titular.

## Pruebas reproducibles

Desde la raíz del proyecto, ejecutar en un entorno de desarrollo con las dependencias instaladas.

```sh
cargo test --locked --manifest-path backend/Cargo.toml
cargo build --release --locked --manifest-path backend/Cargo.toml
bun --no-env-file test tests
bun --no-env-file scripts/test-release.ts
bun --no-env-file scripts/release.ts --staging
bun --no-env-file tests/superadmin-e2e.ts
(cd marketing && npm run build && node check.mjs)
```

Los ensayos de navegador con datos desechables verifican recuperación de acceso, navegación, aislamiento, ayuda de App y Wallet, asignación, notas, avisos y reapertura. Las pruebas de transición con respuestas simuladas están en [portal-interfaces.cjs](tests/portal-interfaces.cjs). El [ensayo remoto](deploy/staging/ops/rehearse-portals.sh) usa una copia sin sesiones y un contenedor sin red.

Las comprobaciones remotas usan las cuentas privadas del piloto en sesiones nuevas y no vuelcan cookies ni formularios. Solo durante una reversión de los enlaces a Caja, pasar `POINT_APP_PENDING=1` a los verificadores de web y clientes.

```sh
bun --no-env-file deploy/staging/verify.ts --pilot
bun --no-env-file deploy/staging/verify-pilot.ts --domains
bun --no-env-file deploy/staging/verify-web.ts --pilot
node deploy/staging/verify-clients.cjs --pilot
```
