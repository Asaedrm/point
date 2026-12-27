# API de Tienda personalizada · staging

La [guía de operación](SHOPS.md) incluye el piloto, la migración y las pruebas. El servidor exige **Plus vigente por negocio** para publicar, mostrar el catálogo y recibir pedidos públicos nuevos, incluso si el cliente intenta cambiar de canal. Los pedidos anteriores y su seguimiento se conservan tras una baja, una pausa o una suspensión.

Usar HTTPS en `api.cobrario.com`. Los cuerpos son JSON, los importes enteros en centavos de MXN y los instantes en milisegundos Unix UTC. `code` de tienda e `id` de pedido son cadenas de 32 caracteres hexadecimales en minúsculas. Los productos llevan un `id` numérico. En los esquemas siguientes `?` marca un campo opcional. El límite de cuerpo de Rust es 256 KiB.

## Vigencia y acceso

Las rutas de gestión usan el prefijo `/api/pos/`. La sesión determina el rol, negocio y sucursal. Las activaciones de staging se simulan mediante `POINT_TRIALS=1`. La facturación real queda fuera de este contrato.

| Solicitud | Resultado |
| --- | --- |
| `GET subscription` | Incluye `plan, until, nextPlan, cancelAtEnd, sandbox, plans, superAdmin`. `until` corresponde al plan efectivo y puede ser nulo |
| `POST subscription/quote` con `{plan,code}` | Propietario. El código de cupón puede ser vacío. Devuelve `{plan,price,due,months,starts,until,code}` sin consumir el cupón |
| `POST subscription/activate` con `{plan,code,months,due,requestId}` | Propietario. Usa la cotización confirmada y un UUID de operación. Un reintento idéntico conserva la activación. Un importe cambiado o un UUID reutilizado con otros datos devuelve 409 |
| `POST subscription/cancel` con `{}` | Propietario. Respeta el final del periodo vigente y cualquier Pro ya programado. Devuelve la suscripción actualizada |

El alta de Plus desde otro plan es inmediata. Renovar el mismo plan extiende su vigencia. El paso de Plus a Pro comienza al vencer Plus. `nextPlan` indica el cambio programado o es nulo. `cancelAtEnd` vale `true` cuando el cambio pendiente es a Esencial. El servidor calcula las fechas de los periodos en meses de calendario.

### Estado de una sucursal

Aplicar la primera condición que corresponda. Solo `active` expone diseño, catálogo e instrucciones de recogida y permite pedidos públicos nuevos.

| `status` | Condición | Experiencia pública |
| --- | --- | --- |
| `suspended` | Suspensión de plataforma | Pausa en todos los alias |
| `unpublished` | Aún no se publicó, incluso si existe un código o borrador | Sin catálogo |
| `active` | Publicada, Plus vigente, abierta y sin turno de Caja local | Catálogo de la sucursal, posiblemente vacío si se agotó el inventario |
| `inactive` | Publicada y Plus vigente, cerrada por el negocio o con turno local | Pausa temporal |
| `grace` | Publicada y sin Plus vigente, desde el fin de Plus hasta antes de cumplirse 30 días | El alias conserva la pantalla de pausa |
| `expired` | Publicada, sin Plus y fuera de gracia, incluido el caso sin historial Plus | El alias indica redirección a Wallet |

La gracia solo mantiene la continuidad del alias. Dura `30 × 86 400 000` ms desde el último vencimiento de Plus, aunque el negocio haya pasado a Pro. Los nombres actuales e históricos permanecen reservados a la sucursal después de ese plazo. Recuperar Plus vuelve a evaluar publicación, suspensión y apertura.

## Configuración de sucursal

| Solicitud bajo `/api/pos/` | Regla y resultado |
| --- | --- |
| `GET shop` | Propietario o encargado en cualquier plan. Devuelve `{plan,until,status,slug,code,profile,version,renameAfter,url?,domain?,fallback?}`. `slug`, `code` y `renameAfter` pueden ser nulos |
| `POST shop/check` con `{slug}` | Propietario o encargado con Plus y sin suspensión. Devuelve `{slug,available,reason}`. `reason` puede ser `invalid`, `reserved`, `taken` o nulo. La consulta no reserva ni modifica DNS |
| `POST shop/save` con `{version,slug,profile}` | Propietario con Plus y sin suspensión. Sustituye el perfil completo, reserva el alias y devuelve el formato de `GET shop`. La primera edición crea un borrador si aún no se publicó. Los cambios en una tienda activa son públicos al guardar |
| `GET settings` y `POST settings` | El guardado requiere propietario o encargado. Usar `{version,open,pickup,visible?,hidden,receiptNote?,requestId?}`. Activar desde cerrado exige Plus y ausencia de suspensión. Se permite cerrar y editar otras preferencias sin Plus |
| `POST publish` con `{}` | Propietario o encargado con Plus y sin suspensión. Marca como publicada y devuelve `{code,slug,domain,url,fallback}`. Publicar conserva el valor de `open` y el código estable |

`shop.version` parte de cero y aumenta en cada guardado. `settings.version` es independiente. Ante 409 vuelve a leer el recurso correspondiente y revisa los cambios antes de guardar. Para reintentar `settings` tras un corte, conserva el mismo `requestId` y cuerpo.

`pickup` es obligatorio y admite hasta 200 unidades UTF-16. `visible` contiene hasta 500 identificadores distintos de productos vigentes de la sucursal y requiere al menos uno si se abre. `hidden` admite hasta 500 exclusiones. Los clientes antiguos pueden omitir `visible`. El servidor conserva la selección anterior al actualizar otras preferencias. Los nuevos desarrollos deben enviar la selección explícita.

### Alias y destino del QR

La normalización convierte a minúsculas, simplifica acentos, ñ y ç y descarta espacios y símbolos. Un nombre manual debe tener entre 3 y 48 caracteres `a-z` y `0-9`, con al menos una letra. Se protegen los nombres de servicios y sus variantes. Un `slug` vacío mantiene el existente o genera uno desde el nombre del negocio o de la sucursal. Ante colisión puede añadirse un guion y ocho dígitos hexadecimales. La primera modificación manual se permite de inmediato. `renameAfter` fija el próximo cambio 30 días después.

El puente añade enlaces a `shop` y `shop/save` si hay código, Plus y estado `active` o `unpublished`. Un enlace de borrador no abre el catálogo. Si falta el alias, solo se devuelve la URL de Wallet. Con alias, `domain` contiene el nombre reservado y `fallback` el enlace permanente de Wallet con `#tienda/<código>`. Usar **`url`** para compartir y generar el QR en PNG o PDF. Construirlo a partir del nombre reservado puede producir un enlace sin HTTPS.

En staging solo `laveracruzana` y `papelytinta` tienen rutas individuales. La primera tienda está activa con Plus y la segunda pausada en Esencial. Las demás tiendas usan Wallet. El comodín permanece inactivo por la suscripción adicional de IONOS y la falta de confirmación del alcance restringido de la credencial.

### Perfil público

Todos los campos son cadenas con valor inicial vacío. El texto plano rechaza los signos de ángulo, controles salvo salto de línea y caracteres de control bidireccional. La ubicación se publica solo si el propietario la escribe. La aplicación mantiene separados los datos privados del negocio.

| Campo | Formato o máximo |
| --- | --- |
| `description` | 300 caracteres |
| `color` | `#RRGGBB` o vacío |
| `hours` | 180 caracteres informativos |
| `location` | 180 caracteres |
| `contact` | 120 caracteres |
| `logo` | JPEG de hasta 256 × 256 píxeles y 24 KiB binarios |
| `cover` | JPEG de hasta 1280 × 640 píxeles y 90 KiB binarios |

Enviar imágenes optimizadas como `data:image/jpeg;base64,…`. El puente verifica permisos y versión, decodifica los cambios y vuelve a codificar los JPEG para retirar metadatos. Rust comprueba de nuevo el formato y los límites. Conservar en el editor la respuesta guardada para reutilizar las imágenes procesadas.

## Tienda pública y seguimiento

Las rutas siguientes reciben `POST` bajo `/mock/` sin credenciales de Caja. Las respuestas HTTP usan `no-store`. El puente identifica el alias por el `Origin` HTTPS, fija la resolución y rechaza con 403 las solicitudes de otro código desde ese origen. Wallet opera directamente con el código del enlace.

| Ruta y cuerpo | Resultado |
| --- | --- |
| `store-domain` con `{}` | Solo desde un subdominio de tienda. Devuelve `{code,slug,status,redirect}` con el alias canónico, incluso si se usó uno anterior. Para un alias válido desconocido devuelve `{code:null}` |
| `store` con `{code,profileVersion?}` | Activa devuelve `{name,open,pickup,products,status,profileVersion,profile?}`. Cada producto incluye `{id,name,category,stock,price,offers,image?}`. Sin acceso devuelve `{name:"Tienda",open:false,pickup:"",products:[],status}`, sin perfil ni versión. Un código desconocido en Wallet devuelve `null` |
| `place` con `{code,id,channel,lines}` | En staging el canal público es `Tienda en línea`. Cada línea contiene `{id,qty,price}` con precio unitario en centavos. El servidor verifica selección, disponibilidad y ofertas y devuelve `{id,at,channel,lines,status}` con nombres confirmados y estado `Nuevo` |
| `track` con `{code,id}` | Devuelve el pedido actualizado o `null`. Sigue disponible en cualquier plan, incluso tras una suspensión |
| `store-event` con `{code,productId?}` | Visita sin producto o vista de un producto público disponible. Requiere tienda activa. Devuelve `{ok:true}` |

`redirect` es verdadero únicamente en `expired`. Si no existe un pedido guardado en ese origen, Wallet reemplaza la navegación por `https://wallet.cobrario.com/#tienda/<código>` para mostrar el estado. Si el navegador conserva un pedido, permanece en el origen original para consultarlo. Los identificadores se conservan localmente por código, hasta diez recientes, y se mantienen fuera de la URL.

### Actualizaciones y `profileVersion`

1. En la primera lectura omite `profileVersion`. Guarda el perfil completo en memoria junto a su código y versión, incluido el valor cero.
2. En lecturas de la misma tienda envía la versión conocida. Si coincide, la API omite únicamente `profile` y devuelve el catálogo actualizado. Reutiliza el diseño solo si el código y la versión coinciden, `open` es verdadero y `status` es `active`.
3. Si cambia la versión, sustituye el perfil por el recibido. Descarta el anterior al cerrar o cambiar de tienda. Si falta el perfil local, repite sin versión. Los clientes anteriores siguen recibiendo el perfil completo.
4. La suscripción `wss://api.cobrario.com/api/pos/live` recibe `{kind:"store",code,id?}`. El aviso de cambio incluye en su cálculo la versión de perfil y evita transmitir los JPEG. Vuelve a consultar catálogo y seguimiento. Wallet también consulta cada 30 segundos con la página visible.

### Pedidos y entrega

- Para cada pedido genera un `id` nuevo. Un reintento idéntico recupera el pedido original incluso tras el cierre. Reutilizar el identificador con otra cotización devuelve 409. Si se pierde la respuesta, consulta `track` antes de iniciar otra solicitud.
- Ante `{changed:true}` actualiza el catálogo y pide confirmación de cantidades y precios. Puede indicar pausa temporal, precio distinto, falta de existencias o líneas inválidas. Una tienda en gracia, vencida, suspendida o sin publicar rechaza pedidos nuevos con 403.
- En `/api/pos/`, `GET orders` devuelve `{orders}` con las solicitudes pendientes de la sucursal. `POST order-status` recibe `{id,status}`. El flujo es **Nuevo → En preparación → Listo** o **Cancelado** antes de entregar. `POST orders/reprice` admite revisar precios con los mismos productos y cantidades. `POST orders` manual por WhatsApp sigue siendo independiente. Etiquetarlo como tienda en línea exige Plus.
- La reserva web de un pedido nuevo dura 15 minutos. Aceptar comprueba existencias y protege las unidades también frente a ventas de Caja. `POST sales` incluye `requestId`, `orderId`, las líneas exactas y, en pedidos de tienda, `pickupScans` con una fila `{code,qty}` por código de barras. El servidor coteja la sucursal, los artículos y cantidades. Solo una venta válida marca **Entregado**, descuenta stock y libera la reserva. Cancelar libera sin venta.

## Métricas y administración

`POST /api/pos/shop/stats` acepta `{days}` con 7, 30 o 90. Requiere Plus y rol de propietario o encargado. Devuelve `{current,previous,branches,products}`. Cada periodo contiene `{visits,orders,completed,sales}`. La sucursal seleccionada ocupa los totales principales. `branches` incluye `{id,name,current,previous}` para todas las sucursales del propietario o solo la del encargado. `products` incluye hasta diez registros `{id,name,views}` de la sucursal seleccionada.

El periodo actual incluye hoy UTC y se compara con los mismos días inmediatamente anteriores. Wallet registra una visita y una vista por producto por carga de página. Las métricas diarias no guardan IP ni identificadores de comprador. Las visitas no representan personas únicas. La conversión es `orders / visits` o sin dato si faltan visitas. Las entregas y ventas brutas en centavos se atribuyen al día original del pedido web. La ventana de agregados es de 180 días y excluye los ajustes posteriores por devoluciones.

Las dos operaciones siguientes exigen sesión de plataforma desde el origen de superadministración.

- `POST /api/pos/shops/list` con `{search?,offset?}` busca por negocio, sucursal o alias. Devuelve hasta 50 `rows` con `{tenant,branch,name,slug,aliases,plan,until,status,code,visits,orders,bytes}`. `total` sigue el filtro. `summary` es global e incluye `{stores,active,visits,orders,bytes}`. Las visitas y pedidos cubren 180 días. `bytes` mide el JSON del perfil. `reserved` reúne nombres fijos y manuales, `customReserved` solo los manuales y `audit` las últimas 30 acciones `{at,action,slug,reason}` en orden inverso.
- `POST /api/pos/shops/manage` con `{action,slug,reason}` devuelve `{ok:true}`. `suspend` y `resume` afectan a toda la sucursal a través de cualquiera de sus alias. `reserve` bloquea un nombre libre y `release` quita una reserva manual. Ninguna operación transfiere alias. El motivo exige 8 a 200 caracteres sin controles. Cada cambio efectivo queda auditado. Una operación sin cambio devuelve 409.

## Límites y recuperación

- El puente aplica cuotas públicas por minuto de 18 000 solicitudes globales, 360 por IP, 1500 por alias y 1200 por código. Además limita pedidos a 24 por IP y 120 por código y eventos a 80 por IP y 400 por código. Solo el proxy de confianza puede aportar la IP real. Las cargas de perfil con imágenes admiten 15 solicitudes por negocio por minuto y dos procesos de imagen simultáneos.
- Rust aplica por negocio y minuto 2400 lecturas de catálogo o resolución, 120 solicitudes de pedido, 1200 eventos y 1200 consultas de seguimiento, compartidas entre sucursales. La bandeja por código admite hasta 500 pedidos activos y 4 MiB. La caché de resolución conserva hasta 4096 asociaciones positivas entre alias y código durante 60 segundos. El servidor vuelve a verificar plan y existencias.
- Para 400 revisa campos e imágenes. Para 401 renueva la sesión. Para 403 revisa origen, rol, plan y estado. Para 409 relee la versión o el pedido. Para 429 distingue `rate_limited` de `inbox_full` y resuelve los pendientes si la bandeja está llena. Para 503 aplica una espera progresiva y conserva las claves de reintento. Una métrica fallida nunca debe frenar el pedido.
