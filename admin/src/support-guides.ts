// Each public guide is also the starting point for a case and an editable reply.
// Never add internal diagnostics, account information or secrets to this copy.
export const guides = {
  pos: {
    name: 'Cobros y caja',
    title: 'No puedo cobrar una venta',
    help: 'En Cajas, comprueba que tu caja esté abierta en la sucursal correcta. Tras un corte, vuelve con la misma cuenta en el mismo equipo. Revisa Historial y Sincronización antes de cobrar un ticket recuperado.',
    ask: 'Indica en qué paso se detiene la venta y si aparece un ticket en Historial.',
  },
  payments: {
    name: 'Pagos y conciliación',
    title: 'El pago y la venta no coinciden',
    help: 'Si la terminal no responde, evita cobrar otra vez, incluso en efectivo. En Revisar cobro consulta la misma orden. Compara importe, hora y folio en la terminal y en Historial. Si hay un cargo sin ticket, conserva la referencia y pide ayuda.',
    ask: 'Indica el método de pago, la hora aproximada y el estado que muestra la caja. Omite datos bancarios.',
  },
  returns: {
    name: 'Cambios y devoluciones',
    title: 'No puedo devolver un producto',
    help: 'Abre el ticket original en la sucursal de venta. Revisa las cantidades ya devueltas. Si se requiere aprobación, pide al encargado revisar la solicitud y vuelve a la misma caja para confirmarla.',
    ask: 'Indica si fue una devolución parcial, un cambio o una solicitud de autorización.',
  },
  stock: {
    name: 'Inventario, conteo y lotes',
    title: 'El producto no aparece o tiene menos existencias',
    help: 'Quita los filtros de Inventario y busca por nombre, incluso si el artículo no tiene código. Revisa archivados, lotes vencidos, mermas y reservas. Compara Movimientos con el conteo físico antes de ajustar.',
    ask: 'Describe la última entrada, salida o transferencia y la cantidad que esperabas encontrar.',
  },
  labels: {
    name: 'Códigos y etiquetas',
    title: 'El lector no reconoce la etiqueta',
    help: 'En Inventario, abre el producto y verifica su código. Si falta, genera uno y guarda el producto. En Etiquetas revisa la vista previa, imprime una muestra al 100 % y prueba el lector antes de imprimir el lote.',
    ask: 'Indica el tamaño de etiqueta, el modelo de lector y si puedes buscar el artículo por nombre.',
  },
  bulk: {
    name: 'Venta a granel',
    title: 'El precio por peso o volumen no coincide',
    help: 'Comprueba si el precio del producto está por kilogramo o por litro. Para vender 375 gramos captura 0.375 kg. Para medio litro captura 0.5 L. Revisa la cantidad y el importe en el ticket antes de cobrar.',
    ask: 'Indica la unidad, el precio por kg o L y la cantidad que ingresaste.',
  },
  purchases: {
    name: 'Compras y reabastecimiento',
    title: 'La compra no se refleja en el inventario',
    help: 'Abre Compras y revisa el estado del pedido al proveedor antes de crear otro. Al recibirlo se actualizan las existencias y el costo. Reabastecimiento descuenta las compras pendientes de la sugerencia.',
    ask: 'Indica si el pedido está pendiente, recibido o cancelado y qué cambio falta en Movimientos.',
  },
  sales: {
    name: 'Promociones, cotizaciones y apartados',
    title: 'Cambió el precio o la disponibilidad al retomar la venta',
    help: 'Revisa las fechas y el mínimo de la promoción. Una cotización o venta en pausa deja las existencias disponibles. Un apartado reserva unidades y conserva el precio. Revisa los abonos antes de liquidarlo.',
    ask: 'Indica si retomaste una venta, una cotización o un apartado y qué diferencia encontraste.',
  },
  store: {
    name: 'Tienda en línea',
    title: 'La tienda o el catálogo no se ven en línea',
    help: 'Revisa que Plus esté vigente y la sucursal esté publicada. Comprueba el horario y los artículos disponibles en el catálogo. Abre el enlace de la tienda desde otro navegador para revisar la vista del comprador.',
    ask: 'Indica si falla el acceso a la tienda completa o solo falta un artículo.',
  },
  orders: {
    name: 'Pedidos y recogida',
    title: 'No puedo preparar o entregar un pedido',
    help: 'En Pedidos revisa la sucursal, el estado y los artículos reservados. Comprueba las cantidades al escanear y revisa el Historial antes de volver a cobrar una entrega.',
    ask: 'Indica en qué estado está el pedido y si faltan productos por escanear.',
  },
  wallet: {
    name: 'Wallet y tickets',
    title: 'El comprador no encuentra su ticket digital',
    help: 'Comprueba si la Wallet estaba vinculada al confirmar la venta. Revisa en Historial si hay una entrega pendiente y comprueba la conexión. Para compartir otra copia utiliza el PDF del ticket existente.',
    ask: 'Indica si hubo vinculación, si la venta aparece en Historial y si sigue pendiente la entrega. Omite el PIN y el celular.',
  },
  benefits: {
    name: 'Recompensas y garantías',
    title: 'Los puntos o la cobertura no coinciden',
    help: 'Revisa el programa de la sucursal de compra y las devoluciones del ticket. Las garantías conservan las condiciones de la venta original. Aceptar una garantía y devolver el pago son operaciones separadas.',
    ask: 'Indica si la diferencia apareció al vender, al canjear o después de una devolución.',
  },
  access: {
    name: 'Acceso y seguridad',
    title: 'No puedo entrar o verificar mi cuenta',
    help: 'Revisa el identificador del negocio y el usuario. Para verificación en dos pasos activa la hora automática del teléfono. Si alcanzaste el límite de intentos, espera un minuto antes de volver a entrar.',
    ask: 'Indica si el problema ocurre al entrar, verificar o recuperar el acceso. Omite contraseñas y códigos.',
  },
  staff: {
    name: 'Equipo, permisos y sucursales',
    title: 'Falta una función para un integrante del equipo',
    help: 'Desde una cuenta de propietario revisa en Equipo que el usuario esté activo y tenga asignada la sucursal correcta. Revisa el rol y los permisos individuales. Tras guardar, pide a la persona que vuelva a entrar. El cajero solo ve sus ventas.',
    ask: 'Indica el rol, la sucursal y qué acción no aparece. Omite nombres y accesos del personal.',
  },
  devices: {
    name: 'Dispositivos, lector y avisos',
    title: 'No funciona la cámara, el lector o una notificación',
    help: 'Revisa los permisos del navegador y del equipo. Para vincular el celular como lector usa la misma red de confianza que la computadora. Para notificaciones revisa Avisos del negocio, el permiso y el cupo del plan.',
    ask: 'Indica el tipo de dispositivo y si falla en la aplicación o en el navegador.',
  },
  sync: {
    name: 'Sincronización y caja local',
    title: 'Dos equipos muestran ventas o existencias distintas',
    help: 'Verifica la conexión y la sucursal. En Caja local sincroniza primero la computadora del turno. Si quedan pendientes, guarda una copia en Sincronización y pide ayuda. Conserva la sesión y los datos del equipo hasta confirmar cada movimiento.',
    ask: 'Indica qué equipo tiene cambios pendientes, si usas Caja local y cuándo se sincronizó por última vez.',
  },
  reports: {
    name: 'Reportes, finanzas y facturación',
    title: 'Los importes de mi reporte no coinciden',
    help: 'Compara el mismo periodo, sucursal y filtros en el panel, el asistente y el informe. Finanzas ajusta la venta original por devoluciones. Conciliación usa el día del movimiento. Para facturación parte del ticket en Historial.',
    ask: 'Indica los dos informes o documentos que estás comparando y el periodo seleccionado. Omite datos fiscales.',
  },
  plan: {
    name: 'Suscripción y cupones',
    title: 'No encuentro una función de mi plan',
    help: 'Desde la cuenta de propietario abre Configuración y revisa Planes y suscripción. Comprueba el plan vigente y la fecha del próximo cambio. Si usas un cupón, verifica su vigencia y el plan al que aplica.',
    ask: 'Indica el plan que aparece y qué función intentas usar. Omite el código del cupón.',
  },
  other: {
    name: 'Otro',
    title: 'Necesito ayuda con otra función',
    help: 'Anota el módulo, la hora aproximada, el dispositivo y el último paso que sí funcionó. Conserva los cambios pendientes mientras revisamos el problema.',
    ask: 'Indica qué intentabas hacer, qué esperabas y qué ocurrió.',
  },
};
export type Topic = keyof typeof guides;
export const topics = Object.keys(guides) as Topic[];
