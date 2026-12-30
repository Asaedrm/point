# Operación de Cobrario Admin

[Cobrario Admin](https://admin.cobrario.com/) es exclusivo del titular de la plataforma. La versión conectada usa `admin/src/production.ts`. Sigue los pasos de [primer ingreso y recuperación](../ACCESO.md#primer-ingreso-del-titular). Tras verificar el autenticador se abre **Resumen**. El enlace [Admin → Soporte](https://admin.cobrario.com/#soporte) abre la bandeja de casos.

El propietario y el personal trabajan en [App](https://app.cobrario.com/). Los equipos que todavía están en [Caja](https://caja.cobrario.com/) pueden consultar sus casos desde allí. Los compradores usan [Wallet](https://wallet.cobrario.com/). Revisa el [plan piloto y la vuelta a Caja](../ACCESO.md#cambio-voluntario-de-caja-a-app) antes de cambiar un equipo.

## Resumen de plataforma

Solo la cuenta con [permiso de plataforma](#permiso-de-plataforma-y-descuentos) puede consultar `GET /api/pos/platform/summary`. La API rechaza consultas con parámetros y entrega los totales de todos los comercios elegibles, aunque el directorio tenga varias páginas. **Actualizar** solicita una lectura nueva. Con el resumen visible y conectado, la consulta se repite cada minuto.

| Sección | Cómo leerla |
| --- | --- |
| Ventas de membresías | Filtra los pagos importados por plan y fecha UTC. Incluye el importe cobrado, reembolsos, neto, número de pagos y promedio neto por pago. El [reporte de cobros](#reporte-de-cobros-de-membresías) distingue las activaciones de prueba. |
| Membresías por plan | Cada negocio con propietario activo cuenta una vez en Esencial, Pro o Plus, aunque tenga varias sucursales o ninguna tienda en línea. Se excluyen los negocios de las cuentas de plataforma y soporte. Un cambio programado cuenta al entrar en vigor. **Planes de prueba** indica activaciones simuladas. |
| Tiendas en línea | Cuenta las tiendas configuradas por sucursal. Muestra el porcentaje de activas y el desglose de activas, pausadas, sin publicar, en gracia, con Plus vencido y suspendidas. **Ver directorio** abre la administración de tiendas. |
| Actividad de tiendas | Elige **Visitas** o **Pedidos** y los últimos 30, 90 o 180 días. Mueve el puntero o usa las flechas del teclado sobre la gráfica para consultar un día. El corte es UTC y el día actual está incompleto. El periodo solo cambia esta sección. Los pedidos por cada 100 visitas se calculan cuando hay visitas. Una visita puede corresponder a una recarga. |
| Concentración de negocios | Selecciona una entidad en el mapa o en la lista para consultar el rango de negocios participantes. **Sin datos visibles** puede indicar un grupo pequeño. |
| Operación de Cobrario | Muestra las ventas netas sincronizadas en MXN, los comprobantes con importe neto positivo y su importe promedio en 30 días. El encabezado cuenta cada negocio con al menos uno de esos comprobantes una vez, aunque venda en varias sucursales. Incluye las cuentas y los comprobantes acumulados de Wallet y los canjes de los últimos 30 días. |
| Atención por canal | Compara los casos de comercios y Wallet por atender o en espera, de cualquier fecha. El tiempo medio hasta la primera respuesta considera los casos creados en los últimos 30 días que ya recibieron respuesta. **Abrir soporte** lleva a la bandeja. |

Los planes y las tiendas se cuentan al consultar el resumen. El periodo de 30 días de **Operación de Cobrario** incluye el día actual en UTC. Las ventas de los comercios descuentan las devoluciones registradas. El contador de casos por atender reúne los abiertos de comercios y Wallet.

## Reporte de cobros de membresías

En **Resumen → Ventas de membresías** el titular puede consultar los pagos importados de Pro y Plus. **Sin cobros registrados** indica que aún no se ha registrado ningún pago. Los pagos no se sincronizan con una pasarela. Importar registra cobros ya recibidos, sin cobrar, facturar, renovar ni activar planes. El reparto de membresías vigentes y los tickets de los comercios son independientes.

1. Abre **Importar CSV** y descarga la plantilla. Usa de 1 a 250 pagos por archivo, hasta 128 KiB. Guarda el CSV en UTF-8, con coma o punto y coma. Conserva el encabezado y el orden de las columnas.
2. Comprueba los totales del archivo y abre **Revisar movimientos** para inspeccionar el detalle antes de confirmar. La vista previa incluye todas las filas. Al guardar, el servidor devuelve cuántos pagos agregó, actualizó y dejó sin cambios.
3. Selecciona Pro, Plus o ambos y el periodo. Puedes elegir hoy, 7, 30 o 90 días, mes actual o anterior, año en curso, todo el historial o dos fechas inclusive. La fecha de corte es la del servidor en UTC. Cada barra agrupa uno o varios días según el periodo. Usa el puntero o las flechas para consultar el importe.
4. **Exportar CSV** descarga el resultado diario por plan, sin referencias ni identificadores de negocio. El promedio neto divide lo cobrado menos los reembolsos entre todos los pagos del periodo, incluidos los devueltos por completo. Una renovación con referencia distinta cuenta como otro pago.

| Columna | Contenido |
| --- | --- |
| `referencia` | Identificador único de la transacción, estable en reintentos. Hasta 128 letras o números ASCII y los signos `._-:/`. Evita datos personales, bancarios y secretos. |
| `negocio` | Identificador del negocio registrado en Cobrario. Para el primer registro del pago debe tener un propietario activo y estar fuera de las cuentas de operación. |
| `fecha_utc` | Día original del cobro, `AAAA-MM-DD`, desde 1970-01-01 hasta hoy. |
| `plan` | `Pro` o `Plus`. |
| `cobrado_mxn` | Importe efectivamente recibido tras descuentos, de 0.01 a 1000000.00 pesos. Usa punto decimal, sin símbolo de moneda ni separadores de miles. |
| `reembolsado_mxn` | Reembolso acumulado del pago en pesos. Escribe 0 si no hubo devolución. |

Una referencia existente solo admite aumentar su reembolso acumulado, hasta el bruto original. El reporte descuenta la devolución del día del cobro. Un archivo con una referencia duplicada, un negocio inválido o un cambio incompatible se rechaza completo. Volver a enviar el mismo archivo no suma pagos. Los cobros históricos se conservan aunque el comercio deje de estar activo.

Con planes de prueba habilitados usa únicamente operaciones ficticias. El servidor separa las importaciones de prueba de las de distribución. Las activaciones simuladas se muestran aparte con su importe simulado y el número de canjes. No forman parte de las ventas importadas.

El portal Admin consulta y guarda el reporte mediante `GET` y `POST /api/pos/platform/membership-sales`, sin parámetros de consulta. El servidor decide el entorno y comprueba la sesión del titular. La consulta devuelve totales diarios por plan y la fecha del último cambio efectivo. El envío usa `payments` con importes enteros en centavos de MXN. El servidor guarda una huella de la referencia y audita el modo y los conteos.

## Mapa interno por estado

**El mapa está en pausa por defecto.** Antes de habilitarlo con datos reales, revisa con asesoría jurídica la finalidad, la facultad de quien autoriza, el aviso simplificado de Caja y el aviso integral. Define el plazo de conservación, la retirada del permiso, la atención de derechos de acceso, rectificación, cancelación y oposición y la comunicación de cambios al aviso. Consulta los artículos 7 y 11 a 16 de la [Ley Federal de Protección de Datos Personales en Posesión de los Particulares](https://www.diputados.gob.mx/LeyesBiblio/pdf/LFPDPPP.pdf).

Una vez revisado y publicado el aviso, configura ambos valores en el servidor y reinicia la API. Caja muestra estos datos antes de pedir autorización.

| Variable | Valor |
| --- | --- |
| `POINT_MAP_PRIVACY_URL` | URL HTTPS versionada del aviso integral que cubre el mapa. Hasta 1024 bytes, sin credenciales ni fragmento. Usa una URL nueva al modificar el aviso. |
| `POINT_MAP_CONTROLLER` | Nombre legal y domicilio del responsable en una línea de hasta 512 caracteres. |

El servidor comprueba el formato. Verifica además que el enlace sea accesible y que el contenido y los datos del responsable sean correctos. Si falta un valor válido, Caja deja de aceptar nuevas autorizaciones para el mapa y el resumen deja de mostrar rangos. Cambiar cualquiera de los dos valores excluye las autorizaciones que ya no coinciden. Poner el mapa en pausa conserva los permisos existentes.

- El propietario [elige el estado en Caja web y autoriza cada sucursal](../ACCESO.md#participación-en-el-mapa). La participación es voluntaria. La aplicación no deduce el estado de la dirección, las indicaciones de recogida ni las coordenadas. La [cartografía](src/mexico-paths.ts) se entrega con la aplicación y se dibuja localmente.
- El servidor guarda la entidad declarada, el negocio, la sucursal, la fecha, la URL y el responsable aceptados en `business_map_consent`. Al retirar la autorización o eliminar el perfil de la sucursal se borra esa fila. La revocación sigue disponible con el mapa en pausa y se refleja en la siguiente consulta. La auditoría registra la acción sin incluir el estado. Considera los respaldos al definir el borrado y evita restaurar permisos revocados.
- Cada negocio cuenta una sola vez por estado, aunque tenga allí varias sucursales participantes. Puede contar en más de un estado. A partir de cinco negocios distintos la API devuelve solo la clave de la entidad y el rango **5–9**, **10–24**, **25–49** o **50+**. El mapa no admite filtros por negocio, plan ni fecha.

El umbral y los rangos son medidas internas para reducir el riesgo de identificación. No garantizan anonimato ni acreditan por sí solos el cumplimiento legal. Mantén el mapa para uso interno y evalúa el riesgo de identificar comercios al comparar lecturas sucesivas o cruzarlas con otras fuentes.

## Candidato local

La base de prueba se crea aparte de los despliegues remotos, dentro de `.tools/point-staging/candidate/`. Nunca se copia esa carpeta a una imagen, a Git ni al servidor. Su propietario local tiene acceso de lectura y escritura. Los datos de acceso están separados en `super-admin.json`, `la-veracruzana.json`, `papel-y-tinta.json` y `wallet.json`. El archivo `runtime.json` contiene la clave de cifrado TOTP local y el identificador del operador. Las cuentas de los comercios y Wallet se generan por alta privada con direcciones ficticias de `example.invalid`. La creación de los datos no prueba la entrega de correo.

| Aplicación | Acceso local | Qué comprobar |
| --- | --- | --- |
| [Admin](http://127.0.0.1:4604/) | Solo el titular de prueba | Autenticador, resumen global, casos, diagnóstico y cupones |
| [App / Caja](http://127.0.0.1:4601/) | Cada comercio | [Mi negocio](http://127.0.0.1:4601/#propietario), pedidos, inventario, ventas y [casos](http://127.0.0.1:4601/#soporte) |
| [Wallet](http://127.0.0.1:4603/) | Comprador ficticio | QR personal, comprobantes y [Ayuda y mis casos](http://127.0.0.1:4603/#soporte) |
| [API](http://127.0.0.1:4602/readyz) | Estado local | Debe indicar `local-staging` |

Para crear un entorno desde cero, en la raíz del repositorio, usa los siguientes comandos. Si existe un candidato, conserva su carpeta y omite los dos comandos de creación. El script rechaza sobrescribir la base o las claves.

```sh
cargo build --manifest-path backend/Cargo.toml --locked --release
bun scripts/release.ts --staging
bun --no-env-file scripts/seed-candidate.ts --local-staging
bun --no-env-file scripts/candidate-labels.ts
bun --no-env-file scripts/serve-candidate.ts
```

El lanzador escucha solo en 127.0.0.1 y reemplaza en memoria los destinos del cliente. Los enlaces de tienda corresponden al Wallet local. Las credenciales de otros entornos no deben introducirse allí. Para validar Brevo se admite un archivo privado con `POINT_BREVO_USER`, `POINT_BREVO_PASSWORD`, `POINT_MAIL_FROM` y `POINT_MAIL_ALLOWLIST`. Solo usa buzones de prueba autorizados. El envío se solicita al iniciar un flujo de verificación.

```sh
bun --env-file=.tools/point-staging/brevo.env scripts/serve-candidate.ts
```

El candidato tiene dos actividades comerciales. La Veracruzana vende abarrotes, tiene dos sucursales y un plan Plus de prueba. Papel y Tinta vende artículos de papelería con el plan Esencial. El conjunto inicial contiene 42 registros de producto, 16 productos públicos en La Veracruzana, catálogo pausado en Papel y Tinta, 14 ventas, dos cortes sin diferencia, dos pedidos listos, dos casos, tres cupones y una cuenta Wallet. Las cantidades cambian al operar. Los enlaces y la composición de los pedidos están en `escenarios.json`. Abre `pedidos.html` para imprimir las etiquetas de prueba. Cada pedido requiere tres escaneos. La reserva se libera al cobrar o cancelar.

## Guías de ayuda y seguimiento

Cada persona pide ayuda en su propio portal con una sesión activa. El folio sirve para buscar el caso. Incluye el paso que falló, el resultado esperado, el mensaje visible y el impacto en la operación. Omite contraseñas, códigos, PIN, datos personales o bancarios, ubicación, enlaces privados y comprobantes completos. El filtro automático solo detecta parte de estos datos.

| Cuenta | Cómo abrir un caso | Quién puede consultar la conversación |
| --- | --- | --- |
| Propietario | En Caja o App pulsa **F1** o **Ayuda y soporte**, elige un tema y pulsa **Pedir ayuda**. Revisa la sucursal antes de **Enviar caso**. | El propietario ve los casos del negocio, incluidos los del equipo. El titular los atiende en Admin. |
| Encargado o cajero | Usa el mismo acceso desde la sucursal asignada. | El empleado solo ve sus casos en esa sucursal. También tienen acceso el propietario y el titular. |
| Comprador | En [Wallet → Ayuda y mis casos](https://wallet.cobrario.com/#soporte) pulsa **Abrir caso**. Elige tema e impacto y pulsa **Enviar caso**. Se requiere una cuenta conectada fuera de la demostración. | Solo la cuenta del comprador y el titular. El caso queda separado de los comercios. |

En el negocio, **Ayuda y soporte → Mis casos** abre la lista. Desde **Guías de ayuda** se puede elegir **Abrir caso sobre este tema**. Por ejemplo, el [enlace local de venta a granel](http://127.0.0.1:4601/#soporte?modulo=bulk) abre el borrador en la aplicación del comercio. En Wallet se vuelve a **Ayuda y mis casos**. Busca el folio o la marca **Nueva respuesta** y abre el hilo. Si la creación de casos de Wallet está en pausa, se pueden leer y responder las conversaciones existentes.

## Flujo de soporte

1. En [Admin → Soporte](https://admin.cobrario.com/#soporte), selecciona **Todos**, **Comercios** o **Wallet**. Busca por folio o asunto y filtra por estado, tema e impacto. Prioriza las operaciones detenidas y la bandeja **Primera respuesta vencida**.
2. **Tomar caso** lo coloca en **A mi cargo**. **Liberar caso** lo deja **Sin asignar**. **Escalar caso** lo mueve a **Escalados** dentro de la misma bandeja privada. Documenta el motivo en una nota interna. El escalamiento no envía mensajes externos.
3. Para un comercio, abre el diagnóstico desde el caso o busca el identificador en **Negocios**. La consulta queda auditada. Revisa pedidos, publicaciones, inventario bajo, turnos locales y actividad reciente. Ante una caja local activa, pide sincronizar al equipo anfitrión. Un caso de Wallet carece de diagnóstico de sucursal. La bandeja no concede acceso a la cuenta del comprador ni permite suplantar a un usuario, modificar existencias o mover dinero.
4. Revisa **Visibilidad** antes de enviar. **Nota interna de soporte** queda fuera del hilo del solicitante. Para responder, elige **Respuesta al negocio** o **Respuesta al comprador de Wallet**. La guía del tema se puede usar como borrador. Selecciona **Por atender**, **En espera de respuesta** o **Resuelto**. Una respuesta posterior del solicitante reabre el caso.
5. Actualiza la conversación si detectas cambios simultáneos. Los envíos tienen control de versión e identificadores de reintento. El límite es de 25 casos abiertos por negocio o cuenta Wallet. Se permiten ocho envíos por minuto por solicitante y 40 operaciones por minuto para el titular entre ambos canales, incluyendo notas y asignaciones.

El objetivo interno de primera respuesta es de **una hora** para una operación detenida y **24 horas** para el resto. Se cuenta tiempo corrido hasta la primera respuesta visible al solicitante. Las notas, asignaciones y reaperturas conservan el registro de la primera respuesta. Define la conservación y el borrado de conversaciones y respaldos antes del piloto real. Para cuentas bloqueadas prevé un canal externo con verificación de identidad.

## Equipo de soporte

Solo atiende el titular. La lista heredada `POINT_SUPPORT_AGENTS` mantiene reservadas las cuentas anteriores de especialistas y las excluye de los accesos de comercio. No otorga acceso a Admin. Al arrancar con un titular válido, los casos pendientes tomados por otros operadores se reasignan al titular. Se registra la reasignación y se conserva la conversación. Los casos comerciales antiguos sin autor identificado siguen disponibles para el propietario y el titular.

## Permiso de plataforma y descuentos

Provisiona una cuenta exclusiva por entorno. Con el servicio detenido y la base privada seleccionada, `bun scripts/provision.ts --print-admin-id` lee los datos de alta por entrada estándar. Guarda el valor de `POINT_SUPER_ADMIN` en el gestor de secretos. El servidor requiere el negocio, el UUID interno exacto y una cuenta activa con rol de propietario. Si falta la asignación, Admin queda cerrado.

Configura `POINT_TOTP_KEY` con [una clave estable por entorno](../ACCESO.md#configuración-privada), separada del respaldo. En el [primer ingreso](../ACCESO.md#primer-ingreso-del-titular) vincula el autenticador y conserva los ocho códigos de recuperación. La contraseña por sí sola solo permite configurar el factor pendiente. Las sesiones completas duran una hora. Al cambiar de titular, revoca las sesiones de la cuenta anterior, actualiza los secretos del entorno y reinicia la API. Verifica el rechazo de la cuenta retirada.

Las campañas y los canjes se prueban con suscripciones simuladas. Solo el titular puede gestionar cupones de prueba y consultar su historial. El propietario puede aplicar un cupón a su propio negocio si las pruebas están habilitadas. La distribución normal mantiene los canjes simulados desactivados.

## Verificación reproducible

Desde la raíz, con las [dependencias de desarrollo](../README.md#arranque) y Chrome, ejecuta estas pruebas locales con datos ficticios. El recorrido de autorización del mapa usa la compilación conectada de Caja. Los recorridos de acceso y plataforma usan los artefactos locales de staging.

```sh
cargo test --manifest-path backend/Cargo.toml --locked
bun test tests/platform.test.ts tests/payment-csv.test.ts tests/membership-report.test.ts
cargo build --manifest-path backend/Cargo.toml --locked --release
bun run ng build point
bun --no-env-file tests/map-consent.ts
bun scripts/release.ts --staging
bun --no-env-file tests/candidate-access.ts
bun --no-env-file tests/superadmin-e2e.ts
bun --no-env-file scripts/seed-candidate.ts --check
```

Rust comprueba aislamiento, autenticación, permisos, planes efectivos, agrupación por estado y retirada del consentimiento. Bun revisa las 32 entidades y los cálculos. En Chrome se prueban el alta del comercio con SMTP simulado, el segundo factor, el rechazo de credenciales del comercio en Admin y la sustitución del autenticador del titular mediante un código de recuperación. El resumen usa también datos visuales simulados para revisar periodos y temas.

Con el [candidato local](#candidato-local) iniciado, ejecuta `node tests/candidate-ui.cjs` en otra terminal. Requiere los pedidos y casos originales. Comprueba que la contraseña de plataforma por sí sola deja el panel cerrado, abre **Mi negocio** y los casos de los dos comercios y entra en Wallet. El ensayo conserva la configuración del autenticador del candidato. Para verificar manualmente la bandeja completa, entra con el titular de prueba, responde un caso de cada canal, comprueba las notas privadas y verifica las respuestas desde cada cuenta de origen.
