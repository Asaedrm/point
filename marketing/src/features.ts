// The website describes the public test environment. Keep client support and plan restrictions separate.
export const places = {
  pos: ['Web', 'Escritorio', 'Móvil'],
  computer: ['Web', 'Escritorio'],
  phone: ['Móvil'],
  pair: ['Escritorio', 'Móvil'],
  business: ['App web'],
  wallet: ['Wallet web'],
  access: ['Web', 'Móvil', 'Wallet web'],
  support: ['Web', 'Escritorio', 'Wallet web'],
} as const;
export const tiers = ['Todos los planes', 'Pro y Plus', 'Solo Plus'] as const;
const feature = (
  title: string,
  copy: string,
  options: {
    place?: keyof typeof places;
    tier?: 0 | 1 | 2;
    keywords?: string;
    picture?: string;
    status?: 'En pruebas' | 'Desactivado' | 'Simulación' | 'Acceso restringido';
  } = {},
) => ({
  title,
  copy,
  platforms: places[options.place ?? 'pos'],
  tier: options.tier ?? 0,
  keywords: options.keywords,
  picture: options.picture,
  status: options.status,
  included: !options.status || options.status === 'En pruebas',
});

export const groups = [
  {
    name: 'Venta y caja',
    items: [
      feature(
        'Apertura, arqueo y corte',
        'Elige una sucursal y abre la caja con el fondo del turno. Al cerrar, registra el efectivo contado y revisa la diferencia con el esperado.',
        { keywords: 'cajón cierre turno' },
      ),
      feature(
        'Venta exprés con la cámara',
        'En Vender, enfoca una etiqueta a la vez. Confirma cada lectura en el ticket y usa + para repetir una unidad. Si la cámara está apagada, busca el producto en Catálogo.',
        { place: 'phone', keywords: 'celular escanear código barras móvil', picture: 'venta' },
      ),
      feature(
        'Buscar por nombre, código o categoría',
        'Desde el catálogo, marca productos con la estrella y filtra por favoritos de la sucursal. En una tableta puedes mantener a la vista el ticket y la cámara o el catálogo.',
        { picture: 'catalogo' },
      ),
      feature(
        'Lectores USB y Bluetooth',
        'Usa un lector que funcione como teclado y envíe Enter. En el celular, toca el buscador del catálogo antes de pasar el código.',
        { keywords: 'pistola escáner escanear' },
      ),
      feature(
        'Atajos de teclado',
        'Pulsa F2 para vender, F3 para pausar o retomar y F4 para cobrar. Con Ctrl + K o ⌘ + K puedes buscar otro módulo.',
        { place: 'computer' },
      ),
      feature(
        'Corregir y pausar tickets',
        'Resta unidades o quita varias líneas antes de cobrar. Pausa la venta para atender a otra persona. Al retomarla revisa precios y existencias, porque pausar no reserva productos.',
        { picture: 'escritorio' },
      ),
      feature(
        'Cobro en efectivo y cambio',
        'Elige el importe exacto o escribe cuánto recibiste. Cobrario calcula el cambio. Al confirmar, registra la entrada en caja, descuenta las piezas y genera el ticket.',
        { picture: 'cobro', keywords: 'cobrar pago' },
      ),
      feature(
        'Promociones por producto',
        'En Promociones define el porcentaje, el mínimo de piezas y las fechas. Si coinciden varias ofertas se aplica el mayor descuento válido. El ahorro aparece en el ticket.',
      ),
      feature(
        'Cotizaciones en PDF',
        'Cotiza el carrito por 1 a 30 días sin cobrar ni reservar stock. Pásalo a venta para revisar los precios actuales o usa una cotización anterior como plantilla.',
        { keywords: 'presupuesto' },
      ),
      feature(
        'Apartados, anticipos y abonos',
        'Separa las piezas con el precio acordado, registra los abonos y liquida al entregar. Un encargado o propietario puede cancelar el apartado y reintegrar las unidades y el dinero.',
      ),
    ],
  },
  {
    name: 'Tickets, cambios y devoluciones',
    items: [
      feature(
        'Historial y repetición de venta',
        'Busca un ticket por folio o producto. Repite la compra con precios y existencias actuales. Las unidades ya devueltas y la Wallet del cliente anterior se quedan fuera.',
        { keywords: 'repetir venta' },
      ),
      feature(
        'Descargar o compartir un ticket PDF',
        'Abre el comprobante después de cobrar o desde Historial. El QR de descarga de escritorio y móvil funciona en la misma red durante tres minutos o hasta cerrar la pantalla. En la web, un ticket extenso puede requerir descarga directa.',
        { picture: 'ticket' },
      ),
      feature(
        'Devoluciones completas o parciales',
        'Busca el ticket o lee el QR de cambios del PDF o de Wallet. Elige Todo o Por producto y revisa el importe original. Al confirmar, el efectivo sale de la caja, las piezas vuelven al inventario y solo se pueden devolver las unidades pendientes.',
        { picture: 'devolucion', keywords: 'devolver devolución reembolso' },
      ),
      feature(
        'Cambiar un producto por otro',
        'En Devolución o cambio, selecciona lo devuelto y agrega el reemplazo a precio vigente. Al cambiar un refresco de $20 por una leche de $28.50, quedan $8.50 por cobrar. El nuevo ticket queda ligado al anterior.',
        { keywords: 'cambios' },
      ),
      feature(
        'Permiso para reembolsar',
        'Si eres cajero, pide autorización. El propietario aprueba o rechaza en Modo propietario. La aprobación se usa una sola vez para ese ticket, usuario y caja. El QR por sí solo no autoriza la devolución.',
        { keywords: 'devoluciones' },
      ),
    ],
  },
  {
    name: 'Inventario, compras y existencias',
    items: [
      feature(
        'Alta y edición de productos',
        'En Inventario guarda el nombre, el código, la categoría, el costo, el precio, el mínimo y las existencias. En el celular, escanea el código al crear o editar el producto.',
        { keywords: 'nuevo artículo catálogo' },
      ),
      feature(
        'Categorías sugeridas',
        'Al escribir el nombre, acepta una sugerencia, elige una categoría existente o escribe otra. Si dejas el campo vacío, busca el artículo en Sin categoría. Combina ese filtro con nombre, código o existencias.',
        { keywords: 'clasificar categoría automática' },
      ),
      feature(
        'Clasificar varios productos',
        'En Inventario elige Asignar categoría. Selecciona los productos y revisa el nombre de la categoría antes de aplicarla al grupo.',
        { place: 'computer', keywords: 'categorías por lote' },
      ),
      feature(
        'Más y menos vendidos',
        'Ordena por unidades netas de los últimos 7 o 30 días. Se incluyen los productos sin ventas y se restan las devoluciones en la fecha de la venta original. En móvil, toca la cifra para ver el artículo.',
        { keywords: 'ranking rotación top ventas categoría filtros', picture: 'inventario-movil' },
      ),
      feature(
        'Mínimos y alertas de stock',
        'Revisa las alertas o filtra por stock bajo para decidir qué pedir. En la computadora puedes separar también los productos agotados.',
        { keywords: 'existencias faltantes reponer' },
      ),
      feature(
        'Movimientos y traspasos',
        'Registra entradas y salidas con su motivo. El propietario puede transferir unidades sin lote entre sucursales. Revisa los movimientos para saber qué cambió.',
        { keywords: 'ajustes almacén' },
      ),
      feature(
        'Archivar y recuperar',
        'Retira un producto del catálogo activo sin perder su historial de ventas. Puedes recuperarlo después desde Inventario.',
        { place: 'computer' },
      ),
      feature(
        'Conteo físico',
        'Escanea una unidad por lectura o escribe la cantidad exacta, incluido cero. Revisa las diferencias antes de confirmar. Los renglones sin contar conservan sus existencias.',
        { keywords: 'auditar ajuste inventario' },
      ),
      feature(
        'Etiquetas de barras',
        'Genera un PDF A4 con nombre, precio y código Code 128. Elige hasta 100 copias por producto y 500 en total. Imprime al tamaño original.',
        { keywords: 'imprimir precio código' },
      ),
      feature(
        'Lotes, caducidades y mermas',
        'Asigna existencias a un lote. Recibe una alerta cuando falten siete días o menos. La caja prioriza los lotes próximos a vencer y bloquea los vencidos. Registra las mermas para ajustar unidades y costos en Finanzas.',
        { keywords: 'vencimiento caducidad pérdidas' },
      ),
      feature(
        'Compras y proveedores',
        'Crea un pedido de varios productos. Al recibirlo se actualizan las existencias, el costo unitario y los movimientos. Cancelar un pedido pendiente deja el inventario intacto.',
      ),
      feature(
        'Reabastecimiento',
        'Proyecta la compra para 7, 14 o 30 días a partir de las ventas netas de las últimas dos semanas. Revisa la sugerencia, que descuenta existencias y compras pendientes, antes de crear la orden.',
        { keywords: 'reposición pronóstico faltantes' },
      ),
    ],
  },
  {
    name: 'Reportes y finanzas',
    items: [
      feature(
        'Resumen de ventas',
        'Consulta ingresos, ticket promedio, artículos destacados y avisos de inventario. En la computadora puedes comparar el avance del día, semana o mes con el periodo anterior.',
        { picture: 'web', keywords: 'dashboard estadísticas' },
      ),
      feature(
        'Ventas por día y hora',
        'En Inventario elige el periodo, la categoría o el producto. Cruza el día de la semana con la hora local. Pro llega a 90 días y Plus a 365. Sin sincronizar, las cifras locales pueden estar incompletas.',
        { tier: 1, picture: 'tendencias', keywords: 'gráficas métricas tendencias horario pico' },
      ),
      feature(
        'PDF de métricas de inventario',
        'Guarda los resultados del periodo elegido para revisar las unidades vendidas por producto, día y hora. En móvil puedes compartir el PDF desde Días y horas.',
        { tier: 1, keywords: 'descargar reportes imprimir' },
      ),
      feature(
        'PDF de métricas del negocio',
        'En Inventario selecciona Informe PDF. Verás ventas netas, número de tickets, ticket promedio y devoluciones de toda la sucursal. Los filtros solo se aplican al análisis de productos.',
        { place: 'computer', tier: 1, keywords: 'descargar reportes imprimir' },
      ),
      feature(
        'Exportación CSV',
        'Descarga el historial de ventas o el inventario con sus filtros para revisarlo en una hoja de cálculo. Si ves un aviso de historial parcial, comprueba el periodo antes de usar las cifras.',
        { place: 'computer', keywords: 'excel descargar exportar', picture: 'inventario' },
      ),
      feature(
        'Gastos y rentabilidad',
        'Registra gastos por concepto y categoría. Consulta ventas netas, costo de mercancía, mermas y utilidad estimada. Registrar un gasto no retira efectivo de la caja.',
        { keywords: 'finanzas beneficios ganancias' },
      ),
      feature(
        'Conciliación por día y caja',
        'Compara los cobros y las devoluciones de cada día con el efectivo contado, sin incluir el fondo inicial. Guarda la revisión y comprueba las diferencias. Los reportes bancarios son de ejemplo.',
        { keywords: 'depósito conciliacion' },
      ),
      feature(
        'Asistente de negocio',
        'Pregunta por ventas, inventario y reposición. El asistente responde con reglas locales y los datos disponibles en ese dispositivo.',
        { keywords: 'asistente IA inteligencia artificial' },
      ),
      feature(
        'Panel del propietario',
        'Abre Mi negocio para revisar ventas de hoy, semana y mes, tickets, cajas abiertas y alertas de cada sucursal. Los avisos de cambios y el botón Actualizar permiten consultar las novedades.',
        { place: 'business', keywords: 'dashboard indicadores' },
      ),
      feature(
        'Comparar sucursales',
        'En Mi negocio elige 7, 30, 90 o 365 días. Revisa los tickets de cada sucursal y compara las ventas netas con el importe del periodo anterior.',
        { place: 'business', tier: 2, keywords: 'comparativa varias tiendas locales' },
      ),
    ],
  },
  {
    name: 'Tienda, pedidos y Wallet',
    items: [
      feature(
        'Tienda personalizada',
        'En Tienda en línea elige Personalizar tienda. Cada sucursal puede tener su propia dirección web, logotipo, portada, colores y horarios. Publica solo la ubicación y el contacto que quieras compartir.',
        { tier: 2, keywords: 'tienda en línea online subdominio marca dirección web' },
      ),
      feature(
        'Publicar el catálogo y recibir pedidos',
        'Selecciona los productos, abre la tienda y comparte el enlace en redes o imprime el QR. El catálogo usa el inventario de la sucursal. Puedes pausar las ventas en línea cuando lo necesites.',
        { tier: 2, keywords: 'tienda en línea online catálogo pedidos QR' },
      ),
      feature(
        'Visitas y pedidos de la tienda',
        'Consulta qué productos interesan más a tus clientes, cuántas visitas se convierten en pedidos y cuánto vendes en línea. Compara periodos y sucursales.',
        { tier: 2, keywords: 'estadísticas conversión tienda en línea métricas' },
      ),
      feature(
        'Comprar en la tienda de una sucursal',
        'Abre el enlace de una tienda Plus y prepara tu pedido sin crear una cuenta. La web aparta las unidades durante 15 minutos. Espera la confirmación del negocio antes de ir a recoger.',
        { place: 'wallet', tier: 2, keywords: 'compra online en línea' },
      ),
      feature(
        'Seguir un pedido anterior',
        'Vuelve al enlace desde el navegador donde hiciste tu pedido para consultar su avance. Puedes seguirlo aunque el negocio cambie de plan.',
        { place: 'wallet', keywords: 'historial seguimiento folio' },
      ),
      feature(
        'Preparar, cobrar y entregar',
        'En Pedidos prepara las solicitudes recibidas y márcalas como listas para recoger. Escanea cada unidad, verifica el folio y cobra en efectivo al entregar. Los pedidos anteriores siguen disponibles en cualquier plan.',
        { keywords: 'recogida pedidos' },
      ),
      feature(
        'Vincular la compra a Wallet',
        'Escanea el QR personal o busca el celular antes de cobrar. También puedes vender sin identificar al cliente. La vinculación requiere red y el PIN solo se introduce en Wallet.',
        { keywords: 'cliente datos personales' },
      ),
      feature(
        'Cartel QR de mostrador',
        'Imprime o comparte el cartel que abre Wallet. En la computadora se encuentra en Configuración. En móvil, toca el QR de Wallet en Resumen o Vender.',
        { keywords: 'registro póster imprimir' },
      ),
      feature(
        'Mis tickets y gastos',
        'Desde Wallet busca compras de distintas tiendas, revisa tu gasto mensual y descarga comprobantes. En un navegador compatible puedes instalar Wallet y consultar los últimos tickets guardados sin conexión.',
        { place: 'wallet', keywords: 'PWA sin internet historial comprador' },
      ),
      feature(
        'Puntos y recompensas',
        'Define cuánto suma un punto y elige un regalo y una meta. Consulta el saldo del comprador por QR o celular. Canjear requiere red y descuenta una unidad del regalo.',
        { keywords: 'fidelización lealtad' },
      ),
      feature(
        'Garantías y solicitudes',
        'Define los días de cobertura y las condiciones por producto. Revisa el ticket y registra la solicitud. Aceptar una garantía no genera un reembolso automático.',
        { keywords: 'reclamos cobertura' },
      ),
      feature(
        'Beneficios del cliente',
        'En Puntos y garantías consulta tu saldo, los regalos disponibles y las coberturas. Presenta el QR del ticket para cambios y devoluciones, o tu QR personal para canjear puntos.',
        { place: 'wallet', keywords: 'fidelización comprador' },
      ),
    ],
  },
  {
    name: 'Conexión y dispositivos',
    items: [
      feature(
        'Vender sin internet en un equipo',
        'Inicia sesión con red, sincroniza y espera a ver Al día. Durante un corte, registra ventas en efectivo con la información local mientras siga vigente la sesión. Conserva el equipo y la sesión hasta confirmar el envío de los pendientes.',
        { keywords: 'offline sin conexión modo local' },
      ),
      feature(
        'Recuperar la conexión',
        'Al volver la red, revisa Sincronización. Los folios provisionales se confirman al validar precios, permisos y existencias. Si dos cajas vendieron la última pieza, resuelve el conflicto antes de continuar.',
        { keywords: 'pendientes sincronizar offline sin internet' },
      ),
      feature(
        'Celular como lector de PC',
        'En la app de escritorio selecciona Vincular celular. Desde Lector PC escanea el QR temporal en la misma red. El teléfono envía códigos para vender, capturar productos o contar. El cobro se hace en la computadora.',
        { place: 'pair', keywords: 'wifi wi-fi red local escáner cámara sin internet' },
      ),
      feature(
        'Caja compartida por Wi-Fi',
        'Con internet, prepara la app de escritorio y el celular Android. Lee el QR temporal en la misma red local. Si se corta internet, puedes vender en efectivo. La computadora debe seguir encendida con Cobrario abierto para gestionar existencias y tickets. Si pierdes la red local, la venta móvil se detiene. Reconecta y escanea de nuevo para recuperar la sesión. Cierra con internet.',
        {
          place: 'pair',
          tier: 2,
          status: 'En pruebas',
          keywords: 'wifi red local sin conexión offline interconexión LAN',
        },
      ),
      feature(
        'Apariencia y pantallas',
        'Cambia entre tema claro y oscuro. La caja adapta el catálogo y el ticket a la pantalla. En una tableta puedes girar el dispositivo sin abandonar la venta.',
        { keywords: 'modo oscuro tablet' },
      ),
    ],
  },
  {
    name: 'Equipo, acceso y suscripción',
    items: [
      feature(
        'Personal, cajas y sucursales',
        'El propietario administra cuentas, sucursales y permisos. El encargado gestiona inventario y operación. El cajero vende, atiende pedidos y solicita autorización para devoluciones y cambios.',
        { keywords: 'rol roles equipo usuario contraseña' },
      ),
      feature(
        'Auditoría y autorizaciones',
        'En Modo propietario revisa las solicitudes del personal. En Auditoría consulta quién realizó cada movimiento y en qué sucursal.',
        { keywords: 'bitácora seguimiento' },
      ),
      feature(
        'Huella o rostro',
        'En un dispositivo compatible, activa el acceso biométrico al iniciar sesión. Si la sesión vence, vuelve a entrar con tu contraseña y conexión.',
        { place: 'phone', keywords: 'seguridad face id biometría' },
      ),
      feature(
        'Planes y suscripción',
        'Como propietario abre Configuración en la computadora o Más en el celular. Elige el plan e ingresa un cupón si lo tienes. Revisa el total antes de activar la prueba. Puedes volver a Esencial.',
        { keywords: 'suscribirse descuento meses gratis' },
      ),
      feature(
        'Ayuda y seguimiento',
        'Abre Ayuda en la aplicación web, en escritorio o en Wallet web para crear un caso y consultar la respuesta. Desde el celular puedes entrar por el navegador.',
        { place: 'support', keywords: 'soporte caso contacto solicitar ayuda' },
      ),
    ],
  },
  {
    name: 'Límites de la prueba',
    items: [
      feature(
        'Tarjetas y pagos divididos',
        'El entorno de pruebas admite ventas simuladas en efectivo. Algunas capturas muestran tarjeta, SPEI, NFC o pago mixto del simulador. Ninguna de estas opciones mueve dinero.',
        { status: 'Desactivado', keywords: 'transferencia Mercado Pago terminal Point' },
      ),
      feature(
        'Facturación fiscal',
        'Los tickets son comprobantes de venta. La factura de demostración no está disponible en la prueba pública y no tiene timbrado ni validez fiscal.',
        { status: 'Desactivado', keywords: 'factura CFDI SAT' },
      ),
      feature(
        'Mensajes de WhatsApp',
        'La demostración permite ver un mensaje de ejemplo. No se envía al comprador ni a proveedores desde Cobrario.',
        { status: 'Simulación', keywords: 'chat pedidos' },
      ),
      feature(
        'Registro y recuperación de negocios',
        'El alta de un negocio por correo requiere un destinatario autorizado en el piloto. Para recuperar el acceso, usa tu clave de recuperación o el correo si está habilitado.',
        { status: 'Acceso restringido', place: 'pos', keywords: 'identidad contraseña' },
      ),
      feature(
        'Acceso a Wallet',
        'Usa una cuenta de prueba habilitada. Las opciones de verificación por correo, SMS, Google, Apple o llave de acceso dependen de la configuración del entorno.',
        { status: 'Acceso restringido', place: 'wallet', keywords: 'identidad passkey contraseña' },
      ),
    ],
  },
];
