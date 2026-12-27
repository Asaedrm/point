# Cobrario · Tienda personalizada en staging

**27 de diciembre de 2026 UTC · Decisión de salida**  
El piloto está disponible para practicar con los dos comercios ficticios. Se desplegaron la API y la web y se verificaron las rutas públicas y privadas. **Mantener cerrados el cobro real, la contratación comercial y el alta abierta de clientes.** Faltan controles de proveedores, operación y hardware además de las cuentas de Apple y Google Play.

[Resumen visual](outputs/Cobrario-staging.html) · [Camino a producción](ROAD-TO-PRODUCTION.md) · [Accesos y despliegue](deploy/staging/README.md) · [Uso de la tienda](deploy/staging/SHOPS.md) · [Contrato de API](deploy/staging/PLUS-API.md) · [Soporte](admin/SOPORTE.md) · [Seguridad](SEGURIDAD-STAGING.md) · [Recuperación](deploy/staging/ops/README.md)

## Entrar y probar

| Acceso | Qué comprobar |
|---|---|
| [Caja](https://caja.cobrario.com/) · [La Veracruzana](https://laveracruzana.cobrario.com/) | Plus de prueba vigente hasta el 27 de febrero de 2027 a las 06:09 UTC. Dos sucursales con 26 productos en total. En la principal hay 16 artículos disponibles en la tienda personalizada. Abrir la tienda en otra ventana para comparar disponibilidad. |
| [Caja](https://caja.cobrario.com/) · [Papel y Tinta](https://papelytinta.cobrario.com/) | Esencial. Una sucursal con 16 productos. El alias conserva la pausa y el catálogo queda vacío. El comerciante puede terminar su pedido anterior. |
| [Superadmin instalable](https://admin.cobrario.com/) | Iniciar sesión con el operador de plataforma. Consultar soporte, los dos casos precargados, campañas, tiendas, reservas y auditoría. Vincular un autenticador propio en Seguridad antes de usar datos reales. |
| [Wallet](https://wallet.cobrario.com/) | Compradora ficticia, historial, enlaces permanentes, estado de recogida y compatibilidad de QR. El alta por SMS está desactivada. |
| [Portada](https://cobrario.com/) · [Estado de la API](https://api.cobrario.com/readyz) | Propuesta comercial, precios, entrada a los clientes y estado del servicio. Los dominios públicos de las aplicaciones sirven staging. |

Las credenciales del operador, de los dos propietarios y de Wallet están en archivos locales privados dentro de `.tools/point-staging/hosted/`. Sus nombres y el recorrido de prueba se indican en la [guía de acceso](deploy/staging/README.md#acceso-al-piloto). Los códigos de barras de los pedidos listos se pueden abrir en el archivo local `pedidos.html` de la misma carpeta. No compartir la carpeta ni incluirla en un despliegue.

**Prueba corta**. Abre La Veracruzana, selecciona dos unidades, confirma el pedido y guarda el folio. En Caja pasa de Nuevo a En preparación y después a Listo. Comprueba que un código diferente y una cantidad parcial impiden la entrega. Escanea ambas unidades y confirma el efectivo ficticio, o cancela antes de entregar para conservar las existencias. En otra sesión abre Papel y Tinta y confirma la pausa. Conserva los planes y los nombres del piloto para repetir las verificaciones automáticas.

## Funcionalidad desplegada

- **Solo Plus** habilita tienda pública, catálogo y pedidos nuevos, incluidos los que lleguen mediante un enlace antiguo de Wallet. La suscripción sigue siendo por negocio. Esencial es gratis, Pro cuesta $79 y Plus $149 MXN mensuales. En staging se simulan los periodos y cupones. Subir a Plus es inmediato, renovar prolonga la vigencia y la baja respeta el periodo vigente.
- **Personalización por sucursal** en Caja y Flutter. Nombre normalizado y verificación de disponibilidad, identidad visual, color, logotipo, portada, descripción, horarios, contacto, ubicación pública opcional, vista previa, enlace y QR. La ubicación privada se captura con permiso o manualmente y nunca se publica por defecto. La [portada](https://cobrario.com/) y las pantallas de suscripción presentan el beneficio de Plus.
- **Continuidad**. El catálogo se pausa al vencer Plus. La gracia del alias dura 30 días. Después, el enlace dirige a Wallet para mostrar la pausa o permitir seguimiento. El nombre permanece reservado al propietario original. La reactivación conserva diseños, códigos, pedidos y stock. Los cambios manuales de nombre se espacian 30 días después del primero.
- **Recogida**. Wallet escucha cambios por WSS y actualiza con la página visible cada 30 segundos. El pedido nuevo aparta unidades en la web durante 15 minutos. Caja puede venderlas antes de que el comercio acepte. Al preparar se valida la existencia y se reserva también para las cajas conectadas. La entrega compara productos y cantidades, descuenta y genera un ticket en una transacción. Un turno LAN pausa la tienda hasta conciliar. La compra online se paga en efectivo al recoger. Point virtual se usa para ventas de mostrador.
- **Estadísticas**. Visitas, consultas de productos, pedidos, entregas, conversión y ventas en intervalos de 7, 30 o 90 días con comparación temporal y por sucursal. Los agregados diarios tienen una ventana de 180 días. Una visita no representa necesariamente a una persona distinta.
- **Administración**. PWA independiente para el operador, directorio y diagnóstico con motivo, casos, notas privadas, reapertura y auditoría. Incluye cupones con cotización y control de usos, moderación de tiendas, reservas y resumen de almacenamiento y actividad. Los indicadores de almacenamiento de perfiles no son telemetría de CPU del VPS.
- **Identidad y avisos**. Correo obligatorio por Brevo en el alta del negocio, autenticador opcional y revocación de sesiones. El VPS restringe los envíos al buzón autorizado. [Firebase](NOTIFICACIONES.md) admite 300, 3 000 y 12 000 avisos iniciales al mes por negocio en Esencial, Pro y Plus respectivamente. El cupo de pedidos internos en otros planes no abre la tienda al público. Pro añade stock bajo y Plus incorpora cortes y devoluciones. La invitación a mejorar de plan aparece en la interfaz.

### Arquitectura y dominios

Se reutilizan el servidor Rust con SQLite, la puerta de enlace Bun, el cliente Wallet, Caja, Admin, Flutter y Tauri. Se mantiene un servicio de API y un servicio web compartido. Cada alias apunta a un código estable de sucursal. Rust comprueba plan y acceso en cada operación. El código estable permite separar una futura verificación de propiedad de dominios externos de los productos, las reservas y el historial. Conectar un dominio externo exigirá verificar titularidad, unicidad, TLS, CORS y revocación antes de aceptar ese host. La función de dominios externos sigue fuera de esta entrega.

Los dos alias actuales tienen DNS y HTTPS individuales. El sistema reserva nombres nuevos y genera un enlace funcional de Wallet para otras sucursales Plus. **El comodín DNS y TLS sigue inactivo.** En el panel de esta cuenta, IONOS exige activar otra suscripción para usar su API y no se pudo confirmar una clave restringida al único TXT necesario. Se respetaron las condiciones de alcance limitado y costo adicional cero. No se tocó el dominio raíz, el correo ni la configuración de otras aplicaciones. [Portal de claves IONOS](https://developer.hosting.ionos.mx/keys) y [validación DNS-01 de Let's Encrypt](https://letsencrypt.org/docs/challenge-types/).

Se dejó un [procedimiento de activación y reversión](deploy/staging/wildcard/README.md) con prevalidación, emisión de ensayo, regla de baja prioridad en Traefik, exclusiones de servicios y renovación periódica. Siete pruebas aisladas cubrieron los controles y la reversión simulada. No se emitió un certificado comodín ni se ensayó su renovación con el proveedor. No imprimir una dirección hasta comprobarla en HTTPS. El QR debe usar la URL real devuelta por el servidor.

## Evidencia de pruebas

| Superficie | Resultado observado | Entorno |
|---|---|---|
| Rust, Bun y Flutter | 69 pruebas Rust y Clippy sin advertencias en el backend, 99 pruebas Bun, 154 pruebas Flutter y análisis estático satisfactorio. | Local, con bases de prueba. |
| Tauri y LAN | Tres pruebas estándar y ejecución explícita de las tres de integración de LAN, UI y lector. Dos intentos de una venta de $15 dieron un ticket. La compilación de escritorio mantiene una advertencia de obsolescencia en el lector Rust. | Mac con Dart, navegador y transporte de ventana de prueba. |
| Acceso y permisos | Alta, código de correo simulado, ubicación permitida y denegada, borrado, alta y baja de TOTP, desafío y revocación. Un primer registro de red indicó una petición abortada. La repetición completa se cerró limpia. En el primer piloto el VPS entregó un código real de Brevo al buzón de prueba. | Chrome aislado y evidencia del piloto remoto. |
| Tiendas y Superadmin | Estados Esencial, Pro y Plus, alias duplicado y reservado, cambio y lectura del QR anterior, gracia, baja, reactivación, publicación, imágenes, separación HTTP y WSS, estadísticas, suspensión, permisos y auditoría. Diagnóstico, nota privada, casos, filtros y cupones. | Rust y Chrome aislados. 25 capturas de editor y administración. |
| Pedido y lector | Dos unidades, rechazo de lectura ajena y parcial, una entrega de $210 y reserva liberada. En el primer piloto se completó una recogida de $32 y una cancelación. | Ensayo aislado por software y piloto remoto previo. |
| Clientes remotos | Se compararon 86 archivos de Caja, 41 de Wallet y 20 de Admin, CSP, portada y redirecciones. Funcionaron los dos alias, las cookies, la renovación móvil, revocación, acceso de plataforma, WSS y el cierre de la tienda Esencial. | Versión Plus publicada en Coolify. |
| Firebase | El primer aviso nuevo no se observó en el navegador. Se amplió la espera inicial y el margen para reintentos. En la segunda ejecución hubo un evento y un aviso visible en 1 167 ms, con una unidad de cupo. Se cancelaron los dos pedidos, se restauraron 34 unidades disponibles y se retiró el receptor temporal. | Chrome temporal, API remota y FCM reales. Android pasó validación del proveedor, queda pendiente la recepción física. |
| Respaldo | Integridad y relaciones correctas, 17 ventas, 42 productos, cuatro pedidos y cero sesiones o inscripciones push reactivadas. | Copia cifrada del VPS restaurada en una ruta temporal de la Mac, antes de los dos pedidos de avisos y la prueba nueva de Point. |

Se añadió un paso a la [integración continua](.github/workflows/point.yml) para probar los permisos Plus, el cambio de nombre, los enlaces anteriores, el aislamiento, la preparación de los dos negocios y los controles del comodín. También comprueba la sintaxis de los trabajos de operación. Las órdenes pasaron en esta Mac con servicios desechables. No se ejecutó un flujo remoto de GitHub ni un despliegue automático.

### Mercado Pago México

Se usaron el vendedor de pruebas y la terminal virtual. Ninguna prueba movió dinero real. Se observaron aprobación, rechazo, cancelación, acción requerida y reembolso simulado en el proveedor. El primer piloto registró tickets de $42 por API y $20 en Chrome. En la nueva prueba aislada de $24 se reiniciaron Rust y la puerta de enlace con la orden en curso, se recuperó la referencia y se obtuvo una sola venta.

En [la prueba nueva del VPS](deploy/staging/test-sales-pilot.ts), el primer chequeo detectó dos aguas ya reservadas y se detuvo antes de llamar a la terminal. Se corrigió la comparación entre stock físico y disponible. Tras cerrar sesión y volver a entrar, el servidor recuperó la orden original, rechazó otro carrito y consumió la referencia una vez. El recorrido de $16 ficticios tardó 4 653 ms. Quedaron 52 unidades físicas, dos reservadas y 50 disponibles. Al cierre de esta comprobación el piloto acumulaba **18 ventas** entre los dos negocios.

El intento se registra de forma durable antes de solicitar el cobro. Un resultado incierto sin identificador durante más de cinco minutos requiere conciliación. El [receptor de eventos](scripts/point-webhook.ts) comprueba firma, antigüedad, modo de prueba y orden local y vuelve a consultar al proveedor. Se probó con transporte simulado. El panel autorizado mostraba otro receptor y la aplicación consultada no coincidía con la del vendedor de prueba. Se conservó esa configuración. Falta una entrega firmada real al VPS con la clave de la aplicación correcta. [Notificaciones de Point](https://www.mercadopago.com.mx/developers/es/docs/mp-point/notifications) y [SDK oficial](https://github.com/mercadopago/sdk-nodejs/blob/master/docs/webhooks.md).

## Costos y capacidad

### Mediciones

El VPS compartido reportó 4 vCPU, 7 648 MiB de RAM y 239 GiB de almacenamiento con unos 215 GiB libres. El contenedor de API tiene límites de 1,5 CPU y 768 MiB. La web comparte 0,75 CPU y 256 MiB entre la portada y los clientes. Se mantuvieron los servicios actuales. **No se contrató capacidad adicional ni un servicio por tienda.**

En un contenedor aislado de ese VPS se completaron **40 960 lecturas mixtas y 125 consultas administrativas sin errores**, además de 1 000 ventas separadas a 748 tickets/s. Con 10 000 sucursales almacenadas, 50 productos en cada una y 16 solicitudes simultáneas se midieron 1 320 respuestas/s, p95 de tienda de 1,916 ms y p95 de Caja de 67,439 ms. La consulta administrativa tuvo p95 de 74,127 ms. Las ráfagas excluyen internet, TLS, la puerta de enlace, imágenes y navegadores conectados de forma sostenida. En HTTPS remoto se midieron 24 lecturas de inventario por negocio, con p95 de 109,83 y 99,89 ms. Ver [método, resultados por tamaño y limitaciones](deploy/staging/CARGA-PLUS.md).

### Proyección mensual

Estimación de planificación por **sucursal publicada**. El precio de Plus se cobra por negocio aunque tenga varias sucursales. El cálculo supone 300 visitas mensuales de 90 segundos por tienda, 0,5 MB transferidos y seis solicitudes públicas de API por visita, mes de 30 días y un pico equivalente a diez veces el promedio. El tráfico no incluye Caja, archivos históricos ni respaldos. Se redondea hacia arriba la concurrencia del pico. Cambiar la duración de la visita o tener lanzamientos simultáneos cambia sensiblemente el resultado.

Como referencia de costo mensual en México, los precios de lista consultados para VPS L+ y XL+ son $430 y $810 MXN, con alta de $200 por servidor. Se usan como comparación de capacidad, sin atribuirlos a la factura del VPS contratado. [IONOS México](https://www.ionos.mx/servidores/vps).

| Tiendas | Visitas/mes | GB/mes | API/s pico | Conexiones pico | Referencia de cómputo y disco | MXN/mes | MXN por tienda |
|---:|---:|---:|---:|---:|---|---:|---:|
| 100 | 30 000 | 15 | 0,69 | 11 | 4 vCPU · 8 GB · 240 GB | 430 | 4,30 |
| 500 | 150 000 | 75 | 3,47 | 53 | 4 vCPU · 8 GB · 240 GB | 430 | 0,86 |
| 1 000 | 300 000 | 150 | 6,94 | 105 | 4 vCPU · 8 GB · 240 GB | 430 | 0,43 |
| 5 000 | 1 500 000 | 750 | 34,72 | 521 | 8 vCPU · 16 GB · 480 GB, tras ampliar tiempo real | 810 | 0,162 |
| 10 000 | 3 000 000 | 1 500 | 69,44 | 1 042 | Dos equipos de 8 vCPU · 16 GB · 480 GB, con rediseño | 1 620 | 0,162 |

La columna de costo reparte el servidor completo entre las sucursales y excluye personal, altas, correo, comisiones, dominios, copias externas, almacenamiento de objetos, redundancia adicional e impuestos aplicables. Para las dos últimas filas son presupuestos orientativos sujetos a pruebas posteriores al cambio de arquitectura. La reducción del costo medio no demuestra margen comercial. La referencia de cómputo supone capacidad disponible para Cobrario y no descuenta las otras cargas del VPS compartido.

### Proyección de almacenamiento

La columna base es el tamaño real del archivo SQLite consolidado en la prueba local. Se agregan como supuestos 152 KiB por perfil con logo y portada al máximo tras base64, nueve pedidos por tienda al mes a 4 KiB cada uno y 179 días adicionales de agregados a 1 KiB por día. El archivo medido ya incluye un día. Se muestran unidades decimales y una reserva de espacio para la base y 31 instantáneas completas del mismo tamaño. Esta aproximación no cuenta WAL, páginas libres, ventas de mostrador, imágenes de catálogo adicionales, documentos ni datos de otras aplicaciones.

| Tiendas | Base medida MB | Perfiles estimados MB | Base al año GB | Con 31 copias GB |
|---:|---:|---:|---:|---:|
| 100 | 2,04 | 15,56 | 0,080 | 2,57 |
| 500 | 7,56 | 77,82 | 0,398 | 12,74 |
| 1 000 | 14,46 | 155,65 | 0,796 | 25,46 |
| 5 000 | 71,66 | 778,24 | 3,978 | 127,30 |
| 10 000 | 143,68 | 1 556,48 | 7,957 | 254,62 |

A 10 000 sucursales la proyección de copias por sí sola ya excede el espacio libre actual. Separar los medios y las copias de la base operativa, aplicar retención verificable y medir el tamaño real cada semana. Mantener los agregados por sucursal y la versión de perfil para evitar reenviar imágenes en cada actualización.

### Cuándo ampliar

1. **Antes de 1 000 tiendas**, ejecutar una prueba sostenida con TLS, imágenes, WSS, ventas y actualizaciones simultáneas sobre una copia. El límite actual de tiempo real es de 160 clientes públicos entre Wallet y tiendas, 48 por código y 256 conexiones totales. Con los supuestos anteriores, 160 se alcanzarían cerca de 1 536 tiendas si Wallet no usara plazas. Una campaña o una sesión más larga puede anticiparlo. El límite público global HTTP es 18 000 peticiones por minuto y también hay cupos por IP, tienda y negocio.
2. **Umbrales propuestos para intervenir**. Revisar a partir de 112 conexiones públicas o 34 por sucursal, 70 % de CPU o memoria sostenida, p95 de Caja por encima de 250 ms en la misma red, o una frecuencia de 429 y 5xx que supere el 1 % durante cinco minutos. Vigilar la cola de escritura, reconexiones y espacio libre. Son criterios de planificación. Las tareas ya instaladas comprueban disponibilidad, memoria, disco y antigüedad de copia.
3. **Antes de 5 000**, probar una capa de eventos escalable con límites y estados compartidos, reparto justo por negocio y reconexión gradual. Mantener Caja en un circuito privado y proteger el escritor. El cambio de tamaño del VPS por sí solo deja intacto el límite de conexiones.
4. **Antes de 10 000**, evaluar separación de lecturas, métricas precalculadas, mensajería compartida y una base transaccional apta para varios nodos si la cola o la recuperación lo exigen. No montar el mismo archivo SQLite en dos servidores escritores. Simular caída, restauración y reconciliación de cobros antes de distribuir tráfico.

## Rendimiento y uso en pantallas pequeñas

La primera [prueba del catálogo](deploy/staging/shops-browser.cjs) abrió La Veracruzana en Chrome a 320, 390, 820, 1 180 y 1 366 px. En una visita por ancho, LCP fue de 1 580, 1 136, 1 276, 1 364 y 1 240 ms respectivamente, con CLS 0 y sin desbordamiento horizontal. Se verificó la ausencia de botones de compra y del diseño comercial en Papel y Tinta a 320 y 820 px. En pruebas locales se revisaron cinco anchos en Wallet con ambos temas y diez en marketing.

En [nueve recorridos adicionales de Chrome](deploy/staging/shop-cart-browser.cjs) se limitó la red y el procesador. Cada visita buscó café, abrió los detalles, añadió y aumentó unidades, comprobó la revisión de dos artículos, cerró el diálogo y vació el carrito. Se bloqueó explícitamente el envío de pedidos. Estas visitas y consultas de productos se cuentan en las estadísticas del piloto.

| Perfil de laboratorio | Ancho | Red descendente y latencia | CPU ralentizada | Mediana LCP | Mediana del evento más lento | CLS máximo |
|---|---:|---|---:|---:|---:|---:|
| Teléfono | 360 px | 4 Mbps · 120 ms | 4× | 2 148 ms | 96 ms | 0 |
| Tablet vertical, modo oscuro | 820 px | 10 Mbps · 55 ms | 2× | 1 364 ms | 72 ms | 0 |
| Escritorio | 1 366 px | 30 Mbps · 25 ms | 1× | 1 068 ms | 72 ms | 0 |

Tres recorridos por perfil. El evento más lento individual alcanzó 216 ms en una visita del teléfono. La medición usa Event Timing del navegador con umbral de 16 ms. No estima el INP de usuarios reales ni el percentil 75 de campo. El emulador de Android también estaba abierto al medir. Chrome de escritorio con límites artificiales no reproduce el consumo de batería, la presión de memoria o la cámara de un teléfono económico. Los [resultados de Caja con 500 productos](RENDIMIENTO-CAJA.md) corresponden a otra prueba.

El control posterior de la API comprobó en el VPS los intervalos de 7, 30 y 90 días, el periodo comparativo y las dos sucursales de La Veracruzana. Con la versión de diseño vigente, tanto el origen de Wallet como el alias recibieron el catálogo sin reenviar la personalización. Papel y Tinta no devolvió productos, perfil, versión pública ni datos de recogida.

## Aplicaciones instaladas y acceso por interfaz

**Web**. El [recorrido de clientes](deploy/staging/verify-clients.cjs) abrió los tres sitios de staging en sesiones temporales de Chrome. Se verificaron las cuatro cuentas guardadas en esta Mac. En Superadmin se revisaron los casos y los dos comercios, ambas tiendas, las secciones de reservas e historial y un canje de campaña. En Caja se abrió el editor de los dos planes, se confirmó la comparación de sucursales en Plus y la invitación a mejorar en Esencial. Los dos negocios pudieron abrir su pedido anterior. En Wallet se abrió la cuenta de la compradora. El servidor confirmó los cuatro cierres de sesión. La prueba no editó campañas ni creó ventas.

**Android**. Se instaló el APK arm64 de depuración en un dispositivo virtual Medium Phone con Android API 37. El arranque inicial presentó retrasos de decenas de segundos, falta de resolución DNS mientras se habilitaba la red y una pantalla de reintento. La aplicación recuperó las opciones de alta, verificación y recuperación después de reintentar. Un intento con teclado automatizado falló y la reproducción con texto sintético mostró que el teclado alteraba caracteres. La comprobación posterior usó instrumentación de prueba independiente, sin cambiar el APK. Tras validar la entrada de ejemplo en los tres campos, la interfaz de Papel y Tinta abrió la caja autenticada y confirmó la salida. Por separado, la API móvil devolvió 200 al iniciar, leer el perfil y salir, y 401 al reutilizar la sesión revocada. Medir el arranque en una compilación optimizada sobre hardware antes de publicar.

**iPad**. Xcode instaló el cliente de simulador en un iPad mini A17 Pro temporal con iOS 26.5. La primera instancia se detuvo durante la instalación bajo carga concurrente. La segunda, ejecutada por separado, abrió el formulario de staging, registro, verificación de correo y recuperación. Se comprobó que el proceso permanecía activo tras 30 segundos y se retiró la instancia temporal. Aquí se validó arranque y presentación. La sesión autenticada de iOS y los sensores reales requieren una prueba adicional.

**Escritorio**. Se generó y verificó el ZIP de Apple Silicon con firma local y el destino de staging. La [tabla de artefactos](ROAD-TO-PRODUCTION.md#candidato-de-instalación) contiene las rutas y huellas verificadas. La notarización y las pruebas en equipos Windows y Linux quedan pendientes.

## Salida por etapas

| Orden | Qué debe ocurrir antes de abrir | Criterio de aceptación |
|---|---|---|
| 1 · Identidad | Vincular el TOTP personal del operador, custodiar llaves privadas, definir el procedimiento ante pérdida del teléfono y autenticar el dominio de envío. | Alta y recuperación completas en el servidor final con correo entregado a usuarios autorizados, revocación y recuperación del operador verificadas. Renovar SMTP antes del 27 de marzo de 2027. |
| 2 · Pagos | Vincular cada vendedor con su autorización y terminal, registrar el webhook de la aplicación correcta y conciliar reembolsos, eventos tardíos y pagos inciertos. Integrar derechos y facturación reales de membresías. | Cada acreditación tiene un ticket, cada reverso tiene un ajuste conciliado y ningún reintento duplica dinero. El servidor de distribución mantiene deshabilitados los periodos simulados. |
| 3 · Dominios | Resolver la autorización de DNS sin incluir permisos generales o cargos adicionales. Hasta entonces usar los dos alias actuales y Wallet. | Una tercera sucursal nueva obtiene HTTPS automático, conserva el QR antiguo y pasa las pruebas de renovación y reversión sin afectar los hosts de servicio. |
| 4 · Operación | Separar los dominios y datos del piloto, proporcionar un destino externo para alertas y copias automáticas y custodiar por separado los secretos y el material de recuperación. | Restaurar en un servidor limpio, medir pérdida y tiempo, conciliar cambios tras la última copia y verificar lectores, escrituras, métricas y alertas en una prueba sostenida. |
| 5 · Privacidad y soporte | Fijar retención, borrado, atención de clientes sin sesión, control de consultas del operador, umbrales de atención y revisión de dependencias. | Revisión independiente, simulacro de cuenta bloqueada y trazabilidad de cada consulta. El soporte no debe solicitar contraseñas ni datos de pago por chat. |
| 6 · Hardware | Validar cámara, etiquetas físicas, lector, impresora, PDF con acentos, biometría, selección de imágenes, compartir QR, reconexión y pérdida del equipo anfitrión. | Matriz de dispositivos reales de distintas gamas y tablets. Medir memoria, consumo y fluidez. Recibir avisos en Android en primer plano, segundo plano y con app cerrada. |
| 7 · Publicación | Identificadores finales, cuentas de Apple y Google Play, firma, perfiles de distribución, APNs, Firebase de producción y fichas de privacidad. | Instalación y actualización desde canales de prueba, preservación de pendientes y notificaciones físicas confirmadas. Ampliar el piloto solo al cerrar los bloqueos aplicables. |

Las tareas instaladas comprueban la salud cada cinco minutos y generan una copia cifrada diaria a las 04:10 UTC. El diario es local y la transferencia a esta Mac fue puntual. La próxima ejecución programada y la restauración completa tras la pérdida del VPS requieren seguimiento. La [guía de operación](deploy/staging/ops/README.md) especifica dónde encontrar las evidencias y las condiciones de recuperación.
