# Crecimiento de Cobrario

1. Medir la portada con consentimiento. Separar cargas, sesiones por pestaña y clics por botón. Revisar hoy, 7 y 30 días en Superadmin → Web. Mantener la medición fuera del POS.
2. Facilitar el primer inventario en Caja conectada con sugerencias que confirmen los propios negocios. Esencial local funciona sin cuenta y conserva el inventario en el dispositivo.
3. Mantener Pro en $79 MXN y Plus en $149. Comparar cohortes nuevas de $79 y $99 solo después de habilitar cobros y tener una línea base. Si la retención y el costo son iguales, $99 necesita conservar 79/99 de la conversión inicial para empatar ingresos. Medir ingreso neto por visitante, reembolsos y renovaciones a 60 días. Los clics por sí solos no validan el precio.
4. Ensayar campañas en pruebas. Revisar la vista previa y la tarifa antes de publicar. En comercial exigir conciliación manual del comprobante. No mezclar descuentos con el experimento de precios.

## Criterio de precio

[Loyverse](https://loyverse.com/es/pricing) tiene un punto de venta gratuito con complementos de pago. [eleventa 6](https://eleventa.com/comprar) anuncia $149 MXN mensuales o $129 al mes al pagar el año completo. Las funciones y modalidades de pago difieren. Ambos precios de Cobrario quedarían por debajo de esa referencia de pago. Propongo conservar $79 mientras se aprende cuántos negocios se activan, cuánto cuesta darles servicio y qué proporción renueva. La disposición a pagar $99 sigue pendiente de validación.

## Diseño de la sección Web

Se conserva DM Sans, tinta #162039, azul #2352d6, azul claro #edf3ff, fondo #ffffff y bordes #e3e8f1 con las variables del tema. Una tira con el cupón y el importe reproduce la oferta pública. El orden de lectura en móvil sigue el de escritorio.

    Periodo                Vistas   Sesiones   Clics
    Botones ordenados por clics  |  barras relativas
    Plantillas                   |  oferta y confirmación
    Historial de campañas y canjes

La vista previa y la publicación son acciones separadas. Una sola oferta a la vez evita que dos cupones compitan por la misma posición en la portada.

## Uso y operación

- **Superadmin → Web** muestra las cargas de la portada, las sesiones estimadas y los clics por botón. Usa Actualizar para pedir un corte nuevo. Los intervalos incluyen el día actual en UTC. No se atribuye una compra a una persona. El historial de canjes se obtiene de los registros de membresías.
- **Esencial local** abre desde el acceso a App o desde la portada, en `/?local=1`. No requiere cuenta. Guarda inventario, costos, ventas y devoluciones completas en este navegador. Solo admite piezas y efectivo. El único anuncio es de Cobrario y se puede ocultar. El historial permanece en el equipo. En equipos compartidos, otras personas con el mismo perfil pueden abrirlo. Conviene descargar una copia después del cierre y guardarla en un lugar privado. La copia cifrada se restaura en un inventario vacío. Un cambio de equipo, borrar el sitio o perder el perfil puede causar pérdida de datos. No hay migración automática a una cuenta.
- **Nuevo producto → Buscar en el catálogo comunitario** permite consultar por nombre, presentación o código desde tres caracteres en Caja conectada. La búsqueda envía la consulta al servidor de Cobrario al pulsar Buscar. Comprueba la variante y el código del empaque antes de aceptar. Captura tú el precio, el costo y las existencias.
- **Campañas** ofrece Buen Fin (20%), Black Friday (25%) y Navidad (15%) para un mes de Pro. El botón de plantilla solo muestra el resumen. Publicar usa la tarifa del servidor y crea una oferta hasta el final del séptimo día UTC, incluido el actual. Cada plantilla se puede emitir una vez por día. Solo se admite una oferta activa y un canje por negocio y código. Al detenerla deja de aparecer en nuevas cargas. Las pestañas abiertas pueden requerir recarga.
- En pruebas se usa el cupón en la pantalla de membresía. En distribución la publicación requiere la [conciliación habilitada](backend/MEMBERSHIPS.md). El comprador entrega el código al responsable del cobro externo. Después de importar el comprobante, usa **Ventas de membresías → Conciliar pago** con el código. Un pago descontado queda fuera de tarifa hasta que se coteja. No se procesa dinero en esta función. El libro comercial registra fechas UTC sin hora. Se admite el día de publicación y el de retirada para respetar los comprobantes emitidos ese día. Al conciliar un reembolso conserva el mismo cupón.

## Seguridad y privacidad

El script se compila con Astro y la política CSP limita las conexiones externas de la portada a la ruta de medición. La solicitud de oferta pública se hace sin cookies. La medición solo arranca tras elegir Permitir. Se puede revocar desde el mismo control. Se respetan GPC y Do Not Track. El conteo excluye rechazos, bloqueadores y fallas de red. Las sesiones son estimaciones por pestaña y pueden reiniciarse al reiniciar el servicio. No equivalen a clientes únicos.

El puente limita origen, método, cabeceras, frecuencia, formato y tamaño del cuerpo (180 bytes). No reenvía credenciales del visitante. Genera identificadores aleatorios después del consentimiento, con 30 minutos de inactividad como límite. En SQLite se conserva el resumen SHA-256 de la sesión para contar vistas distintas. Los clics se suman por botón y día sin vincularlos a la sesión. La tabla de métricas se depura al arrancar y al recibir eventos, con una ventana de 30 días. Las copias del servidor siguen su propia rotación. La IP se usa temporalmente para limitar solicitudes. Revisa por separado qué conserva el proxy y su configuración de IP de confianza. No se envían etiquetas libres, búsquedas, URL de origen ni campos de formularios. Un cliente automatizado puede inflar las cifras públicas. Nunca se usan para autorizar pagos o privilegios.

El reporte y los cambios de campañas usan la sesión de plataforma con segundo factor. Publicar y detener deja auditoría. En el despliegue actualiza primero la API y después Admin, App y la portada con su CSP. No se necesita una cuenta de Google. No hay registros retroactivos.

Para revisar los límites del receptor, consulta las prácticas de [seguridad de APIs REST de OWASP](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html). El identificador de visita solo sirve para agrupar eventos. Ni los controles de origen ni el identificador demuestran que quien visita sea humano.

## Catálogo comunitario

La base comienza vacía. No se incorporan fuentes externas ni se recorren inventarios existentes. Solo las altas individuales aportadas voluntariamente se vinculan al catálogo. La migración conserva los nombres de los inventarios y no aplica decisiones previas. Esencial local no consulta el catálogo ni aporta artículos.

En Caja conectada, al registrar un producto individual por pieza, el usuario puede confirmar que es un artículo comercial de fábrica sin personalizar y autorizar el envío de su nombre, categoría y código. La casilla empieza desmarcada. Quedan fuera las importaciones por lote, los artículos a granel y los códigos internos generados por Cobrario, incluso si los escribe alguien a mano. El servidor verifica la longitud, el dígito de control y los prefijos restringidos del GTIN. Un código matemáticamente válido no demuestra el origen del artículo.

En las altas de Caja y Esencial local, escribe «Coca-Cola» en **Nombre** y «500 ml» en **Presentación**. Este segundo campo es opcional. Nombre y presentación admiten juntos hasta 150 caracteres, incluido el espacio que los separa. Presentación admite hasta 40. El contador avisa al acercarse al límite. Al salir de Nombre se separa una medida final inequívoca como «500ml». Comprueba manualmente los paquetes, modelos y descripciones libres. El inventario, los recibos y las copias siguen utilizando una sola etiqueta. Al reabrir una ficha, las presentaciones libres pueden volver a aparecer dentro de Nombre. Cambiar solo el precio conserva el texto original.

Cada negocio aporta como máximo una confirmación por GTIN, aunque tenga varias sucursales. Con dos negocios y coincidencia de nombre, presentación y categoría normalizados se publica la ficha. Si hay desacuerdo, queda oculta para revisión. Cambiar el código, nombre, categoría o unidad, archivar o borrar un producto retira su aporte.

### Moderación en Superadmin

1. Abre **Catálogo** con el segundo factor de plataforma. Consulta pendientes, discrepancias, publicados o rechazados. Busca por nombre o código dentro de cada filtro. La lista devuelve 20 códigos por página y hasta 20 propuestas por código.
2. Pulsa **Revisar** para comparar las propuestas. Elige una o corrige el nombre, presentación y categoría. El código de barras se conserva. Si el código es erróneo, rechaza la ficha con el motivo y registra el artículo con el código correcto en Caja.
3. Revisa el resultado antes de confirmar. Con un solo negocio, la aprobación queda pendiente hasta que coincida un segundo negocio. En una discrepancia entre varios negocios, la decisión manual resuelve la ficha compartida. Una variante nueva puede devolverla a revisión. Los rechazos bloquean la publicación automática hasta que se reconsidere la decisión.
4. Las decisiones se registran en la auditoría. Si cambian los aportes durante una revisión, vuelve a abrir la ficha actualizada. La vista previa comprueba los aportes vinculados y muestra cuántos nombres se corregirán al confirmar. Una edición concurrente invalida la versión revisada.

### Correcciones de nombres en los inventarios

Para corregir una errata, selecciona la propuesta que contiene el error y edita su nombre en **Revisar**. Antes de confirmar, compara el texto de origen, el resultado y el número de coincidencias. La decisión conserva la propuesta original para que una corrección del panel no cuente como un nuevo voto. Con una sola propuesta, el cambio espera a que se pueda publicar la ficha.

El servidor busca por GTIN en las aportaciones voluntarias y verifica producto, negocio, sucursal, código, nombre de origen, cantidad y unidad. Solo acepta cambios de formato o una errata pequeña en una palabra de la propuesta escogida. La comparación de medidas usa decimales exactos. Por ejemplo, «0,5 L» y «500 ml» identifican la misma cantidad, «600 ml» identifica otra. Se omiten los casos dudosos, como nombres sin medida explícita, cantidades ambiguas como «1,000 ml», paquetes con varias unidades, cambios de variante o nombres incompatibles. Una corrección puede cambiar la sugerencia compartida sin renombrar ningún producto del inventario.

Solo cambia el nombre de las fichas vinculadas que siguen intactas. La categoría comercial, códigos, precios, costos, existencias y ventas anteriores permanecen iguales. Cambiar manualmente el nombre, categoría o código retira el vínculo. Cada actualización avanza la versión y el registro de cambios de su sucursal. La app la recibe en la siguiente sincronización, que puede esperar a que termine una venta o edición. Si hay una sesión de Caja en red local, el servidor revalida la ficha al cerrarla. Rechazar la ficha detiene las correcciones futuras y conserva los cambios anteriores. Esencial local queda fuera de este flujo.

La consulta exige sesión y permiso de precios. Los resultados solo contienen nombre, código y categoría. Nunca incluyen identificadores del negocio, precio, costo o existencias. Al principio habrá pocas sugerencias y seguirá disponible el alta manual.

## Validación local sin tráfico externo

Compila Rust en release, los clientes con `bun --no-env-file scripts/release.ts --staging` y la portada desde marketing. Con Chrome instalado, ejecuta `node tests/website-local.cjs` y `bun --no-env-file tests/superadmin-e2e.ts`. Para comprobar el catálogo con tres negocios ficticios, compila también Rust en modo de desarrollo y ejecuta `POINT_BUILD=dist/staging/point/browser bun --no-env-file tests/community-web-e2e.ts`. Usa la suite Rust para verificar los canjes comerciales y el vencimiento de métricas.

## Flutter 0.3.9

En la pantalla de acceso elige **Abrir Esencial local sin cuenta**. Si tienes un acceso biométrico guardado, cambia primero al formulario de contraseña. El inventario empieza vacío. En **Nuevo producto** escribe el nombre y, si lo tienes, escanea el código. Captura precio, costo y existencias. En Caja toca + para agregar piezas, confirma el efectivo y revisa Historial. Al iniciar el ticket se oculta el anuncio de Pro.

El modo local no toma datos ni permisos de las cuentas conectadas. Guarda la información en almacenamiento privado, con una clave AES de Android Keystore en Android y protección completa de archivos en iOS. Quien tenga acceso al teléfono desbloqueado puede entrar a la caja local. Las copias automáticas del sistema excluyen este registro. Antes de desinstalar, guarda una copia cifrada fuera del teléfono. Conserva la contraseña por separado. La restauración exige un inventario vacío y valida la estructura, los totales y los códigos antes de guardar. El máximo por archivo en Flutter es de 8 MiB.

En un negocio conectado con permiso de precios, busca en el catálogo comunitario al dar de alta un producto. Si no hay coincidencias, sigue con el alta manual. Cada aporte necesita una confirmación voluntaria para ese artículo.

Para Android el canal staging usa el identificador independiente `com.point.point.staging`. No reemplaza instalaciones anteriores de `com.point.point` ni mueve sus operaciones pendientes. Los datos locales del navegador y del teléfono permanecen separados.

## Copias de Esencial local en Flutter y web

1. En caja termina el ticket. Usa **Copias locales → Guardar copia** en Flutter o **Descargar copia** en web.
2. Elige y confirma una contraseña única de al menos 12 caracteres. Guárdala en un gestor de contraseñas. Cobrario no la recibe ni puede recuperarla. Si la olvidas pero conservas la caja original, genera otra copia.
3. Transfiere el archivo `.cobrario` al equipo nuevo. Abre Esencial con un inventario vacío, elige **Restaurar copia**, selecciona el archivo y escribe la misma contraseña. Revisa el número de productos y ventas antes de confirmar. Se incluyen los costos y las devoluciones. Comprueba los datos en el destino antes de eliminar nada del origen.
4. Las versiones anteriores no pueden abrir este formato. Los archivos JSON antiguos siguen sin cifrar. Para migrarlos, restáuralos solo si conoces su origen y vuelve a exportarlos. Una copia nueva no modifica los archivos antiguos.

La protección se aplica al archivo exportado, sin sincronizarlo. El inventario activo sigue disponible para quien tenga acceso al teléfono desbloqueado o al perfil del navegador. El máximo de datos es 8 MiB y el navegador puede imponer una cuota menor.

El formato binario `CBRES001` usa una cabecera autenticada de 36 bytes con la versión ASCII, 16 bytes aleatorios de sal y 12 de IV. Le siguen los datos JSON UTF-8 cifrados con AES-256-GCM y una etiqueta de 16 bytes. La clave se deriva localmente con PBKDF2-HMAC-SHA256, 600 000 iteraciones y la contraseña exacta en UTF-8. La versión fija los parámetros. Las pruebas cruzadas usan datos ficticios y están en `tests/essential-backup.test.ts` y `mobile/test/essential_backup_test.dart`. Referencias de OWASP sobre [derivación](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) y [almacenamiento cifrado](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html).
