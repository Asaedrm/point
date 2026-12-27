# Acceso a Cobrario, Admin y Wallet

Caja y el panel del propietario comparten la cuenta del negocio. Wallet mantiene una identidad distinta para el comprador. El operador de Cobrario usa una cuenta exclusiva con permisos de plataforma. Para ensayar los cuatro perfiles sin publicar nada, consulta el [candidato local con dos comercios](admin/SOPORTE.md#candidato-local).

## Registro del negocio

El flujo público de distribución usa correo por Brevo. Se habilita cuando el servidor tiene configurado el envío. Sin esa configuración el alta pública y la recuperación quedan desactivadas. Las cuentas existentes conservan el acceso.

1. En Caja elige **Crear un negocio**. Indica el identificador que usará el equipo para entrar, el nombre del negocio, la dirección privada y el nombre de la primera sucursal.
2. Introduce el nombre del propietario, el usuario y un correo al que tengas acceso. Pulsa **Enviar código**. Para el negocio basta el correo.
3. Escribe los seis dígitos del correo y una contraseña de al menos 15 caracteres. El servidor verifica el código antes de crear la cuenta y la sucursal. Para volver a entrar usa identificador de negocio, usuario y contraseña.
4. Desde **Equipo y permisos** el propietario gestiona las cuentas del personal. Para una cuenta sin contacto verificado, **Verificar mi correo** pide la contraseña vigente y un código enviado al correo.
5. El propietario puede revisar los datos de cada sucursal en **Configuración** o **Más → Datos del negocio** en Flutter. La ubicación aproximada es opcional y se solicita al pulsar el botón correspondiente. Se puede guardar solo la dirección, revisar las coordenadas antes de guardar o quitarlas y volver a guardar. La [tienda pública](deploy/staging/SHOPS.md) muestra las indicaciones de recogida configuradas por separado.

Cada código vale diez minutos, admite cinco intentos y sirve una sola vez para la operación, producto, cuenta y contacto indicados. El reenvío exige esperar un minuto y sustituye el código anterior. Se admiten hasta cinco solicitudes por hora por contacto y por cuenta. Reiniciar el puente invalida las solicitudes en curso.

## Verificación en dos pasos

En Caja abre **Configuración → Verificación en dos pasos**. En Flutter entra en **Más → Verificación en dos pasos**. En Admin selecciona **Seguridad**. Esta opción añade un segundo factor TOTP a la cuenta del personal, incluido el propietario y el operador de plataforma.

1. Introduce la contraseña actual y pulsa **Configurar autenticador**. Escanea el QR con una aplicación de autenticación o introduce la clave manual. Mantén ambos en privado.
2. Confirma la configuración antes de tres minutos con los seis dígitos del autenticador. El código cambia cada 30 segundos. Se cierran las sesiones y se revocan los accesos rápidos de esa cuenta.
3. Vuelve a entrar con la contraseña y un código nuevo. Si acabas de activar el segundo factor, espera al siguiente código. Un intervalo ya consumido no se admite de nuevo.
4. Para desactivar el segundo factor se requieren la contraseña y un código válido. La aplicación vuelve a cerrar las sesiones.

Con TOTP activo, el acceso social y la renovación por dispositivo se bloquean para esa cuenta. Recuperar la contraseña por correo conserva el segundo factor. **Antes del piloto hay que definir y ensayar la recuperación por pérdida del autenticador.** El panel de soporte permite investigar incidencias y carece de permisos para quitar el segundo factor.

## Recuperación y Wallet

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
| Destinatarios de prueba | `POINT_MAIL_ALLOWLIST` contiene buzones autorizados separados por comas. El lanzador de staging la exige si se configura Brevo. En distribución, una lista presente y vacía rechaza todos los destinatarios. |
| Autenticador | `POINT_TOTP_KEY` contiene 32 bytes aleatorios representados por 64 dígitos hexadecimales en minúscula. Mantén una clave estable por entorno y respáldala de forma independiente de SQLite. Sustituirla sin migración impide leer los secretos cifrados. |
| Operador | `POINT_SUPER_ADMIN` identifica negocio y usuario interno. Sigue el [procedimiento de alta privada](admin/SOPORTE.md#permiso-de-plataforma-y-descuentos) y activa TOTP en la cuenta dedicada. |
| SMS de Wallet | `POINT_TWILIO_SID`, `POINT_TWILIO_KEY_SID`, `POINT_TWILIO_KEY_SECRET` y `POINT_TWILIO_FROM`. Usar un remitente de prueba autorizado. |
| Google opcional | `POINT_GOOGLE_ID` y `POINT_GOOGLE_SECRET`. Retorno web a `https://api.cobrario.com/mock/identity/google`. |
| Apple opcional | `POINT_APPLE_ID`, `POINT_APPLE_TEAM` y `POINT_APPLE_KEY_ID`, junto con `POINT_APPLE_PRIVATE_KEY_FILE` o `POINT_APPLE_PRIVATE_KEY`. Retorno por POST a `https://api.cobrario.com/mock/identity/apple`. |
| Avisos del propietario | La [configuración de Firebase](NOTIFICACIONES.md) se gestiona por separado del correo y del segundo factor. |

`bun run check:identity` comprueba la ruta absoluta de la base, el formato de Brevo y de la clave TOTP y la ausencia de variables incompatibles con distribución. Para incluir SMS o ambos proveedores sociales usa `bun scripts/check-identity.ts --wallet --social`. Son comprobaciones locales de configuración. Las pruebas de entrega se hacen por separado y solo a destinatarios autorizados.

## Evidencia y pruebas siguientes

Se confirmó la recepción de correo por Brevo en un buzón controlado. Hay que repetir el alta y la recuperación en staging remoto con su propia configuración. El candidato local puede habilitar Brevo siguiendo la [guía de operación](admin/SOPORTE.md#candidato-local).

- `bun test tests`, `bun run test:backend` y `bun run test:release` cubren límites, caducidad, verificación, aislamiento y revocación. La última prueba simula el correo, los SMS y las respuestas de Google y Apple.
- Con el ejecutable Rust de distribución y los [artefactos de staging](PRODUCCION.md#pruebas-locales), `bun --no-env-file tests/candidate-access.ts` usa Chrome, SMTP simulado y una base desechable para probar el alta por correo, ubicación y TOTP en Caja y Admin.
- `bun run test:access:pos` y `bun run test:access:wallet` usan el servidor `start:identity` con el flujo anterior de dos códigos. Las pruebas de Flutter se describen en la [guía móvil](mobile/README.md).
- Antes de abrir el registro valida recuperación de cuentas anteriores, pérdida del autenticador, biometría física y entrega externa de cada proveedor que vayas a habilitar.
