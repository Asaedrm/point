# Cobrario · Sitio público

La portada de [cobrario.com](https://cobrario.com/) se genera como HTML estático con Astro. Las galerías permiten recorrer Caja en móvil, escritorio y web sin activar la cámara ni llamar a la API. Las demos de abarrotes y cafetería calculan la venta en el navegador. Los enlaces de acceso llevan a las tres aplicaciones de prueba. El sitio no incluye credenciales ni proveedores de seguimiento.

El [plan de marketing](PLAN.md) recoge el diagnóstico, las campañas propuestas y los criterios para ofrecer registro, descarga o suscripción. La portada mantiene la demo abierta y reserva el acceso a Caja a los participantes del piloto.

## Desarrollo

Desde esta carpeta, instala las dependencias con `npm ci` y ejecuta `npm run dev`. Usa Node 24. El proyecto incluye Node como dependencia de desarrollo para ejecutar Astro con una versión compatible.

- [index.astro](src/pages/index.astro) contiene la navegación, los accesos, las preguntas frecuentes y los metadatos.
- [Phone.astro](src/Phone.astro) muestra una venta de $58 en Flutter. Usa las ilustraciones de los productos de `mobile/assets/products/` del mismo repositorio.
- [Tour.astro](src/Tour.astro) muestra el lector en escritorio, el resumen web y el filtro de inventario. Ambas galerías usan controles nativos de selección y enlaces a las imágenes ampliadas.
- [Guide.astro](src/Guide.astro) muestra las funciones agrupadas por tarea. El contenido y el alcance por plataforma se definen en [features.ts](src/features.ts). El buscador local de [guide.ts](src/guide.ts) combina texto, sección, aplicación y plan. Las funciones desactivadas o restringidas se pueden consultar sin seleccionar un plan.
- [Plans.astro](src/Plans.astro) presenta los precios de prueba en MXN por negocio. El ejemplo de Pro usa los datos de [Días y horas](public/capturas/tendencias.webp). El ejemplo de Plus muestra dos sucursales ficticias. Contrasta los importes con [las membresías del servidor](../backend/src/membership.rs) cuando cambien los planes. El enlace a [Configuración](https://caja.cobrario.com/#ajustes) conserva el paso de confirmación dentro de Caja.
- [Demo.astro](src/Demo.astro), [Printer.astro](src/Printer.astro) y [sale.ts](src/sale.ts) simulan ventas y devoluciones. El ticket inicial de abarrotes coincide con la captura de Flutter. Café Luna conserva su venta de $115.
- [site.css](src/site.css) define tipografía, colores, interacción y tamaños de pantalla.
- [public](public/) incluye las capturas, la vista previa social de 1200 × 630, el logotipo, robots.txt y el sitemap.

## Capturas y pruebas

Las diez capturas WebP ya se incluyen en el repositorio. Para renovarlas, usa Chrome local, las dependencias de la raíz y Flutter. Ejecuta desde la raíz del repositorio con Flutter disponible en el PATH.

```sh
bun run build:point
(cd mobile && flutter test --no-pub tool/marketing_test.dart)
cd marketing
npm run captures
npm run build
npm test -- --cover
npm run build
```

[El generador](capture.mjs) usa una sesión vacía de Chrome y sirve la compilación Angular local en modo demo. Se activa la vista de escritorio con la detección de Tauri simulada, sin conectar equipos ni exponer un QR de vinculación. [La prueba de Flutter](../mobile/tool/marketing_test.dart) captura las pantallas de la app con una etiqueta de ejemplo en lugar del video de cámara. Usa `npm run captures -- --web` o `npm run captures -- --mobile` para actualizar solo un grupo.

[La comprobación](check.mjs) abre el resultado local de Astro en Chrome, sin hacer peticiones a los dominios públicos. Prueba las galerías, los enlaces, los filtros, la tabla de planes, los diálogos de Pro y Plus y ambas demos en diez anchos de 320 a 1920 px. Guarda vistas previas en `.astro/`. Con `--cover` genera también `public/portada.png`. Compila de nuevo para incluir la imagen en `dist/`.

## Instalación de Caja web

El enlace de instalación lleva al dominio de Caja. Su [manifiesto](../public/manifest.webmanifest) y los iconos se distribuyen con el cliente Angular. La [compilación de distribución](../scripts/release.ts) genera el servicio de caché y distingue la versión de prueba como «Cobrario Caja Staging». Para comprobarlo, abre Caja con HTTPS en una ventana normal de un navegador compatible, revisa la instalación desde el menú y verifica que la app abra el acceso de Caja. El inicio de sesión requiere conexión. La cámara de Venta exprés sigue siendo una función de la app nativa.

## Publicación

Ejecuta `npm run build` y `npm test`. Usa `npm run preview` para revisar el resultado de `dist/`. Para publicar la guía de instalación junto con el manifiesto, genera también la compilación de Caja desde la raíz con `bun scripts/release.ts --staging`. El paquete web incluye la portada y las tres aplicaciones. El servidor Bun en Coolify aplica las políticas HTTP, la compresión de la portada y la redirección de www. La [guía de despliegue](../deploy/staging/README.md) describe las imágenes, la verificación y la recuperación.

## Imagen de portada

La escena de la tienda es ilustrativa. Se generó con la herramienta integrada ImageGen y se exportó como [WebP de 1254 px](public/tienda-abarrotes.webp) y [WebP de 640 px](public/tienda-abarrotes-640.webp). La pantalla superpuesta es una captura de Caja móvil con productos de prueba. El generador de capturas también exporta versiones pequeñas de la venta y el resumen web.

<details>
<summary>Instrucción utilizada para generar la escena</summary>

Photorealistic, warm documentary editorial brand photograph for a Mexican point-of-sale website. Square 1:1 composition, full bleed, a single photograph without graphic design. At the counter of a bustling Mexican tienda de abarrotes, a friendly Mexican woman small business owner in her late 30s, dark hair loosely tied up with natural flyaways, small gold hoop earrings, a crisp plain off-white short sleeve t-shirt under a rich cobalt blue canvas shop apron, looks down toward her own dark smartphone with a genuine open smile as she checks a sale. She holds one dark smartphone in her right hand, phone back toward the camera, screen invisible, near the middle of her blue apron. Other hand resting on the counter. Candid, alive, trustworthy, not posing for the camera. CRITICAL COMPOSITION: waist-up medium portrait shot, shopkeeper framed to the right of center, her face at 64 percent from the left and roughly 28 percent from the top, head fully in frame with breathing room and her hands on the right half, left third just out-of-focus shelving, no one else. Lower edge shows a touch of traditional pale wooden countertop with a few limes and oranges, glass candy jar to far left. Behind her are natural softly blurred, densely stocked shelves of colorful packaged groceries, bottles, cans and hanging yellow and orange snack bags with some teal shelving, atmospheric authentic neighborhood corner shop in Mexico. Warm natural afternoon daylight from camera left, bright and inviting with sun-kissed contrast, creamy highlights, real skin texture, lively color-rich film photography, soft shallow depth of field, 40mm lens, premium art direction. No visible readable text, no logos, no UI, no screens facing viewer, no overlay, no watermark, no white margins.

</details>
