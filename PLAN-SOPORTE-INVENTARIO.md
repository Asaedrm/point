# Cobrario · Plan de soporte e inventario

**Staging del 29 de diciembre de 2026** · [Acceso, resultados de las pruebas y pasos para probar la versión desplegada](INFORME-SOPORTE-INVENTARIO-STAGING.md).

## Objetivo

Que un comercio pueda registrar mercancía con o sin código, vender por pieza, peso o volumen y cuadrar su inventario. Si una operación se detiene, debe poder encontrar una guía o abrir un caso sin perder el contexto. El operador necesita distinguir qué urge, quién responde y qué puede ver el comercio.

## Orden de ejecución y aceptación

| Etapa | Trabajo | Cómo comprobarlo |
| --- | --- | --- |
| 1. Compatibilidad | Conservar los productos existentes por pieza. Separar la identidad del producto de su código opcional. Incorporar unidades a productos, líneas y copias sincronizadas. | Abrir una base anterior, dar de alta dos productos sin código, editar uno y rechazar códigos duplicados, incluidos los archivados. |
| 2. Inventario | Elegir pieza, kg o L al crear. Ajustes y conteo decimal. Filtrar granel y artículos sin código. Generar códigos internos y preparar etiquetas configurables. | Capturar 1.250 kg, ajustar y contar. Crear un código, guardar, buscar con lector y revisar un PDF con medidas reales. |
| 3. Caja y operaciones | Pesar o medir al agregar, cambiar cantidad, aplicar promociones, cobrar y devolver. Conservar precios, cantidades y unidades en tickets, compras e informes. | Vender 375 g a $79.90/kg por $29.96. Deben quedar 875 g de 1.250 kg. Devolver en dos partes y recuperar exactamente el importe y stock iniciales. |
| 4. Atención al comercio | Ampliar el panel privado con guías por área, clasificación, objetivos de respuesta, responsable, escalamiento y filtros. Mantener notas internas, diagnóstico de lectura y auditoría. | Abrir un caso de inventario, tomarlo, escalarlo, responder, resolver y reabrir. Verificar aislamiento entre negocios y privacidad de notas. |
| 5. Verificación | Ejecutar pruebas locales de modelos, API, sincronización y navegador, compilar Caja, Admin y Wallet. Documentar límites y pruebas pendientes. | Registrar resultados reproducibles y separar las comprobaciones de hardware y despliegue. |

## Criterios de producto

- **Caja y documentos.** Mostrar la cantidad y la unidad antes de confirmar. Conservar centavos de MXN por pieza, kg o L. Guardar gramos o mililitros enteros y redondear al centavo por línea. Las devoluciones parciales abonan la diferencia entre saldos redondeados. Impedir importes nulos y cantidades superiores a la disponibilidad.
- **Inventario y compras.** Cada producto conserva su unidad para proteger su historial. Máximo de 999.999 kg o L por producto y sucursal. El nombre y el identificador interno permiten vender sin código. Un traspaso necesita código para vincular sucursales.
- **Tienda, entregas y recompensas.** Un catálogo que requiere escaneo de recogida solo admite artículos con código. No ofrecer granel en canales que tratan cada unidad como pieza o en regalos de una pieza.
- **Soporte y seguridad.** Priorizar incidencias que impiden operar. Los objetivos de atención son internos, medidos en tiempo corrido. El propietario ve todos los casos de su negocio. El personal solo ve sus propios casos de la sucursal asignada. Nunca pedir contraseñas, códigos de acceso ni tarjetas.
- **Interfaz.** Conservar DM Sans, tinta #182137, azul #2859eb, fondo #f6f8fc, éxito #087853 y alerta #bd3541 con las variantes del tema oscuro. Alinear controles a la izquierda e importes a la derecha. En caja usar el diálogo del ticket, sin abrir otra página. En soporte combinar una bandeja de trabajo con la conversación.

```text
Producto                         Venta a granel
[Nombre                       ]  Arroz              $79.90/kg
[Código opcional  ] [Generar  ]  [Cantidad        ] [kg | g]
[Unidad de venta              ]  Disponible          1.25 kg
[Costo          ] [Precio     ]  Importe              $29.96
[Stock          ] [Mínimo     ]  [Agregar al ticket        ]
```

## Cobertura de los módulos

| Área | Resultado esperado | Indicador para el piloto |
| --- | --- | --- |
| Caja, pagos, historial, facturación, devoluciones y conciliación | Poder reconstruir un cobro, sus abonos y sus documentos | Diferencias de centavos y casos de cobro duplicado |
| Inventario, conteos, etiquetas, movimientos, lotes y mermas | Encontrar el artículo y rastrear cada cambio | Diferencias de conteo y etiquetas leídas al primer intento |
| Compras, reposición, promociones y finanzas | Reutilizar cantidades y costos sin volver a capturarlos | Pedidos corregidos y diferencias de margen |
| Tienda, pedidos, cotizaciones y apartados | Dar continuidad a cada venta sin sobreventa | Pedidos con faltantes y cotizaciones convertidas |
| Wallet, garantías, recompensas y avisos | Conservar el comprobante y los beneficios del cliente | Tickets vinculados e incidencias de canje |
| Sucursales, equipo, permisos, sincronización y suscripciones | Dar acceso al responsable correcto y recuperar la operación | Conflictos de sincronización y accesos fallidos |
| Panel, reportes, asistente y soporte | Explicar resultados y atender incidencias con contexto | Casos sin asignar, primera respuesta y reaperturas |

Los indicadores son propuestas para medir con comercios piloto. La validación local no acredita la operación de un centro de atención 24/7 ni el cumplimiento de un acuerdo contractual.

## Resultado de la ejecución local

Los resultados de esta tabla corresponden a la versión anterior a la [separación de portales](ACCESO.md). Las cinco etapas tienen implementación y pruebas en el repositorio. El cambio cubre los flujos de soporte y mercancía, sus dependencias y la ayuda para los módulos del menú. Los indicadores de calidad de cada área necesitan datos de uso real.

| Entrega | Evidencia obtenida |
| --- | --- |
| Compatibilidad | Se abrió una base SQLite v2 con un producto de código `00123`. La migración a v3 conservó sus 12 piezas, precio y código. Se probaron altas sin código, duplicados, productos archivados y unidades incorrectas. |
| Inventario | Se generó un código interno con dígito de control, se guardó, se volvió a abrir la caja y se buscó por el mismo código. Un conteo de 1.124 kg sobre 1.250 kg registró una diferencia de −0.126 kg. Se comprobó el PDF de etiquetas, el ancho de la página térmica y la vista previa en pantallas de 320 a 1280 px. |
| Venta y devolución | En una base temporal, la caja rechazó vender más inventario del disponible. La compra de 375 g dejó 875 g y el ticket fue de $29.96. Al devolver 125 g y 250 g se recuperaron exactamente $29.96 y los 1.250 kg iniciales. También se comprobó por pruebas automáticas el redondeo de medio litro y la conservación del centavo impar en devoluciones. |
| Soporte | Se verificaron las guías, el borrador desde Caja, la separación entre dos comercios, la toma de un caso por un agente, su escalamiento, la intervención del administrador, una nota privada, el diagnóstico, la respuesta y la reapertura. Las pruebas del servidor cubren dos agentes concurrentes y vencimiento de primera respuesta. |
| Verificación | Pasaron 118 pruebas de TypeScript, 79 del servidor Rust y 158 de Flutter. El analizador de Flutter quedó sin observaciones. Las pruebas de navegador también cubrieron cobro dividido, compras, apartados, permisos y cierres de caja. Se construyeron el servidor optimizado y las aplicaciones de distribución de Caja, Admin y Wallet. |

### Recorrido para el comercio

1. En **Inventario → Nuevo producto**, crea Arroz sin código. Selecciona kilogramo, precio de $79.90 y stock de 1.250 kg. Crea un segundo artículo por pieza sin código y busca ambos en **Existencias → Sin código de barras**.
2. En **Punto de venta**, busca Arroz. En la web puedes capturar 375 g o 0.375 kg. Comprueba el importe antes de cobrar. Abre **Historial de ventas** y prueba las dos devoluciones de la tabla.
3. En **Etiquetas de barras → Asignar código**, genera y guarda el código del Arroz. Selecciona las copias y abre la vista previa. Personaliza el encabezado, el nombre, el precio y las guías de corte. El PDF usa Code 128. La numeración de 13 dígitos se destina al uso interno de la sucursal.
4. Pulsa **F1** en la web o en escritorio y elige **Venta a granel**. Las guías están disponibles sin conexión. Con sesión y conexión, pulsa **Pedir ayuda**, revisa la sucursal y envía el caso desde el comercio.
5. Como titular de Cobrario, toma el caso en **Admin → Soporte**, agrega una nota privada, escálalo y responde. Comprueba la respuesta desde la cuenta del comercio. Revisa la [guía de operación](admin/SOPORTE.md) para conocer los permisos de ambos canales.

### Pruebas reproducibles

Desde la raíz del proyecto, con dependencias instaladas, Chrome y los SDK de Rust y Flutter disponibles.

```sh
bun --no-env-file test tests
cargo test --manifest-path backend/Cargo.toml --locked
cargo build --manifest-path backend/Cargo.toml --locked --release
CI=true bun --no-env-file run build:point
CI=true bun --no-env-file scripts/release.ts --staging
bun --no-env-file run test:inventory
bun --no-env-file run test:bulk:connected
bun --no-env-file run test:support:connected
CI=true bun --no-env-file scripts/release.ts
bun --no-env-file scripts/test-release.ts
(cd mobile && ../.tools/flutter/bin/flutter analyze --no-pub && ../.tools/flutter/bin/flutter test --no-pub)
```

Las pruebas conectadas levantan procesos de prueba en la interfaz local, usan cuentas y bases desechables y cierran los procesos al terminar. La compilación prepara archivos locales.

## Límites y salida a piloto

- **Unidades y canales.** El granel usa captura manual por peso o volumen y precisión de 1 g o 1 ml. La tienda pública admite piezas con código. La caja LAN y los regalos de una pieza excluyen granel. Los pedidos manuales por WhatsApp aceptan granel. En Flutter, la venta usa kg o L y el conteo usa g o ml. Las etiquetas personalizables son para web y escritorio. Flutter conserva A4.
- **Atención.** El titular de Cobrario atiende los casos de los negocios y Wallet. El objetivo de primera respuesta es de una hora para una operación detenida y 24 horas para los demás casos, en tiempo corrido. El escalamiento se gestiona en la bandeja interna. La cobertura por turno, los canales externos y la retención de conversaciones deben acordarse antes del piloto.
- **Actualización.** Antes del despliegue, sincroniza colas y cierra turnos LAN. Haz y verifica un respaldo recuperable. Prueba en una copia la migración y actualiza el servidor y todos los clientes antes de dar de alta productos a granel. El servidor anterior no admite el esquema v3. Una reversión requiere conservar las operaciones posteriores y restaurar una copia compatible en un entorno separado.
- **Validación física.** Imprime una hoja y un rollo a escala real. Escanea muestras desde los equipos que usará el negocio y confirma legibilidad, precio y unidad. Prueba en el dispositivo móvil y en la aplicación de escritorio empaquetada. El piloto usa captura manual y efectivo simulado.
- **Criterio para ampliar el piloto.** Comprueba al cierre que los importes y existencias cuadren por unidad, que las etiquetas se lean y que cada caso urgente tenga responsable. Investiga cualquier diferencia antes de ampliar la operación.
