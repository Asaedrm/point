# Acceso a Cobrario, Admin y Wallet

Elige el portal según tu cuenta. Esta guía describe la versión en pruebas. Usa App para entrar al negocio. Si ya cobras en Caja, revisa el [cambio voluntario por terminal](#cambio-voluntario-de-caja-a-app) antes de trasladar ese equipo.

| Quién entra | Dónde | Qué puede hacer |
| --- | --- | --- |
| Titular de Cobrario | [Admin](https://admin.cobrario.com/) | [Resumen global](admin/SOPORTE.md#resumen-de-plataforma), tiendas, soporte y seguridad. Requiere una cuenta privada y un autenticador. |
| Propietario y personal del negocio | [App](https://app.cobrario.com/) · [Caja para equipos anteriores](https://caja.cobrario.com/) | Operar según rol y sucursal. El propietario abre **Mi negocio** para consultar ventas, cajas y autorizaciones. Con Plus compara sucursales. |
| Comprador | [Wallet](https://wallet.cobrario.com/) | Consultar comprobantes, pedidos y beneficios con su propia cuenta. |

Para pedir ayuda, abre **Ayuda y soporte → Pedir ayuda** en el negocio o **Ayuda y mis casos → Abrir caso** en Wallet. Las respuestas se consultan en el mismo portal. Consulta los [permisos de cada persona](admin/SOPORTE.md#guías-de-ayuda-y-seguimiento). Puedes ensayar los accesos en el [candidato local con dos comercios](admin/SOPORTE.md#candidato-local).

## Primer ingreso del titular

1. Abre [Cobrario Admin](https://admin.cobrario.com/). Introduce **Identificador de plataforma**, **Usuario** y **Contraseña** de la [cuenta privada del entorno](admin/SOPORTE.md#permiso-de-plataforma-y-descuentos). Pulsa **Entrar al panel**. Los campos corresponden a `tenant`, `login` y `password`. El identificador interno de permisos se queda en el servidor.
2. Si ya tienes autenticador, escribe un código nuevo de seis dígitos. Si aún no lo tienes, se abre una sesión de diez minutos que solo permite configurarlo. El resumen y los casos siguen bloqueados.
3. Introduce de nuevo tu contraseña y pulsa **Configurar autenticador**. Escanea el QR con tu aplicación de autenticación o selecciona **Usar clave manual**. En los siguientes tres minutos escribe los seis dígitos y pulsa **Activar verificación**. Mantén en privado el QR y la clave.
4. Guarda los ocho códigos de recuperación en un lugar privado y separado del teléfono. Se muestran una sola vez. Pulsa **Ya guardé mis códigos**. Vuelve a entrar con la contraseña y un código nuevo del autenticador. Espera al siguiente intervalo de 30 segundos si acabas de usar el anterior.

La sesión completa dura una hora. Admin requiere el segundo factor en cada ingreso y carece de acceso rápido por dispositivo. Las cuentas de comercio y Wallet se gestionan desde sus propios portales.

### Recuperar o renovar el acceso del titular

- **Perdiste el autenticador.** Tras introducir tus credenciales, elige **Usar un código de recuperación** y escribe uno sin usar. Se consume de inmediato y se cierran las sesiones. Solo podrás configurar otro autenticador. Repite los pasos 3 y 4. Si se interrumpe el proceso, el autenticador anterior y los códigos restantes siguen vigentes hasta que confirmes el nuevo.
- **Aún tienes el autenticador.** Para sustituir códigos perdidos o generar el primer juego de una cuenta que ya usaba TOTP, abre **Seguridad**, indica la contraseña y un código nuevo del autenticador y pulsa **Renovar códigos de recuperación**. Guarda los ocho nuevos y vuelve a entrar. Tanto la renovación como el cambio de autenticador invalidan los códigos anteriores y cierran las sesiones.
- **Perdiste ambos.** No hay recuperación automática de Admin por correo, Wallet o un ticket. Aplica el procedimiento privado de verificación de titularidad del entorno. Antes del piloto, define y ensaya ese procedimiento. Nunca entregues credenciales, códigos ni el QR a soporte.

## Cambio voluntario de Caja a App

Cuando se haya verificado el dominio de destino y tu sucursal participe en el piloto, cambia una terminal a la vez. En un mismo equipo cobra desde un solo portal. Los datos pendientes, la sesión, la instalación web y los permisos dependen del navegador y del dominio. Conserva los datos locales de Caja.

1. En [Caja](https://caja.cobrario.com/) termina o pausa los carritos, completa canjes, concilia los turnos de Caja local en su equipo de origen y cierra las demás pestañas. Con conexión, sincroniza las cuentas con pendientes. Resuelve conflictos y verifica ventas, efectivo e inventario de cada sucursal.
2. Elige **Cambiar a App**, confirma la revisión y pulsa **Sincronizar, cerrar sesión y abrir App**. La aplicación comprueba los pendientes y la disponibilidad del destino antes de salir. Puedes elegir **Seguir en Caja**. Si falla la comprobación, revisa el mensaje y la sesión antes de reintentar.
3. Inicia sesión en [App](https://app.cobrario.com/) con tu cuenta del negocio. Comprueba la sucursal, la caja, las ventas y las existencias antes de cobrar. Instala el acceso web si lo necesitas y prueba los permisos de cámara y avisos.
4. Si necesitas consultar el origen anterior, abre Caja y elige **Recuperar pendientes en Caja**. Entra con la cuenta afectada y sincroniza. Para volver a operar allí, primero sincroniza y cierra App. Después elige **Necesito volver a operar en Caja**, confirma y pulsa **Reactivar Caja**.

### Piloto por sucursal

Empieza en staging con datos ficticios. Comprueba que cada rol ve solo sus datos y que las respuestas de prueba llegan al comercio y al comprador correctos. Tras verificar DNS, TLS, la API y la conexión en tiempo real, prueba en una sucursal durante un ciclo completo de apertura y cierre. Incluye una venta sin red y confirma que se sincronice una sola vez. Registra terminales migradas y pendientes, saldos, existencias y casos. Amplía por grupos únicamente si cuadran las cifras, no hubo accesos indebidos y se entregaron todas las respuestas. Conserva una vía de sincronización para los equipos aplazados. Consulta los [criterios de reversión](PLAN-SEPARACION-PORTALES-COBRARIO.md#4-decisión-de-salida-y-reversión).

## Registro del negocio

El alta pública y la recuperación por correo usan Brevo. Si el servidor carece de correo configurado, las cuentas existentes pueden iniciar sesión y [recuperar su contraseña con una clave guardada](#recuperar-la-contraseña-sin-correo).

1. En Caja elige **Crear un negocio**. Indica el identificador que usará el equipo para entrar, el nombre del negocio, la dirección privada y el nombre de la primera sucursal.
2. Introduce el nombre del propietario, el usuario y un correo al que tengas acceso. Pulsa **Enviar código**. Para el negocio basta el correo.
3. Escribe los seis dígitos del correo y una contraseña de al menos 15 caracteres. El servidor verifica el código antes de crear la cuenta y la sucursal. Para volver a entrar usa identificador de negocio, usuario y contraseña.
4. Desde **Equipo** en web y escritorio o **Más → Equipo y permisos** en móvil, el propietario puede [personalizar los permisos de cada persona](#permisos-del-personal). Para una cuenta sin contacto verificado, **Verificar mi correo** pide la contraseña vigente y un código enviado al correo.
5. El propietario puede revisar los datos de cada sucursal en **Configuración** o **Más → Datos del negocio** en Flutter. La ubicación aproximada es opcional y se solicita al pulsar el botón correspondiente. Se puede guardar solo la dirección, revisar las coordenadas antes de guardar o quitarlas y volver a guardar. La [tienda pública](deploy/staging/SHOPS.md) muestra las indicaciones de recogida configuradas por separado.

Cada código vale diez minutos, admite cinco intentos y sirve una sola vez para la operación, producto, cuenta y contacto indicados. El reenvío exige esperar un minuto. Un envío exitoso sustituye el código anterior. Si falla, el anterior conserva su vigencia original. Se admiten hasta cinco solicitudes por hora por contacto y por cuenta. Reiniciar el puente invalida las solicitudes en curso.

### Permisos del personal

1. Entra como propietario y abre **Equipo** en web o escritorio, o **Más → Equipo y permisos** en móvil.
2. Crea una cuenta o edita a la persona. Elige su sucursal y rol. Cambiar el rol restaura los permisos predeterminados de ese rol.
3. Marca las funciones que necesite. Por ejemplo, permite descuentos a una cajera sin darle acceso a precios, administración de cajas ni finanzas. Para que un encargado vea solo sus operaciones, desmarca el acceso a ventas de otras personas.
4. Guarda. La cuenta editada debe volver a entrar. Las operaciones pendientes se validan al sincronizar. Conviene sincronizar cada caja antes de cambiar los permisos de quien la usa.

Cada cajero ve únicamente las ventas y pausas de su cuenta, incluso si comparte una caja. Puede solicitar una devolución de un ticket propio. El propietario puede autorizarla una sola vez o conceder permiso para devolver directamente. Los pedidos abiertos y los apartados activos siguen disponibles para el personal con permiso de atenderlos. Al completar el cobro, el vendedor es quien lo confirma.

Sin permiso de venta, se conserva la consulta de los tickets propios. Los informes financieros de toda la sucursal requieren tanto el acceso a costos y finanzas como el acceso a ventas ajenas. Los permisos de propietario para equipo, sucursales, datos privados, suscripción, auditoría y autorizaciones quedan reservados a ese rol.

## Participación en el mapa

Participar en el mapa interno de Cobrario es opcional y no afecta al servicio. Guardar la dirección o permitir el GPS no inscribe a la sucursal. Para participar cuando esté habilitado el [mapa por estado](admin/SOPORTE.md#mapa-interno-por-estado), sigue estos pasos con la cuenta de propietario.

1. En Caja web selecciona la sucursal y abre **Configuración → Datos de la sucursal**. Si aún no tiene perfil, guarda sus datos.
2. En **Mapa de negocios de México**, revisa quién es el responsable, su domicilio y el aviso de privacidad integral. Elige el estado de la sucursal, marca la casilla de autorización y pulsa **Confirmar participación**. Cambiar la selección desmarca la casilla.
3. Para salir, pulsa **Retirar autorización** en el mismo lugar. Se elimina el estado guardado para el mapa de esa sucursal, incluso si el mapa está en pausa. Para corregirlo, vuelve a participar con el estado correcto.

Los cambios de dirección o GPS en Caja y Flutter conservan esta elección. El superadmin ve rangos por estado desde cinco negocios distintos participantes. No recibe ubicaciones individuales en el resumen.

## Verificación en dos pasos

El segundo factor es opcional para las cuentas del negocio. En Caja o App abre **Configuración → Verificación en dos pasos**. En Flutter entra en **Más → Verificación en dos pasos**. Para la cuenta de plataforma sigue el [primer ingreso del titular](#primer-ingreso-del-titular).

1. Introduce la contraseña actual y pulsa **Configurar autenticador**. Escanea el QR con una aplicación de autenticación o introduce la clave manual. Mantén ambos en privado.
2. Confirma la configuración antes de tres minutos con los seis dígitos del autenticador. El código cambia cada 30 segundos. Se cierran las sesiones y se revocan los accesos rápidos de esa cuenta.
3. Vuelve a entrar con la contraseña y un código nuevo. Si acabas de activar el segundo factor, espera al siguiente código. Un intervalo ya consumido no se admite de nuevo.
4. Para desactivar el segundo factor se requieren la contraseña y un código válido. La aplicación vuelve a cerrar las sesiones.

Con TOTP activo, el acceso social y la renovación por dispositivo se bloquean para esa cuenta. Recuperar la contraseña por correo o con la clave guardada conserva el segundo factor. Antes del piloto define y ensaya la recuperación de las cuentas del negocio por pérdida del autenticador. Soporte carece de permisos para quitar el segundo factor.

## Recuperación y Wallet

### Recuperar la contraseña sin correo

**Prepara tu clave mientras tengas acceso.** Cada persona del negocio puede generar su propia clave, incluso si todavía no verificó el correo.

1. En Caja o App abre **Seguridad → Generar clave de recuperación**. En móvil entra en **Más → Mi cuenta → Clave de recuperación**. Confirma tu contraseña actual y, si corresponde, un código nuevo del autenticador.
2. Guarda los cuatro grupos de ocho caracteres en un lugar privado al que puedas acceder si pierdes el dispositivo. La clave se muestra una sola vez. Nunca la entregues a soporte. Puedes renovarla o revocarla desde el mismo lugar.
3. Si olvidas la contraseña, abre **¿Olvidaste tu contraseña? → Usar mi clave de recuperación**. En móvil elige **Olvidé mi contraseña → Usar clave de recuperación**. Si el servidor tiene el correo desactivado verás directamente el formulario de la clave. Necesitas conexión a Cobrario.
4. Indica el negocio, usuario, clave y contraseña nueva de al menos 15 caracteres. Confírmala y vuelve a entrar. Si usas autenticador, sigue siendo necesario. **Genera otra clave** para la próxima vez.

El cambio cierra las sesiones y revoca los dispositivos recordados. La clave se invalida al usarla, renovarla, revocarla, cambiar o restablecer la contraseña, cambiar el usuario o desactivar la cuenta. El puente limita los intentos por negocio y usuario a seis por minuto. Un fallo al enviar el aviso de confirmación no impide recuperar el acceso. Admin conserva su [procedimiento independiente](#recuperar-o-renovar-el-acceso-del-titular).

Si falta la clave y tampoco llega el correo, prueba el acceso con un proveedor social habilitado si cumples sus requisitos. El propietario puede restablecer la contraseña de otra persona desde Equipo, previa comprobación de identidad. Esta operación retira los contactos verificados y accesos sociales de la cuenta editada. Si eres el único propietario y ya no tienes otro medio de acceso, necesitarás recuperar el correo. Un ticket de soporte no autoriza un cambio de contraseña.

### Correo y otros medios de acceso

- Para recuperar el acceso en Caja indica negocio, usuario y correo verificado, solicita el código y elige una contraseña nueva. Se revocan las sesiones y los dispositivos recordados. Antes de migrar cuentas antiguas verificadas con correo y celular, prueba su recuperación en una copia. El formato de contacto usado por el flujo de solo correo es distinto.
- En Wallet se usa un celular de México de diez dígitos y un PIN de seis. El alta verificada, la vinculación y la recuperación usan correo por Brevo y SMS por Twilio. La recuperación del PIN cierra las sesiones y elimina las llaves de acceso. El perfil de staging remoto bloquea Twilio. Para probar el comprador se puede usar la cuenta ficticia provisionada en el candidato.
- En un navegador compatible abre **Cuenta → Llaves de acceso** dentro de los diez minutos posteriores al ingreso. Crea una llave, cierra sesión y prueba **Usar llave de acceso**. Para retirarlas entra de nuevo y elige **Eliminar todas las llaves**. La verificación del dispositivo se realiza mediante WebAuthn en localhost o HTTPS.
- Si el servidor ofrece Google o Apple, primero vincula el correo a la cuenta. Entra con ese mismo correo y devuelve a Cobrario el código de ocho dígitos en dos minutos. El primer ingreso vincula el identificador del proveedor. Las pruebas con proveedores simulados dejan pendiente la validación de ambos servicios reales.

## Probar sin enviar mensajes

Desde la raíz, con las dependencias de [Arranque](README.md#arranque), abre una base temporal con el formulario de correo de Caja. La clave aleatoria dura solo esta ejecución. Usa este comando exclusivamente con una base nueva que puedas descartar.

```sh
umask 077
POINT_API_DB="$(mktemp -d)/point.sqlite" POINT_EMAIL_ONLY=1 \
  POINT_TOTP_KEY="$(openssl rand -hex 32)" bun --no-env-file run start:identity
```

| Pantalla local | Caja | Wallet |
| --- | --- | --- |
| Inicio | [Negocio y usuario](http://localhost:4301/#login) | [Celular y PIN](http://localhost:4303/#login) |
| Alta | [Crear un negocio](http://localhost:4301/#registro) | [Crear una Wallet](http://localhost:4303/#registro) |
| Recuperación | [Cambiar contraseña](http://localhost:4301/#recuperar) | [Cambiar PIN](http://localhost:4303/#recuperar) |
| Cuenta anterior | [Verificar correo](http://localhost:4301/#vincular) | [Cuenta](http://localhost:4303/#cuenta) → Verificar datos |

En esta modalidad los códigos de prueba se escriben en `.tools/identity-codes.jsonl`, un archivo privado excluido de Git. Usa el campo `emailCode` de la solicitud correspondiente. En Wallet también se usa `smsCode`. Mantén el archivo fuera de capturas y registros. En otra terminal, `bun run mobile:rust` conecta Flutter. Para Android por USB ejecuta antes `adb reverse tcp:4303 tcp:4303`. Para Tauri usa `POINT_IDENTITY_LOCAL=1` y las mismas variables de prueba con `bun run desktop:rust` en lugar de ocupar los puertos dos veces.

Sin `POINT_EMAIL_ONLY=1`, `start:identity` conserva la prueba local anterior con dos códigos también para Caja. `start:rust` sin verificación habilita altas directas de desarrollo. Los flujos de distribución bloquean estas alternativas locales.

## Biometría móvil

La sesión del personal dura hasta 12 horas. Si el usuario entra con contraseña y puede registrar el dispositivo, **Usar huella o rostro** permite solicitar otra sesión durante un máximo de 30 días. Se admiten ocho dispositivos por cuenta. El acceso se revoca al confirmar el cierre de sesión, cambiar o recuperar la contraseña o actualizar la cuenta. El operador de plataforma tiene sesiones de una hora y carece de renovación por dispositivo.

Para probar Android por USB con datos ficticios, conecta un solo teléfono autorizado, deja libre el puerto 4303 y ejecuta `bun run mobile:usb`. El ejercicio usa una base separada y registro local sin códigos. En la app pulsa **Entrar**, cancela la biometría, verifica que la caja siga bloqueada y prueba de nuevo. Cierra sesión al terminar. Repite en hardware Android e iOS con sensores físicos, bloqueo, cambio de cuenta y pérdida de red. Consulta la [guía móvil](mobile/README.md).

## Configuración privada

Carga las variables de [.env.example](.env.example) en el servidor desde el gestor de secretos del entorno. Usa permisos 0700 para directorios privados y 0600 para credenciales. Nunca incluyas claves privadas, códigos o QR de autenticación en los clientes, las imágenes, los logs o Git.

| Función | Variables y requisitos |
| --- | --- |
| Correo de Caja y Wallet | `POINT_BREVO_USER`, `POINT_BREVO_PASSWORD` y `POINT_MAIL_FROM`. El adaptador usa SMTP de Brevo con STARTTLS obligatorio en el puerto 587. El remitente debe ser una dirección simple autorizada. |
| Respaldo opcional de correo | En distribución, conserva Brevo y verifica el dominio del mismo remitente en [Resend](https://resend.com/docs/send-with-smtp). Configura `POINT_MAIL_FALLBACK=resend` y `POINT_RESEND_KEY` en el servidor. El candidato local y staging mantienen su restricción a Brevo. |
| Destinatarios de prueba | `POINT_MAIL_ALLOWLIST` contiene buzones autorizados separados por comas. El lanzador de staging la exige si se configura Brevo. En distribución, una lista presente y vacía rechaza todos los destinatarios. |
| Autenticador | `POINT_TOTP_KEY` contiene 32 bytes aleatorios representados por 64 dígitos hexadecimales en minúscula. Mantén una clave estable por entorno y respáldala de forma independiente de SQLite. Sustituirla sin migración impide leer los secretos cifrados. |
| Titular de Cobrario | `POINT_SUPER_ADMIN` identifica la cuenta interna. Sigue el [procedimiento de alta privada](admin/SOPORTE.md#permiso-de-plataforma-y-descuentos) y el [primer ingreso](#primer-ingreso-del-titular). |
| Mapa interno | Deja vacíos `POINT_MAP_PRIVACY_URL` y `POINT_MAP_CONTROLLER` hasta revisar el [aviso y las condiciones de activación](admin/SOPORTE.md#mapa-interno-por-estado). |
| SMS de Wallet | `POINT_TWILIO_SID`, `POINT_TWILIO_KEY_SID`, `POINT_TWILIO_KEY_SECRET` y `POINT_TWILIO_FROM`. Usar un remitente de prueba autorizado. |
| Google opcional | `POINT_GOOGLE_ID` y `POINT_GOOGLE_SECRET`. Retorno web a `https://api.cobrario.com/mock/identity/google`. |
| Apple opcional | `POINT_APPLE_ID`, `POINT_APPLE_TEAM` y `POINT_APPLE_KEY_ID`, junto con `POINT_APPLE_PRIVATE_KEY_FILE` o `POINT_APPLE_PRIVATE_KEY`. Retorno por POST a `https://api.cobrario.com/mock/identity/apple`. |
| Avisos del propietario | La [configuración de Firebase](NOTIFICACIONES.md) se gestiona por separado del correo y del segundo factor. |

El respaldo está desactivado por defecto. Si se habilita, ante un fallo de conexión, tiempo de espera o respuesta SMTP temporal de Brevo, el servidor intenta una sola entrega adicional por Resend con STARTTLS, el mismo remitente, destinatario y contenido. Las restricciones de destinatarios siguen vigentes. Un tiempo de espera ambiguo puede producir dos correos con el mismo código de un solo uso. Un rechazo permanente, un correo ya aceptado que acaba en spam o una avería del SMS no activan ese intento. Wallet conserva la exigencia de ambos códigos.

Los [correos de seguridad](scripts/identity-mail.ts) incluyen texto simple, HTML y el isotipo de Cobrario integrado. Tras un restablecimiento se intenta enviar un aviso a la dirección verificada, si existe. El aviso se envía en segundo plano sin cola persistente. La clave de recuperación nunca se envía por correo.

Para revisar los ocho mensajes sin contactar a proveedores, ejecuta `bun --no-env-file scripts/preview-identity-mail.ts` y abre [la galería local](outputs/correos/index.html). Puedes alternar producto, operación, tamaño de pantalla y formato. Usa códigos ficticios.

`bun run check:identity` comprueba la ruta absoluta de la base, el formato de Brevo, el respaldo opcional, la clave TOTP y la ausencia de variables incompatibles con distribución. Para incluir SMS o ambos proveedores sociales usa `bun scripts/check-identity.ts --wallet --social`. Son comprobaciones locales de configuración. Las pruebas de entrega se hacen por separado y solo a destinatarios autorizados.

## Evidencia y pruebas siguientes

Se confirmó la recepción de correo por Brevo en un buzón controlado. Hay que repetir el alta y la recuperación en staging remoto con su propia configuración. El candidato local puede habilitar Brevo siguiendo la [guía de operación](admin/SOPORTE.md#candidato-local).

- `bun test tests`, `bun run test:backend` y `bun run test:release` cubren límites, caducidad, verificación, aislamiento y revocación. La última prueba simula el correo, los SMS y las respuestas de Google y Apple. También comprueba dos canjes simultáneos de una clave sin correo, un fallo temporal de Brevo con entrega por Resend y el rechazo permanente sin segundo envío.
- Con el ejecutable Rust de distribución y los [artefactos de staging](PRODUCCION.md#pruebas-locales), `bun --no-env-file tests/candidate-access.ts` prueba el alta por correo, ubicación y TOTP en Caja, y el rechazo de su propietario en Admin. `bun --no-env-file tests/superadmin-e2e.ts` comprueba la cuenta de plataforma y el cambio de autenticador con un código de recuperación. Ambos usan Chrome y bases desechables.
- `bun run test:access:pos` y `bun run test:access:wallet` usan el servidor `start:identity` con el flujo anterior de dos códigos. Las pruebas de Flutter se describen en la [guía móvil](mobile/README.md).
- Antes de abrir el registro valida recuperación de cuentas anteriores, pérdida del autenticador, biometría física y entrega externa de cada proveedor que vayas a habilitar.
