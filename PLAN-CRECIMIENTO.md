# Crecimiento de Cobrario

1. Medir la portada con consentimiento. Separar cargas, sesiones por pestaña y clics por botón. Revisar hoy, 7 y 30 días en Superadmin → Web. Mantener la medición fuera del POS.
2. Facilitar el primer inventario. Ofrecer el catálogo abierto en todos los planes y separar los datos comerciales del catálogo descargable. Probar Esencial local como entrada opcional sin cuenta. Mantener las cuentas conectadas actuales y sus datos.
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
- **Nuevo producto → Buscar en el catálogo mexicano** permite buscar desde tres caracteres, por varias palabras, marca o GTIN. El resultado precarga nombre, presentación y marca cuando caben, código y categoría. Revisa siempre el empaque y define precio, costo y existencias. La búsqueda ocurre en el equipo. En web y Flutter, escribe por ejemplo «coca cola» y elige la presentación, o escribe «coca cola de 500 ml». También acepta «500ml» y «0,5 L». La búsqueda por tamaño usa la presentación o una medida explícita en el nombre. Una parte del código nunca determina el tamaño. Si buscas un código completo solo se ofrece una coincidencia exacta o su equivalente con ceros iniciales. Revisa siempre el código del envase, incluso con tamaños iguales. Cuando diga «Sin presentación», comprueba la cantidad y completa el nombre antes de guardar. Las altas anteriores conservan los nombres que guardó cada negocio.
- **Campañas** ofrece Buen Fin (20%), Black Friday (25%) y Navidad (15%) para un mes de Pro. El botón de plantilla solo muestra el resumen. Publicar usa la tarifa del servidor y crea una oferta hasta el final del séptimo día UTC, incluido el actual. Cada plantilla se puede emitir una vez por día. Solo se admite una oferta activa y un canje por negocio y código. Al detenerla deja de aparecer en nuevas cargas. Las pestañas abiertas pueden requerir recarga.
- En pruebas se usa el cupón en la pantalla de membresía. En distribución la publicación requiere la [conciliación habilitada](backend/MEMBERSHIPS.md). El comprador entrega el código al responsable del cobro externo. Después de importar el comprobante, usa **Ventas de membresías → Conciliar pago** con el código. Un pago descontado queda fuera de tarifa hasta que se coteja. No se procesa dinero en esta función. El libro comercial registra fechas UTC sin hora. Se admite el día de publicación y el de retirada para respetar los comprobantes emitidos ese día. Al conciliar un reembolso conserva el mismo cupón.

## Seguridad y privacidad

El script se compila con Astro y la política CSP limita las conexiones externas de la portada a la ruta de medición. La solicitud de oferta pública se hace sin cookies. La medición solo arranca tras elegir Permitir. Se puede revocar desde el mismo control. Se respetan GPC y Do Not Track. El conteo excluye rechazos, bloqueadores y fallas de red. Las sesiones son estimaciones por pestaña y pueden reiniciarse al reiniciar el servicio. No equivalen a clientes únicos.

El puente limita origen, método, cabeceras, frecuencia, formato y tamaño del cuerpo (180 bytes). No reenvía credenciales del visitante. Genera identificadores aleatorios después del consentimiento, con 30 minutos de inactividad como límite. En SQLite se conserva el resumen SHA-256 de la sesión para contar vistas distintas. Los clics se suman por botón y día sin vincularlos a la sesión. La tabla de métricas se depura al arrancar y al recibir eventos, con una ventana de 30 días. Las copias del servidor siguen su propia rotación. La IP se usa temporalmente para limitar solicitudes. Revisa por separado qué conserva el proxy y su configuración de IP de confianza. No se envían etiquetas libres, búsquedas, URL de origen ni campos de formularios. Un cliente automatizado puede inflar las cifras públicas. Nunca se usan para autorizar pagos o privilegios.

El reporte y los cambios de campañas usan la sesión de plataforma con segundo factor. Publicar y detener deja auditoría. En el despliegue actualiza primero la API y después Admin, App y la portada con su CSP. No se necesita una cuenta de Google. No hay registros retroactivos.

Para revisar los límites del receptor, consulta las prácticas de [seguridad de APIs REST de OWASP](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html). El identificador de visita solo sirve para agrupar eventos. Ni los controles de origen ni el identificador demuestran que quien visita sea humano.

## Actualizar el catálogo

Se utiliza la selección mexicana de [Códigos de Barras MX](https://github.com/Minepacman/codigos-barras-mx), con datos de Open Food Facts, Open Beauty Facts, Open Products Facts y Open Pet Food Facts. La base derivada se distribuye separada de los inventarios privados bajo [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/), con contenidos [DbCL 1.0](https://opendatacommons.org/licenses/dbcl/1-0/). La descarga de la app conserva el aviso, la licencia, la procedencia por fila y la huella del CSV. No incluye fotografías, Datakick ni archivos Parquet globales.

Desde la raíz del proyecto se puede regenerar el catálogo con Python y DuckDB sin utilizar modelos de IA. El archivo mexicano ya aplica el filtro geográfico. No se infiere país de venta del prefijo 750. El proceso vuelve a calcular la selección y sustituye el archivo solo cuando cambia su contenido. Los registros ambiguos quedan en una carpeta local excluida del repositorio.

```sh
mkdir -p .tools/catalog-mx
python3 -m venv .tools/catalog-mx/venv
.tools/catalog-mx/venv/bin/python -m pip install duckdb==1.4.4
curl -fLsS https://raw.githubusercontent.com/Minepacman/codigos-barras-mx/main/datos/catalogo-mx.csv -o .tools/catalog-mx/mx.csv
.tools/catalog-mx/venv/bin/python -B tools/catalog/test_build.py
.tools/catalog-mx/venv/bin/python -B tools/catalog/build.py .tools/catalog-mx/mx.csv
```

La primera importación procesó 25,219 filas. Se separaron 149 nombres inválidos, 2 filas con campos demasiado largos y 2 registros en conflicto. Los 25,066 productos aceptados se distribuyen entre alimentos (24,119), belleza (625), productos generales (245) y mascotas (77). El SHA-256 del CSV utilizado es `f88bbe61cd9288c673e31052d6945795cc22f00a4abbbdaf6e5da84f167dfebf`.

La calidad empieza en 40 por nombre y GTIN admisibles. Marca, presentación y categoría específica suman 20 puntos cada una. No certifica que la descripción comercial sea correcta. Revisa los conteos agregados antes de distribuir la nueva versión de `mobile/assets/catalogo-mx.txt`.

## Validación local sin tráfico externo

Compila Rust en release, los clientes con `bun --no-env-file scripts/release.ts --staging` y la portada desde marketing. Con Chrome instalado, ejecuta `node tests/website-local.cjs` y `bun --no-env-file tests/superadmin-e2e.ts`. Usa la suite Rust para verificar los canjes comerciales y el vencimiento de métricas.

## Flutter 0.3.6

En la pantalla de acceso elige **Abrir Esencial local sin cuenta**. Si tienes un acceso biométrico guardado, cambia primero al formulario de contraseña. El inventario empieza vacío. En **Nuevo producto** elige **Buscar en catálogo mexicano** y busca por nombre, marca o código. Puedes escanear con la cámara. Revisa el resultado, captura precio, costo y existencias, y guarda. En Caja toca + para agregar piezas, confirma el efectivo y revisa Historial. Al iniciar el ticket se oculta el anuncio de Pro.

El modo local no toma datos ni permisos de las cuentas conectadas. Guarda la información en almacenamiento privado, con una clave AES de Android Keystore en Android y protección completa de archivos en iOS. Quien tenga acceso al teléfono desbloqueado puede entrar a la caja local. Las copias automáticas del sistema excluyen este registro. Antes de desinstalar, guarda una copia cifrada fuera del teléfono. Conserva la contraseña por separado. La restauración exige un inventario vacío y valida la estructura, los totales y los códigos antes de guardar. El máximo por archivo en Flutter es de 8 MiB.

En un negocio conectado, usa **Inventario → Producto → Buscar en catálogo mexicano** con permiso de precios, o **Consultar código en catálogo** desde el alta rápida. La búsqueda consulta el archivo incluido en la app. Solo se incorpora a la sucursal el artículo que decidas guardar. Regenerar el catálogo requiere recompilar Flutter y el cliente web.

Para Android el canal staging usa el identificador independiente `com.point.point.staging`. No reemplaza instalaciones anteriores de `com.point.point` ni mueve sus operaciones pendientes. Los datos locales del navegador y del teléfono permanecen separados.

## Copias de Esencial local en Flutter y web

1. En caja termina el ticket. Usa **Copias locales → Guardar copia** en Flutter o **Descargar copia** en web.
2. Elige y confirma una contraseña única de al menos 12 caracteres. Guárdala en un gestor de contraseñas. Cobrario no la recibe ni puede recuperarla. Si la olvidas pero conservas la caja original, genera otra copia.
3. Transfiere el archivo `.cobrario` al equipo nuevo. Abre Esencial con un inventario vacío, elige **Restaurar copia**, selecciona el archivo y escribe la misma contraseña. Revisa el número de productos y ventas antes de confirmar. Se incluyen los costos y las devoluciones. Comprueba los datos en el destino antes de eliminar nada del origen.
4. Las versiones anteriores no pueden abrir este formato. Los archivos JSON antiguos siguen sin cifrar. Para migrarlos, restáuralos solo si conoces su origen y vuelve a exportarlos. Una copia nueva no modifica los archivos antiguos.

La protección se aplica al archivo exportado, sin sincronizarlo. El inventario activo sigue disponible para quien tenga acceso al teléfono desbloqueado o al perfil del navegador. El máximo de datos es 8 MiB y el navegador puede imponer una cuota menor.

El formato binario `CBRES001` usa una cabecera autenticada de 36 bytes con la versión ASCII, 16 bytes aleatorios de sal y 12 de IV. Le siguen los datos JSON UTF-8 cifrados con AES-256-GCM y una etiqueta de 16 bytes. La clave se deriva localmente con PBKDF2-HMAC-SHA256, 600 000 iteraciones y la contraseña exacta en UTF-8. La versión fija los parámetros. Las pruebas cruzadas usan datos ficticios y están en `tests/essential-backup.test.ts` y `mobile/test/essential_backup_test.dart`. Referencias de OWASP sobre [derivación](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) y [almacenamiento cifrado](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html).
