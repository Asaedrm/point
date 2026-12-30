# Revisión defensiva de Cobrario en staging

**27 de diciembre de 2026 UTC.** El piloto usa negocios ficticios, suscripciones simuladas, una terminal virtual y destinatarios de prueba. Se revisaron el código, la configuración del piloto y los ensayos funcionales en entornos aislados. Esta revisión tiene alcance limitado. Quedan pendientes una auditoría independiente, la validación de dependencias de todas las plataformas y la aprobación operativa para manejar datos y dinero reales.

## Identidad, permisos y privacidad

| Área | Controles y límites | Evidencia |
| --- | --- | --- |
| Contraseñas y PIN | Argon2 con sal aleatoria y hasta dos trabajos de contraseña simultáneos. El servidor reserva el intento antes de verificarlo. El acceso del personal admite seis intentos por minuto y cuenta. Wallet limita por teléfono y de forma global. | [Acceso del personal](backend/src/auth.rs), [Wallet](backend/src/wallet.rs), [pruebas de acceso](backend/src/access_tests.rs) |
| Correo y TOTP | El alta web del negocio verifica el correo. Los códigos de seis cifras se vinculan a cuenta, producto, finalidad y contacto. Vencen a los diez minutos, con cinco intentos, un minuto entre envíos y cinco envíos por hora por contacto y cuenta. Brevo se restringe a buzones autorizados. El secreto TOTP se cifra con AES-256-GCM y clave independiente. Se rechaza reutilizar un intervalo. El alta o baja del factor revoca sesiones y dispositivos. | [Códigos](scripts/identity-codes.ts), [segundo factor](backend/src/security.rs), [ensayo en Chrome](tests/candidate-access.ts) |
| Sesiones | Las cookies web privadas de Admin y del comercio usan nombres independientes, HttpOnly, Secure, SameSite=Strict y vínculo de pestaña. Rust comprueba el portal y la cuenta en las solicitudes y en el canal en tiempo real. Las sesiones antiguas de comercio no sirven en Admin. | [Puente](scripts/rust-bridge.ts), [sesiones](backend/src/auth.rs), [WebSocket](backend/src/live.rs) |
| Consultas SQLite | Las rutas revisadas pasan los valores variables como parámetros. En el directorio se reutilizan fragmentos SQL fijos y se enlazan por separado la búsqueda y la posición. La revisión cubrió autenticación, inventario, negocios, cupones, soporte, tiendas y ventas. | [Base](backend/src/db.rs), [ventas](backend/src/sales.rs), [directorio](backend/src/shop_reports.rs), [membresías](backend/src/membership.rs) |
| Datos públicos | La ubicación privada exige consentimiento y coordenadas válidas y puede retirarse. El propietario escribe por separado la ubicación, el horario y el contacto que desea publicar. El catálogo excluye costos, datos de proveedor y códigos privados. El perfil público se oculta al cerrar la tienda. | [Perfil del negocio](backend/src/business.rs), [tienda](backend/src/shop_host.rs), [pruebas de tienda](backend/src/shop_tests.rs) |
| Avisos | Solo el propietario puede registrar una instalación mediante su sesión. Web y Android comparten el cupo UTC por negocio de 300, 3 000 o 12 000 entregas iniciales según el plan. Los reintentos se contabilizan una sola vez por evento y dispositivo. Se comprueba nuevamente el plan al procesar la cola. Se envían textos fijos sin datos del comprador. | [Avisos y evidencia](NOTIFICACIONES.md), [cola](backend/src/push.rs), [emisor](scripts/fcm.ts) |

## Tiendas y vigencia de Plus

**Solo Plus vigente permite catálogo público y pedidos nuevos en línea.** El servidor comprueba el derecho del negocio, la publicación y el estado de la sucursal. El encargado opera su sucursal. Solo el propietario modifica el diseño y la dirección y compara sucursales. Guardar el diseño antes de la primera publicación reserva el nombre sin abrir la tienda. En una tienda ya publicada los cambios guardados pueden quedar visibles de inmediato.

- La baja a Esencial y el cambio de Plus a Pro respetan la fecha de vencimiento contratada. La API distingue el plan actual de `nextPlan`. Tras el vencimiento, los 30 días de gracia protegen la dirección con el catálogo cerrado. Después se conserva el nombre para el mismo negocio y los enlaces antiguos permiten informar del cierre o seguir pedidos en Wallet. La reactivación de Plus conserva la configuración y está sujeta al estado de publicación, apertura y suspensión.
- Una pausa, un turno LAN activo o la suspensión por abuso impiden nuevos pedidos. Los anteriores mantienen su seguimiento. La reserva inicial de existencias dura 15 minutos. Al confirmar se revisa la disponibilidad. Para entregar se verifican los productos y cantidades escaneados. Una cancelación libera las unidades. El cambio de plan conserva inventario, ventas y pedidos. Véanse [pedidos](backend/src/market.rs) y [reservas](backend/src/shops.rs).
- El servidor normaliza nombres, protege los de servicios internos y evita duplicados. Conserva las direcciones anteriores vinculadas al mismo código de tienda y exige 30 días entre cambios manuales sucesivos. La caché de resolución conserva únicamente la correspondencia entre alias y código durante un máximo de 60 segundos. La autorización, el inventario y los pedidos se consultan por separado.
- Caja prepara logotipos y portadas en el dispositivo. El servidor vuelve a validar y recodificar los JPEG, con límites de 256 × 256 y 24 KiB para logotipo y 1 280 × 640 y 90 KiB para portada. El puente limita a dos trabajos de imagen simultáneos y a 15 solicitudes con imágenes por minuto y negocio. Véanse [preparación](src/app/shop-image.ts) y [validación del servidor](scripts/shop-gateway.ts).
- Las estadísticas de tienda agregan visitas y consultas de producto por día, sin identificador de visitante. Los informes de 7, 30 y 90 días comparan periodos y muestran hasta diez productos. Son indicadores de uso y pueden incluir visitas repetidas. No deben usarse como comprobante de cobro ni como conteo de personas únicas.

Las suscripciones y cupones se simulan en staging. El servidor calcula el plan, el importe y el canje. Una cotización no reserva el cupón. La activación vuelve a comprobar su vigencia y disponibilidad y permite repetir la misma solicitud sin otro canje. La distribución normal mantiene deshabilitados los planes simulados. Antes de abrir la venta de suscripciones hay que conectar y conciliar los derechos reales por negocio.

## HTTPS, aislamiento y tráfico

Hay dos alias de tienda con HTTPS individual. [La Veracruzana](https://laveracruzana.cobrario.com/) tiene Plus. [Papel y Tinta](https://papelytinta.cobrario.com/) sigue en Esencial con la tienda cerrada a nuevos pedidos. **El comodín DNS y TLS está desactivado.** Los demás negocios Plus con tienda publicada y abierta comparten el enlace de Wallet hasta que su dirección tenga cobertura verificada. Para habilitar el comodín hay que validar DNS, certificado y renovación, enrutamiento, nombres reservados y aislamiento de los servicios. Conservar DNS y TLS para los QR ya impresos. Véase la [guía de tiendas](deploy/staging/SHOPS.md).

El [perfil de staging](scripts/staging-profile.ts) carga los alias y la IP privada del proxy desde `/data/pilot/domains.json`. El valor de `proxy` es `10.0.4.3`. El [puente](scripts/shop-gateway.ts) acepta una sola IP válida en `X-Real-IP` cuando el par inmediato coincide con el proxy configurado. En los demás casos utiliza la IP de la conexión. Si cambia la red del contenedor, comprobar la dirección y verificar que el proxy sobrescribe la cabecera. Una configuración desactualizada puede agrupar clientes bajo la misma cuota.

La web usa CSP, HTTPS y WSS. El [puente HTTP](scripts/rust-bridge.ts) delimita las operaciones públicas por origen y comprueba que el código pertenece al alias. Un origen de tienda solo recibe el permiso CORS de contenido público, sin credenciales. El [canal en tiempo real](scripts/live.ts) separa las suscripciones públicas de las sesiones privadas. La API privada requiere identidad y permisos además de las restricciones de origen.

| Capa | Límites por minuto |
| --- | --- |
| Puente público | 360 solicitudes por IP, 18 000 globales y 1 500 por alias. Hasta 24 altas de pedido y 80 eventos estadísticos por IP. |
| Puente por código de tienda | 1 200 solicitudes, con topes de 120 pedidos y 400 eventos estadísticos. |
| Rust por negocio | Entre todas sus sucursales y alias, 2 400 lecturas, 120 altas de pedido, 1 200 eventos y 1 200 consultas de seguimiento en contadores independientes. |
| Puente privado | 3 600 solicitudes por IP. Las rutas de identidad y acceso comparten límites adicionales de 30 por IP y 600 globales. Se conservan los límites por cuenta. |

Estos límites son acumulativos y locales al proceso. El [servidor de staging](scripts/serve-staging.ts) restringe cuerpos a 256 KiB y resume por minuto las respuestas 429 y 5xx de las rutas del puente, sin registrar IP, URL, cuerpo ni credenciales. Las rutas de salud, WebSocket y webhook siguen circuitos distintos. Antes de escalar a varias réplicas hay que compartir los contadores y los desafíos de correo de forma atómica y alertar por saturación. Revisar el impacto de redes compartidas y de los límites globales sobre negocios independientes.

## Soporte y superadministración

En la [versión de portales en pruebas](ACCESO.md) solo la cuenta activa con el negocio, UUID interno y rol configurados para el titular puede entrar en Admin. Sin TOTP configurado, la sesión de diez minutos se limita a vincular el autenticador. La sesión completa exige contraseña y TOTP, dura una hora y excluye el acceso rápido. Las antiguas cuentas de especialistas configuradas permanecen reservadas. Verifica el rechazo del acceso cruzado antes de cada cambio de dominio.

Los ocho códigos de recuperación se muestran una vez y el servidor guarda únicamente sus resúmenes criptográficos. Usar uno con la contraseña permite configurar otro autenticador y revoca las sesiones. Los códigos anteriores dejan de servir al confirmar la sustitución o renovar el juego. El [respaldo del servidor](backend/README.md) excluye códigos y sesiones. Revisa el [ensayo del titular](tests/superadmin-e2e.ts) y los [pasos para recuperar el acceso](ACCESO.md#recuperar-o-renovar-el-acceso-del-titular).

1. El propietario ve los casos de su negocio. Los encargados y cajeros solo consultan sus propios casos de la sucursal asignada. En Wallet, cada comprador ve sus propias conversaciones. La API excluye las notas internas de ambos canales. Los envíos usan identificadores de reintento y control de versión. Se admiten 25 casos abiertos por negocio o cuenta de comprador, ocho envíos por minuto por solicitante y 40 operaciones por minuto para el titular.
2. El operador abre el diagnóstico con un motivo registrado. Puede revisar plan y vencimiento, bloqueos, estado de publicación, turno LAN, pedidos, inventario bajo, aprobaciones de prueba sin venta y eventos recientes. Esta consulta es de lectura y no permite tomar la identidad del propietario, modificar existencias o mover dinero.
3. En **Tiendas en línea**, el operador consulta el negocio propietario, la sucursal, el estado, los alias anteriores, el volumen de visitas y pedidos de 180 días y el espacio de los perfiles. Para suspender, reactivar, reservar o liberar un nombre exige un motivo de 8 a 200 caracteres. El historial muestra los últimos 30 cambios. Las reservas internas permanecen protegidas.
4. Las notas y conversaciones se incluyen en los respaldos. El filtro de texto tiene cobertura parcial. Evitar credenciales, códigos, identificadores de instalación, datos bancarios y datos personales. Definir retención y borrado, alertas por acceso anómalo y un canal de recuperación con verificación de titularidad para clientes sin acceso.

Véanse la [operación de soporte](admin/SOPORTE.md), los [controles de acceso](backend/src/support_tests.rs) y el [directorio y la auditoría](backend/src/shop_reports.rs).

## Mercado Pago Point

La terminal virtual de staging está limitada a La Veracruzana. La API normal de distribución mantiene cerradas las rutas de prueba. Los pedidos de tienda se pagan al recoger. Los ensayos de Point usan dinero simulado.

- Antes de contactar al proveedor, Rust reserva el intento por negocio, sucursal y usuario. Vincula el importe y la lista ordenada de artículos, cantidades y precios. La referencia se reutiliza en los reintentos. Solo una aprobación verificada para ese ticket puede consumirse una vez y dentro de cinco minutos.
- Al abrir el cobro, Caja consulta `GET /api/pos/terminal/pending`. Si el ticket coincide, recupera el intento y consulta la misma orden tras un reinicio. Si difiere, muestra las cantidades necesarias para reconstruirlo y bloquea la confirmación. Un resultado incierto no se convierte automáticamente en otro cobro. Si sigue sin existir identificador de proveedor después de cinco minutos, el reintento entra en conflicto y requiere conciliación.
- **El webhook de staging está desactivado por falta de clave.** Sin vendedor de prueba y clave válida, `POST /webhooks/point/staging` devuelve 404. La implementación comprueba la firma, una marca de tiempo dentro de cinco minutos, el identificador y el modo de prueba. Consulta al proveedor por una orden local conocida y registra el resultado para conciliación. El evento por sí solo no autoriza una venta ni determina su importe.
- En los ensayos locales se simularon el transporte y las respuestas del proveedor. Se verificaron rechazo de firma inválida, evento antiguo y modo real, consulta de la orden e idempotencia del intento. Falta una entrega firmada desde Mercado Pago al VPS. Para dinero real hacen falta credenciales separadas por comercio, conciliación de resultados inciertos entre usuarios y dispositivos y confirmación de reembolsos.

Véanse [terminal y recuperación](backend/src/terminal.rs), [adaptador de Point](scripts/mercado-pago.ts), [webhook](scripts/point-webhook.ts) y [prueba del webhook](tests/point-webhook.test.ts).

## Ensayos aislados y condiciones de salida

Desde la raíz, con las dependencias instaladas, los siguientes ensayos de Bun usan datos y transportes simulados. En esta revisión pasaron **20 pruebas y 266 aserciones** de estas seis suites.

```sh
bun --no-env-file test tests/fcm.test.ts tests/terminal.test.ts tests/point-webhook.test.ts tests/shop-gateway.test.ts tests/shop-studio.test.ts tests/shop-pickup.test.ts
```

Para repetir los ensayos de Rust y de Chrome con bases temporales, compilar los clientes en un directorio separado. Los dos recorridos de Chrome usan puertos de bucle local asignados al iniciar y cuentas ficticias. El segundo incluye la simulación del aviso de cobro pendiente sin crear cargos.

```sh
cargo test --locked --manifest-path backend/Cargo.toml
cargo build --release --locked --manifest-path backend/Cargo.toml
NG_BUILD_MAX_WORKERS=1 node_modules/.bin/ng build point --output-path dist/shop-check/point
NG_BUILD_MAX_WORKERS=1 node_modules/.bin/ng build admin --browser=admin/src/production.ts --output-path dist/shop-check/admin
bun --no-env-file tests/subscription-e2e.ts --shop-check
bun --no-env-file tests/subscription-e2e.ts --shop-check --studio
```

En Chrome se probaron el canje único, la baja al vencimiento, la exclusividad de Plus, el rechazo de una imagen inválida, la publicación, dos lecturas de QR antes y después del cambio de nombre, la reapertura, las estadísticas, la suspensión y la auditoría. Se verificaron vistas de 320, 390, 820 y 1 280 píxeles en temas claro y oscuro. Los mensajes de gracia y vencimiento se simularon en la interfaz. Las [pruebas de Rust](backend/src/shop_tests.rs) cubren la transición de periodos y la conservación de pedidos. La [prueba integrada de avisos](NOTIFICACIONES.md#repetición-aislada) usa servicios locales y se distingue de la recepción real en Chrome.

### Riesgos pendientes

- **Acceso y secretos.** Vincular el autenticador del titular, custodiar los códigos de recuperación y ensayar la pérdida simultánea del autenticador y los códigos. Mantener la comprobación doble de cuentas antiguas con correo y teléfono verificados hasta definir una migración con prueba de titularidad. La carpeta de trabajo en Documentos puede sincronizarse mediante iCloud. Trasladar las credenciales a un gestor de secretos, restringir el acceso, rotarlas antes de producción y guardar la clave TOTP separada del respaldo. Rotar la credencial SMTP de pruebas antes del 27 de marzo de 2027.
- **Capacidad.** Durante compilaciones simultáneas, varias altas locales devolvieron 503. Se optimizó el perfil de prueba de Argon2 y Blake2, conservando el costo de contraseña, los límites y el tiempo de petición. Medir capacidad sostenida y recuperación bajo saturación con tráfico legítimo en infraestructura aislada. Mantener alertas de 429 y 503.
- **Continuidad.** Los contenedores conservan límites de recursos, raíz de solo lectura, capacidades eliminadas y montaje privado. Se restauró una copia aislada con integridad correcta y sin sesiones de personal o Wallet, dispositivos ni trabajos de envío. Aún se requieren copias cifradas fuera del VPS y simulacros periódicos de recuperación completa. Véanse [Compose de API](deploy/staging/compose.yaml), [Compose web](deploy/staging/compose-web.yaml) y [respaldo y reversión](deploy/staging/README.md).
- **Dependencias y dispositivos.** Un análisis anterior de 77 paquetes con `bun audit --prod` no notificó vulnerabilidades conocidas en esa ejecución. Repetirlo sobre la versión final y revisar Rust, Flutter, Gradle, Swift y el sistema base. Revisar la advertencia de rustls del lector Tauri. Validar lectores físicos, firma y notificaciones en los dispositivos de destino antes de la distribución.

La decisión de salida se documenta en el [plan de producción](ROAD-TO-PRODUCTION.md).
