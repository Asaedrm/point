# Cobrario · Sitio público

La portada de [cobrario.com](https://cobrario.com/) se genera como HTML estático con Astro. La demo calcula una venta en el navegador sin escribir datos ni llamar a la API. Los enlaces de acceso llevan a las tres aplicaciones de prueba. El sitio no incluye credenciales, cuentas ficticias ni proveedores de seguimiento.

## Desarrollo

Desde esta carpeta, instala las dependencias con `npm ci` y ejecuta `npm run dev`. Usa Node 24. El proyecto incluye Node como dependencia de desarrollo para ejecutar Astro con una versión compatible.

- [index.astro](src/pages/index.astro) contiene el texto, la navegación, los metadatos y los datos estructurados.
- [Printer.astro](src/Printer.astro) dibuja la ilustración. Los importes del ticket reflejan la compra inicial de la demo.
- [sale.ts](src/sale.ts) controla cantidades, límites de inventario y el resumen de la venta de ejemplo.
- [site.css](src/site.css) define tipografía, colores, interacción y tamaños de pantalla.
- [public](public/) incluye la vista previa social de 1200 × 630, el logotipo, robots.txt y el sitemap.

## Publicación

Ejecuta `npm run build` y usa `npm run preview` para revisar el resultado de `dist/`. Solo se empaqueta ese directorio. El servidor Bun en Coolify aplica las políticas HTTP, la compresión de la portada y la redirección de www. La [guía de despliegue](../deploy/staging/README.md) describe las imágenes, la verificación y la recuperación. Consulta las [mediciones de lanzamiento](../.unslop-anything/visits/2026-12-26-1801-cobrario.md).
