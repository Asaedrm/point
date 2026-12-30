# Cobrario · Camino a producción

El entorno de validación es staging. Solo se admiten negocios ficticios y pagos de prueba. El dominio actual es cobrario.com. Una prueba local, una respuesta aceptada por el proveedor y una entrega en un dispositivo son evidencias distintas.

## Candidato local del 30 de diciembre de 2026

Esta revisión introduce SQLite v11, [integraciones y recompra](INTEGRACIONES.md), [inventario y compras](INVENTARIO.md), [cobro y continuidad](COBRO.md), [mostrador y corte por denominación](MOSTRADOR.md), [fiado por sucursal](FIADO.md) optativo, conciliación manual de membresías desactivada por defecto, un identificador por apertura de caja y comprobación de importes en el servidor antes de guardar una conciliación. Requiere actualizar Caja, App, Wallet, Tauri y Flutter de forma coordinada con la API. Antes de promover el candidato, sigue el [procedimiento de migración y reversión](deploy/ci/README.md#actualizar-a-sqlite-v11). La evidencia de staging que aparece más abajo corresponde a revisiones anteriores.

| Orden | Objetivo | Condición para cerrar la etapa |
| --- | --- | --- |
| 1 | Alta y acceso | Brevo entrega al buzón controlado, se rechazan códigos vencidos y reusados. La app autenticadora opcional exige contraseña y código en cada nuevo inicio. Revocación probada. |
| 2 | Datos y aislamiento | Dos comercios con inventario, sucursal, dirección de prueba, operaciones e identificadores propios. Coordenadas solo con permiso. Aislamiento comprobado entre ambos y el operador de plataforma. |
| 3 | Tienda y caja | Publicar y ocultar productos, resolver subdominio por HTTPS, reservar últimas unidades sin sobreventa, cobrar al recoger y cotejar por escáner. Probar cancelación y reconexión. |
| 4 | Pagos | Virtual Point en México con aprobación, rechazo, cancelación y reembolso. Ninguna venta con resultado pendiente, importe distinto o referencia reutilizada. Verificar webhooks, conciliación, terminal física y credenciales por comercio antes de aceptar dinero. |
| 5 | Operación | Superadministración con identidad independiente, cupones acotados, soporte auditable y sin secretos. Entrega de notificaciones por plan en primer y segundo plano, baja y cambio de cuenta. |
| 6 | Seguridad y rendimiento | Revisar consultas parametrizadas, límites, sesiones, permisos, copias, restauración y monitorización. Medir con perfiles de CPU y pantalla diferentes. Validar accesibilidad y operación sin conexión. |
| 7 | Candidato | Instalar en staging remoto tras una copia verificada. Repetir HTTPS, WSS y pruebas de integraciones en el candidato. Detener la promoción ante fallos de integridad, identidad o aislamiento. |
| 8 | Distribución | Cuentas de Google Play y Apple, firma y APNs, declaraciones de privacidad, hardware y revisión de las tiendas. Separar dominios, base, claves y telemetría de producción. Piloto limitado y reversión ensayada. |

## Estado actual · Tienda personalizada en staging

**Decisión del 27 de diciembre de 2026 UTC**. El [informe de versión](INFORME-PLUS-STAGING.md) recoge resultados, capacidad, costos y límites. Se puede practicar con las cuentas ficticias. La venta de membresías y los cobros reales permanecen cerrados. El [manual de staging](deploy/staging/README.md) incluye las identidades, los accesos privados locales, las imágenes desplegadas y la reversión.

- La API y los clientes aplican la tienda pública exclusivamente con Plus vigente. [La Veracruzana](https://laveracruzana.cobrario.com/) vende para recogida. [Papel y Tinta](https://papelytinta.cobrario.com/) conserva su enlace en pausa y el pedido anterior. No se dio de alta ningún servicio adicional de DNS.
- Se probaron el editor, las estadísticas, el QR anterior, la moderación y la pausa al vencer Plus. El servidor validó sesión, identidad, aislamiento, las dos rutas HTTPS, WSS y 147 archivos de los clientes. Hubo una entrega real de Firebase a Chrome tras una primera prueba sin recepción. Se cancelaron los dos pedidos de prueba y se retiró el dispositivo.
- Mercado Pago Point virtual recuperó la misma orden en una sesión nueva del VPS. Un reenvío y una referencia repetida no crearon otro ticket. Tras esa venta de $16 ficticios quedaron 18 tickets entre los dos negocios. Se añadió persistencia de intentos y un receptor de eventos que sigue inactivo en el entorno remoto.
- La [carga aislada en el VPS](deploy/staging/CARGA-PLUS.md) y la [restauración en la Mac](deploy/staging/ops/README.md) pasaron. Se activaron las dos tareas periódicas. La copia que se verificó en la Mac es anterior al último ticket y al perfil personalizado.
- El siguiente corte de salida exige resolver los [pendientes de producción](#requisitos-para-abrir-producción). Las cuentas de publicación móvil son una de las dependencias.

## Condiciones operativas

Conservar la versión anterior hasta conciliar ventas, reservas, devoluciones y cupones. Antes de restaurar, suspender escrituras y guardar también el estado posterior. Probar migraciones en una copia privada. Nunca reemplazar la base activa con la de pruebas. Registrar responsable, versión, fecha, evidencia y resultado por superficie antes de abrir el piloto.

El procedimiento de empaquetado y reversión se encuentra en [staging](deploy/staging/README.md). Las pruebas integradas jamás deben enviar mensajes a los datos ficticios.

## Primer piloto del 27 de diciembre de 2026 · Evidencia histórica

Esta tabla describe la versión anterior a la restricción de tiendas para Plus. En particular, el ensayo inicial de Papel y Tinta se realizó cuando Esencial aún podía publicar. Para el estado vigente consultar el [informe actual](INFORME-PLUS-STAGING.md).

| Superficie | Evidencia obtenida | Límites observados |
| --- | --- | --- |
| Identidad | Brevo entregó en Recibidos un código solicitado desde el VPS. Chrome y Rust verificaron con correo simulado el alta, ubicación denegada y consentida, eliminación, TOTP, revocación y cierre. El VPS exige verificación. | Solo se permite el buzón autorizado. Los contactos de los negocios de prueba son ficticios. El superadministrador se creó por un canal privado y debe vincular su propio autenticador. |
| [Caja](https://caja.cobrario.com/) | Dos negocios y tres sucursales con 42 productos, dos cortes y 17 ventas al terminar. Lecturas de inventario por HTTPS, 24 por negocio, p95 de 105 y 103 ms redondeados. | Observaciones secuenciales en una red. Falta medir concurrencia sostenida con datos de mayor volumen. |
| [La Veracruzana](https://laveracruzana.cobrario.com/) | Plus, dos sucursales, 16 artículos publicados, 10 ventas. Un pedido adicional de azúcar reservó una unidad, rechazó un código ajeno y generó un solo ticket de $32 de efectivo ficticio. | Se comprobó el código y su cantidad mediante software. Falta validar cámara, lector óptico y etiquetas impresas en hardware. |
| [Papel y Tinta](https://papelytinta.cobrario.com/) | Esencial, 14 artículos publicados y 7 ventas. Un pedido adicional cambió las unidades disponibles de 59 a 58. Tras cancelar se recuperaron las 59. Ambos negocios conservan su pedido inicial listo para entrega. | Ambos alias tienen DNS y certificado individual. Las nuevas tiendas comparten enlace de Wallet hasta que se habilite su dominio. |
| Mercado Pago | Point México, vendedor ficticio y terminal virtual. Pruebas de proveedor para aprobación, saldo insuficiente, cancelación, acción requerida y reembolso simulado. En el VPS se acreditaron $42 por API y $20 desde Chrome, sin dinero real. La venta por navegador utilizó una orden, 27 consultas y un ticket. | La primera autorización tardó 48,38 s. Web y Flutter amplían la espera y conservan la orden en la pantalla de pago. Falta recuperación durable si se cierra la app. Las recogidas se pagan al entregar. |
| [Admin](https://admin.cobrario.com/) y [Wallet](https://wallet.cobrario.com/) | Instalabilidad de la PWA, pantalla sin conexión, operador independiente, directorio, dos casos, tres campañas y permisos verificados. Pruebas locales de diagnóstico, auditoría, notas, filtros, resolución, reapertura y canjes. Wallet funcionó con comprador de prueba, cookies y WSS. | Pendiente instalación real por sistema operativo. El alta por SMS en Wallet y las ventas de planes reales siguen deshabilitadas. |
| Notificaciones | Un pedido del VPS produjo una notificación real en Chrome efímero a los 4,789 segundos. Baja confirmada en la API y Firebase, cero dispositivos restantes. Esencial usó 1 de 300 avisos. Firebase validó mensajes web y Android. | Falta la recepción en Android físico e iOS. La autorización de Caja se vincula a la sesión y se reactiva al volver a entrar. |
| Rendimiento | Se comprobaron los 139 recursos de los tres clientes, los orígenes HTTPS y la portada. Cinco sitios de staging en Chrome entre 390 y 1280 px, incluidas tablets horizontal y vertical. Con 500 artículos la mediana de la interacción más lenta bajó de 352 a 112 ms en móvil simulado y de 272 a 72 ms en tablet simulada. | Son perfiles sintéticos. Con 20 productos la mediana de LCP subió 40 ms en teléfono y 24 ms en escritorio. Véanse los [datos completos](RENDIMIENTO-CAJA.md). |
| Recuperación y continuidad | Copia previa, ensayo sin red, conservación del volumen anterior y restauración aislada posterior. Integridad correcta, 17 ventas del piloto y cero sesiones o dispositivos push en el respaldo. La prueba de LAN con ocho solicitudes concurrentes confirmó dos tickets en total, stock final cero y cierre sin diferencia. | Ambas copias están en el mismo VPS. La validación local de reinicio forzado y la copia aislada no prueban recuperación tras perder por completo el servidor. |

## Requisitos para abrir producción

| Prioridad y responsable | Trabajo pendiente | Evidencia para permitir la salida |
| --- | --- | --- |
| P0 · Operaciones | Separar datos y credenciales de producción, guardar los secretos en un gestor con rotación, verificar la IP del proxy al cambiar la red, conectar alertas externas y automatizar la réplica cifrada fuera del VPS. | Restauración en un servidor limpio, acceso con TOTP y conciliación de tickets y stock. Medir la pérdida de datos y el tiempo de recuperación. Acordar umbrales antes de abrir. |
| P0 · Seguridad y soporte | Activar TOTP para el operador, acordar recuperación de autenticador perdido, verificar contactos históricos si se incorporan, definir retención de datos y revisión de consultas del operador. | Probar pérdida de teléfono, sesión revocada, caso entre negocios, rechazo de acceso cruzado, recuperación y registro de auditoría. Completar revisión independiente. |
| P0 · Pagos | Integrar autorización por comercio, credenciales separadas, terminal real, recepción efectiva de eventos firmados de la aplicación correcta, conciliación de intentos sin referencia y reembolsos en el sistema. Integrar la facturación y los derechos efectivos de las membresías. | Conciliar cada pago con un ticket y cada devolución con el proveedor, aun con cortes, reinicios y eventos tardíos. Autorizar explícitamente cualquier movimiento real. Hasta entonces mantener tarjeta de producción cerrada. |
| P0 · Producto y privacidad | Definir tratamiento de dirección, ubicación, inventario, soporte y notificaciones. Verificar dominio remitente, ampliar destinatarios de forma controlada y separar mensajes de seguridad y promociones. | Alta y recuperación de punta a punta con un buzón controlado por cada probador. Probar consentimiento, retiro y borrado. Rotar la credencial SMTP de pruebas antes del 27 de marzo de 2027. |
| P0 · Calidad | Probar hardware de gama baja, media y alta, red débil, segundo plano, consumo de batería, impresoras, lector, cámara, PDF con acentos y caracteres especiales, recuperación offline y sincronización. | Evidencia por plataforma, modelo y versión. Resolver diferencias de stock, duplicados, lentitud sostenida y fallos de autenticación antes del piloto real. |
| P0 · Distribución | Cuentas de Google Play y Apple Developer, identificadores definitivos, firma de cada plataforma, proyecto Firebase independiente, APNs y fichas de privacidad. | Instalación por los canales de prueba, actualización sin perder operaciones pendientes y avisos confirmados con la app abierta, en segundo plano y cerrada. |
| Antes de automatizar más tiendas · Infraestructura | Conseguir autorización DNS de mínimo alcance sin costo adicional. Ensayar emisión y renovación del certificado comodín y dimensionar conexiones públicas. Mantener los dos alias actuales mientras tanto. | Un comercio nuevo resuelve su propia tienda y recibe actualizaciones de stock. Un nombre desconocido no accede a información privada. |
| Lanzamiento · Responsable del producto | Abrir un piloto acotado tras cerrar los requisitos aplicables. | Revisar errores, reservas, tiempos de autorización y soporte. Suspender escrituras si hay pérdida de integridad o aislamiento. Aplicar el procedimiento de reversión documentado. |

## Alcance de seguridad y pruebas

La [revisión defensiva](SEGURIDAD-STAGING.md) recoge límites, hallazgos y trabajo pendiente. Los ensayos automatizados y las operaciones ficticias cubren recorridos definidos. La evidencia individual se conserva en [acceso](ACCESO.md), [soporte](admin/SOPORTE.md), [tiendas](deploy/staging/SHOPS.md), [avisos](NOTIFICACIONES.md) y [distribución](PRODUCCION.md).

## Candidato de instalación

| Plataforma | Artefacto local | Alcance |
| --- | --- | --- |
| Android | `mobile/build/app/outputs/flutter-apk/app-debug.apk` | ARM64 de depuración, API de staging y Firebase. SHA-256 `972c066f0ade46e3365f7d827fdde724bdb095fe0ab8fe69858725cfcf379317`. |
| macOS | `src-tauri/target/release/bundle/macos/Cobrario-Staging-macOS.zip` | Apple Silicon, firma local y verificación de la copia extraída. SHA-256 `db18c1376dbd5cc59f71b4cf08a4b6b8ceca6480b3a479eca1a4e558d2592296`. |
| iOS | `mobile/build/ios/iphonesimulator/Runner.app` | Solo simulador de Xcode, arm64 y x86_64. |
| Superadmin | [Cobrario Admin](https://admin.cobrario.com/) | PWA exclusiva del titular con [autenticador y códigos de recuperación](ACCESO.md#primer-ingreso-del-titular). El propietario consulta **Mi negocio** en [App](https://app.cobrario.com/). Los equipos que siguen en Caja conservan la [transición voluntaria](ACCESO.md#cambio-voluntario-de-caja-a-app). |

La compilación local de los tres clientes de distribución también pasó. El despliegue remoto conserva el perfil de staging. Los cambios de configuración de pruebas de Cargo solo afectan al perfil de test.

El primer piloto arrancó en iPad mini A17 Pro con iOS 26.5 y presentó una advertencia de UIKit sobre restauración de estado. El [informe de la versión Plus](INFORME-PLUS-STAGING.md) distingue las pruebas ejecutadas nuevamente de las que requieren hardware.
