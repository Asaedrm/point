# Operación de Cobrario Admin

El panel conectado se construye con `admin/src/production.ts`. En un navegador compatible se instala desde el menú de la página. El manifiesto distingue la app de staging y el acceso de operador abre Soporte. El panel del propietario conserva sus indicadores y añade Soporte y Seguridad. La sesión caduca en el servidor aunque la app permanezca abierta. Sin red se ofrece volver a intentar y el servicio de la app evita almacenar conversaciones o respuestas privadas en caché.

## Candidato local

La base de prueba se crea aparte de los despliegues remotos, dentro de `.tools/point-staging/candidate/`. Nunca se copia esa carpeta a una imagen, a Git ni al servidor. Su propietario local tiene acceso de lectura y escritura. Los datos de acceso están separados en `super-admin.json`, `la-veracruzana.json`, `papel-y-tinta.json` y `wallet.json`. El archivo `runtime.json` contiene la clave de cifrado TOTP local y el identificador del operador. Las cuentas de los comercios y Wallet se generan por alta privada con direcciones ficticias de `example.invalid`. La creación de los datos no prueba la entrega de correo.

| Aplicación | Acceso local | Qué comprobar |
| --- | --- | --- |
| [Admin](http://127.0.0.1:4604/) | Superadmin o propietario | Casos, diagnóstico, permisos, cupones y verificación en dos pasos |
| [Caja](http://127.0.0.1:4601/) | Cada comercio | Pedidos, cobro al recoger, compras, inventario y ventas |
| [Wallet](http://127.0.0.1:4603/) | Comprador ficticio | QR personal y tickets |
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

## Flujo de soporte

1. El propietario abre [Soporte](http://127.0.0.1:4604/#soporte), indica sucursal, impacto y síntomas. Cada propietario puede consultar las solicitudes de su negocio. El servidor rechaza a otros negocios y al personal sin rol de propietario.
2. El operador revisa primero las operaciones detenidas. En Negocios puede buscar el identificador del comercio y consultar sus casos. Para abrir el diagnóstico elige el motivo o entra desde un caso. Se registra la consulta. El resultado muestra la actividad reciente, las cajas abiertas, las existencias bajas, la publicación de la tienda, los pedidos pendientes, las devoluciones, los turnos locales y las aprobaciones de prueba sin venta.
3. Si hay caja local activa, pide sincronizar la computadora anfitriona antes de modificar las existencias. Ante un pago pendiente, comprueba primero el estado con el proveedor. El diagnóstico es de lectura y no autoriza suplantar al propietario, desbloquear cuentas, editar existencias ni mover dinero.
4. Separa las notas internas de la respuesta al comercio. Las notas tienen un borrador propio y quedan fuera de la conversación que devuelve el servidor al dueño. El mensaje al comercio puede dejar el caso por atender, en espera del negocio o resuelto. Una respuesta posterior del propietario lo reabre. La lista se actualiza en segundo plano y existe un control para recargar la conversación.
5. Cada envío usa un identificador para reintentos y una versión para detectar respuestas simultáneas. Ante un conflicto, actualiza la conversación antes de enviar de nuevo. Hay un máximo de 25 casos abiertos por negocio y límites por minuto de ocho envíos por propietario y 40 por operador.

La aplicación rechaza números con apariencia de tarjeta y algunas cadenas largas. No incluyas contraseñas, códigos, datos bancarios ni datos personales. El filtro no puede reconocer todos los secretos. Los textos se guardan en SQLite y forman parte del respaldo. Antes del piloto real hay que definir la retención y borrado de conversaciones y proteger los respaldos fuera del servidor. Para un usuario bloqueado se necesita un canal externo de recuperación que verifique su identidad.

## Permiso de plataforma y descuentos

En cada entorno provisiona una cuenta exclusiva. Con el servicio detenido y la base privada seleccionada, `bun scripts/provision.ts --print-admin-id` lee por entrada estándar los datos de alta de un gestor de secretos. Devuelve el valor de `POINT_SUPER_ADMIN`, compuesto por el identificador de negocio y el UUID interno de usuario. El servidor comprueba ambos valores y el rol de propietario dentro de una sesión válida. Cambiar un nombre de acceso o registrar un comercio con un nombre parecido no da ese permiso. El operador tiene sesiones de una hora, sin acceso rápido de dispositivo. Activa el segundo factor en Seguridad y conserva la clave de cifrado del entorno separada del respaldo de datos. Al retirar el permiso, reinicia el servicio y revoca las sesiones del operador antes de asignar la cuenta a otra persona.

La administración de descuentos utiliza las suscripciones simuladas de staging. Solo el operador dedicado gestiona los cupones si existe una asignación. Se mantiene el permiso anterior de cupones para instalaciones de prueba sin operador dedicado. El historial de canjes requiere el permiso completo. Las campañas admiten porcentaje, monto o meses, un límite total y un canje por negocio. Al duplicar una campaña queda en pausa y requiere código nuevo. La distribución normal no habilita los canjes de prueba.

## Verificación reproducible

Los ensayos temporales no usan datos de acceso remotos. El último comando utiliza las cuentas sintéticas originales y requiere que el servidor local esté activo y que los pedidos de la prueba sigan disponibles. El flujo automatizado inicial presupone que todavía no se ha activado TOTP en la cuenta persistente.

```sh
cargo test --manifest-path backend/Cargo.toml --locked support::
cargo test --manifest-path backend/Cargo.toml --locked membership::
bun --no-env-file scripts/seed-candidate.ts --check
bun run ng build admin --browser=admin/src/production.ts --output-path dist/evolution/admin
bun --no-env-file tests/superadmin-e2e.ts
node tests/candidate-ui.cjs
```

Chrome comprueba alta y baja de TOTP, permisos entre tres identidades independientes, conversación privada, resolución, reapertura, búsqueda, uso de cupones y diseños de 320, 390, 820 y 1280 píxeles. Los ensayos con Chrome comprueban el registro del servicio de la PWA. Falta validar la instalación real en cada sistema operativo y el lector físico con las etiquetas impresas.
