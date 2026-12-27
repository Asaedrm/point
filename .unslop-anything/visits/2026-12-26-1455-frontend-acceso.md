# Point · Revisión de frontend y acceso

La persona que vuelve a la caja con una sesión protegida ya puede identificarse sin pasar por el formulario. En Wallet, la llave aparece antes del celular y el PIN en navegadores compatibles.

## Alcance y criterio

Revisión de aplicaciones con código fuente en Angular y Flutter. Se analizaron 164 archivos de caja, Wallet, Admin, páginas auxiliares y móvil. Las pruebas de uso se centraron en entrar, recuperar el acceso, volver a una sesión y cobrar. Se usaron Unslop de Damir Sokolovsky, Unslop Anything y Web Design Guidelines de Vercel.

- **Producto**. Caja e inventario para el personal de tienda, panel para el propietario y tickets para sus clientes.
- **Uso**. Volver al mostrador con una mano o trabajar con teclado.
- **Carácter**. Directo, sereno y preciso.
- **Énfasis**. El azul identifica la acción principal. Los avisos de error incluyen texto.
- **Identidad**. Se mantienen el símbolo de capas de Point, DM Sans en web, la tienda y el ticket con QR.

Se tomaron como referencia el acceso con contraseña, huella o rostro de [BBVA México](https://www.bbva.mx/personas/landings/04/cud1.html) y la opción de activar biometría que documenta [Nu México](https://blog.nu.com.mx/productos-nu/dudas-sobre-productos-nu/contactar-soporte-nu-app-bloqueada/). La verificación sigue a cargo de los mecanismos existentes de Point.

## Hallazgos y cambios

| Ubicación | Qué se observó y qué se hizo |
| --- | --- |
| mobile/lib/pos_views.dart:328 | Una sesión protegida mostraba también tres campos, el alta biométrica y los proveedores. Ahora se puede retomar la sesión, abrir el formulario con un toque o retirar la biometría con confirmación. Si no hay sensor, se muestra el formulario. |
| mobile/lib/pos_views.dart:866 | El bloqueo al volver a la app no admitía desplazamiento. Se reutilizó la vista de acceso con área segura, desplazamiento y error anunciado. Cancelar y volver atrás mantienen el bloqueo. |
| mobile/lib/access_pages.dart:265 | A 320 px con texto al 200 % se cortaban identificador y contraseña. Con texto grande las etiquetas se muestran sobre los campos y pueden ocupar varias líneas. |
| wallet/src/access.html:50 | El acceso con llave aparecía después de cuatro paradas del teclado en el formulario. Es el primer control del formulario compatible, conserva el PIN visible y muestra el error junto a la llave. No presupone una llave registrada. |
| src/app/point-access.html:192 | Se aclaró qué identificador pide la caja y se situó la instrucción de Google y Apple antes de los botones. La opción de mostrar contraseña tiene foco visible. |
| admin/src/owner.html:39 | El propietario puede revisar y volver a ocultar la contraseña. El campo vuelve a ocultarse al enviar. Se mantuvo separado el acceso de demostración. |
| admin/src/admin.css:305 | El buscador anulaba el contorno de foco. Se restauró el estilo compartido y se simplificaron las etiquetas de navegación. |
| src/app/dashboard.html:140 | Los encabezados de tabla medían 4,46 a 1 de contraste. Se reutilizó el gris del tema. También se ajustó el contraste de los indicadores de Admin. |
| src/app/point-access.css:219 y wallet/src/access.css:171 | Varios enlaces de acceso medían 20 px de alto. Los de recuperación y registro tienen ahora al menos 32 px. Se respetan las preferencias de movimiento reducido. |
| wallet/src/wallet.html:102 | El desglose dependía del clic en la tarjeta exterior. El botón controla la acción y conserva la superficie de clic. Se comprobó con Intro y ratón. |
| wallet/src/styles.css:458 | El método de pago «Transferencia» se cortaba a 320 px. El texto admite otra línea y gana contraste al señalar el ticket. |

## Resultado de la revisión

Valoración de los recorridos examinados, de **18/24 a 21/24**. Las puntuaciones son una apreciación de diseño.

| Criterio | Antes | Después | Evidencia |
| --- | ---: | ---: | --- |
| Recorrido | 3 | 4 | Acceso directo con biometría activada o llave y alternativa disponible. |
| Información | 3 | 3 | La demo se identifica. El navegador informa de compatibilidad y no garantiza que haya una llave. |
| Adaptación | 3 | 3 | Teclado, temas y tamaños comprobados. Falta hardware móvil. |
| Estados | 3 | 4 | Cancelación, sesión vencida, reintento, sensor ausente y revocación probados. |
| Accesibilidad | 2 | 3 | El texto ampliado y el foco mejoraron. Queda la validación con lector de pantalla. |
| Identidad | 4 | 4 | Siguen visibles la caja, las sucursales, el ticket y el QR propios de Point. |

Se conservaron las tarjetas y la paleta. No se añadieron colores decorativos, secciones ni animaciones. La revisión visual independiente reconoció la misma familia y recomendó nombrar el destino. Se aplicó a la caja y al texto sobre tickets y garantías. En móvil con texto grande se priorizó la lectura completa y el desplazamiento sobre reducir el tipo para mostrar todo de una vez.

## Comprobaciones

- Chrome con datos aislados. Se recorrieron 27 módulos de caja, 11 de Admin y las cuatro pestañas de Wallet a 375, 768 y 1280 px. Los accesos, las pantallas principales y las páginas auxiliares se midieron también a 320, 640 y 1920 px, en claro y oscuro. No se detectó desbordamiento horizontal de página en esas medidas.
- Compilación de las tres aplicaciones, caja de distribución y panel de propietario. Pasaron las pruebas de Admin, temas, venta, disposición del ticket y acceso de caja. Con base temporal se probaron alta, vinculación, recuperación, rechazo de contraseñas y PIN anteriores y registro, uso por teclado y revocación de una llave virtual.
- Flutter. Pasaron 15 pruebas de acceso, biometría, temas y tablet, además del análisis estático de los tres archivos modificados. Se renderizaron widgets a 320, 375 y 768 px, en ambos temas, con y sin sesión protegida.
- Se conservaron 36 enlaces, 222 campos, 863 manejadores, 4 identificadores de prueba, 15 identificadores y la ruta que reconoce el detector. Las 77 señales iniciales pasaron a 73. Incluyen sombras de ilustraciones, puntos con texto, listas por medir, estilos globales de foco, el bloqueo intencional de la navegación atrás y datos de demostración. El contraste automático del logo blanco de Admin sobre blanco es un falso positivo por la ilustración azul situada detrás.
- Capturas locales en las carpetas de trabajo ignoradas por Git. Comparar [caja móvil antes](../../.tools/ui-polish/before/mobile-true-375-light.png) y [después](../../.tools/ui-polish/final/mobile-true-375-light.png), [Wallet antes](../../.tools/ui-polish/before/wallet-375-light.png) y [después](../../.tools/ui-polish/final/wallet-375-light.png).

**Pendiente de comprobación**. Face ID y huella en hardware real, lector de pantalla, zoom real del navegador al 200 % y todas las combinaciones de diálogos. Se probó el ancho equivalente de 640 px y el texto de Flutter al 200 %. Google y Apple se probaron con respuestas simuladas. Rendimiento sin perfilar. Conviene medir las listas largas de Flutter y el catálogo de src/app/app.html:477 con inventarios grandes. Las columnas táctiles de la gráfica de Admin son estrechas a 375 px y conservan la alternativa de flechas de teclado en admin/src/charts.html:47.

## Textos revisados

- mobile/lib/pos_views.dart:105 · «Acceso biométrico cancelado.» → «Cancelaste el acceso. Inténtalo de nuevo o usa tu contraseña.» Explica cómo continuar.
- mobile/lib/pos_views.dart:217 · Antes la retirada era inmediata. Se añadieron «¿Quitar el acceso biométrico?», «Para volver a abrir la caja en este dispositivo tendrás que iniciar sesión.», «Cancelar» y «Quitar acceso» para evitar una baja accidental.
- mobile/lib/pos_views.dart:331 · Para una sesión protegida, «Iniciar sesión» → «Volver a la caja». Se añadieron «Confirma tu identidad para continuar tu sesión.» y «Usar contraseña» para distinguir el reingreso.
- mobile/lib/pos_views.dart:376 · «Accede a la caja y al inventario de tu negocio.» → «Caja e inventario de tu negocio». Reduce la altura en teléfonos pequeños. Se reutilizó «Biometría no disponible. Usa tu contraseña.» si falta el sensor.
- mobile/lib/pos_views.dart:856 · «No se pudo desbloquear. Reintenta o inicia sesión con tu contraseña.» → «No se pudo desbloquear. Inténtalo de nuevo o cierra la sesión para usar tu contraseña.» Se añadió «Confirma tu identidad para volver a la caja.» para el bloqueo.
- src/app/point-access.ts:13 · «Iniciar sesión» → «Entrar a la caja» en el encabezado. Se quitó «Usa los datos de acceso de tu equipo.» por redundancia.
- src/app/point-access.html:192 y admin/src/owner.html:39 · «Negocio» → «Identificador del negocio». El propietario también ve el ejemplo «mi-tienda» y las opciones «Mostrar» y «Ocultar».
- src/app/point-access.html:335 · «Escribe tu negocio y usuario antes de continuar.» → «Solo necesitas tu negocio y usuario.» Aclara los datos para continuar con otra cuenta.
- wallet/src/access.html:22 · «Todos tus tickets en un solo lugar.» → «Tus tickets y garantías». «Presenta tu QR al pagar y consulta tus compras, puntos y garantías desde cualquier dispositivo.» → «Presenta tu QR al pagar y consulta tus compras y puntos desde cualquier dispositivo.» Evita la repetición.
- wallet/src/access.html:50 · «Accede a Point Wallet con tu celular y tu PIN.» → «O usa tu celular y PIN de Wallet» cuando hay llave compatible. Se añadieron «Huella, rostro o PIN del dispositivo» y «Verificando…» para distinguir el método y su estado.
- wallet/src/access.html:266 · «Otras formas de entrar» → «O usa tu correo verificado». «Escribe tu celular y elige la cuenta de tu correo verificado.» → «Solo necesitas escribir tu celular.» Se distinguen los proveedores del PIN.
- wallet/src/access.ts:125 · «El acceso se canceló. Inténtalo de nuevo o usa tu PIN.» → «El acceso se canceló. Inténtalo de nuevo o usa tu PIN de Wallet.» Se añadió «No se pudo usar la llave. Inténtalo de nuevo o entra con tu PIN de Wallet.» para otros fallos de la llave.
- admin/src/login.html:11 · «Todo Point en un solo lugar» → «Comercios de Point». «Supervisa ventas, comercios y la actividad de la plataforma desde un solo panel.» → «Consulta las ventas de cada negocio y revisa las alertas de la plataforma.» Indica qué se puede consultar.
- admin/src/login.html:17 · «Accede al panel de administración de Point.» → «Prueba el panel con la cuenta de demostración.» Distingue el entorno de prueba.
