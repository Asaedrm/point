# Acceso a Cobrario y Cobrario Wallet

La caja y la cartera tienen cuentas separadas. Un mismo correo y celular pueden servir para ambos productos. El registro de negocio crea la primera sucursal y su propietario. El propietario crea las cuentas de empleados en **Equipo y permisos**. El registro de Wallet crea una cuenta de comprador.

## Probar en este equipo

Desde la raíz del proyecto usa una base temporal y datos ficticios.

```sh
umask 077
POINT_API_DB="$(mktemp -d)/point.sqlite" bun run start:identity
```

| Pantalla local | Cobrario | Cobrario Wallet |
| --- | --- | --- |
| Inicio de sesión | [Negocio, usuario y contraseña](http://localhost:4301/#login) | [Celular y PIN](http://localhost:4303/#login) |
| Registro | [Crear un negocio](http://localhost:4301/#registro) | [Crear una Wallet](http://localhost:4303/#registro) |
| Recuperación | [Cambiar contraseña](http://localhost:4301/#recuperar) | [Cambiar PIN](http://localhost:4303/#recuperar) |
| Verificar cuenta anterior | [Vincular correo y celular](http://localhost:4301/#vincular) | [Cuenta](http://localhost:4303/#cuenta) → Verificar datos con la sesión abierta |

1. Regístrate con un celular de México de diez dígitos y un correo de prueba. En Cobrario elige primero el identificador del negocio y el nombre de la primera sucursal. La contraseña requiere 15 caracteres como mínimo. En Wallet usa un PIN de seis dígitos distinto al reservado para la cuenta de muestra.
2. En modo local los códigos se escriben en `.tools/identity-codes.jsonl`, con permisos privados y fuera de Git. Consulta la última línea correspondiente a tu prueba. `smsCode` va en el campo del celular y `emailCode` en el de correo. No se envían mensajes en este modo.
3. Cada solicitud vence a los diez minutos, admite cinco intentos y solo sirve para el producto, usuario, contactos y operación que la originaron. El reenvío requiere esperar un minuto. Hay un límite de cinco solicitudes por hora y contacto. Cambiar el PIN o la contraseña desde recuperación cierra todas las sesiones de esa cuenta. La recuperación de Wallet también revoca las llaves de acceso.
4. Para probar la [app de caja](mobile/README.md), abre otra terminal y ejecuta `bun run mobile:rust`. En Android por USB usa antes `adb reverse tcp:4303 tcp:4303`. Para escritorio, usa `POINT_IDENTITY_LOCAL=1 bun run desktop:rust` en lugar de iniciar otro servidor en esos puertos.

`bun run start` y `bun run start:rust` mantienen los flujos de demostración anteriores. No uses sus bases para clientes reales. Si reinicias el puente, pide códigos nuevos. El modo de prueba local está bloqueado en `serve:release`.

## Biometría

- **Samsung por USB**. La compilación de prueba usa `POINT_POS_URL=http://127.0.0.1:4303`. En este equipo ejecuta `bun run mobile:usb` desde la raíz con un solo Android autorizado y el puerto 4303 libre. Conserva el cable conectado. El comando abre únicamente la API de caja y el WebSocket en la interfaz local. Usa `.tools/phone-test/point.sqlite` para datos ficticios, con registro local sin códigos. Mantiene desactivados los proveedores externos. Si desconectas el cable, detén el comando con Ctrl+C y vuelve a iniciarlo tras reconectar. Con el proceso aún activo también puedes restablecer el enlace mediante `adb -d reverse tcp:4303 tcp:4303`.
- **Prueba manual**. Abre Cobrario e ingresa con la cuenta temporal guardada en `.tools/phone-test/acceso.txt` si existe, o registra tu propio negocio ficticio. En un equipo personal deja activado **Usar huella o rostro**. Acepta el diálogo del sistema, ve al inicio del teléfono y vuelve a Cobrario. Pulsa **Entrar**, cancela la verificación y comprueba que la caja siga bloqueada. Después desbloquea y verifica el acceso. Al terminar, pulsa **Cerrar sesión** para retirar el acceso local.
- **Wallet**. En un navegador compatible abre **Cuenta → Llaves de acceso** en los diez minutos posteriores al ingreso. Elige **Crear llave de acceso**, acepta la verificación del sistema, sal y usa **Usar llave de acceso**. Para revocarlas vuelve a iniciar sesión y elige **Eliminar todas las llaves**. En local abre `localhost`. En distribución se requiere HTTPS en el origen de Wallet.
- **App de caja**. Al ingresar con contraseña activa **Usar huella o rostro**. iOS usa Face ID o Touch ID y Android 11 o superior exige biometría fuerte. Al volver, pulsa **Entrar**. Cada sesión del personal dura hasta 12 horas. Con el servidor actualizado, la biometría permite obtener otra sesión durante 30 días desde el alta del dispositivo. Cerrar sesión elimina ese acceso.
- La llave de Wallet es una credencial WebAuthn. El sistema elige la verificación disponible, que puede incluir el PIN del dispositivo. Cobrario guarda la clave pública y verifica cada respuesta. La huella y el rostro quedan bajo control del sistema. Consulta la [guía de llaves de acceso](https://simplewebauthn.dev/docs/advanced/passkeys).

## Configuración del servidor antes de habilitar usuarios reales

Las variables se enumeran en [.env.example](.env.example). Cárgalas desde un gestor de secretos al proceso Bun de distribución. Mantén las claves fuera de los archivos web, Flutter, Tauri y Git. Ejecuta `bun run check:identity` para detectar faltantes y validar el formato local. El chequeo no envía correos ni SMS y no autentica cuentas externas.

| Servicio | Variables en el servidor | Validación de apertura |
| --- | --- | --- |
| [Twilio Messaging](https://www.twilio.com/docs/messaging/api/message-resource) | `POINT_TWILIO_SID`, `POINT_TWILIO_KEY_SID`, `POINT_TWILIO_KEY_SECRET`, `POINT_TWILIO_FROM` | Remitente habilitado en formato internacional. Confirmar recepción en México y alertas de gasto. |
| [Resend](https://resend.com/docs/api-reference/emails/send-email) | `POINT_RESEND_KEY`, `POINT_MAIL_FROM` | Dominio y remitente verificados. Confirmar entrega, reenvío y caducidad. |
| [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect) | `POINT_GOOGLE_ID`, `POINT_GOOGLE_SECRET` | Cliente web con retorno exacto a `https://api.cobrario.com/mock/identity/google`. Se admite Gmail o un dominio de Workspace acreditado por Google. |
| [Iniciar sesión con Apple](https://developer.apple.com/documentation/signinwithapple/configuring-your-environment-for-sign-in-with-apple) | `POINT_APPLE_ID`, `POINT_APPLE_TEAM`, `POINT_APPLE_KEY_ID`, `POINT_APPLE_PRIVATE_KEY_FILE` | Services ID web, equipo, identificador y ruta absoluta a la clave privada PKCS#8. Permitir el retorno por POST a `https://api.cobrario.com/mock/identity/apple`. |

### Preparación de las cuentas

El perfil de trabajo privado es `.tools/production/identity.env`. Usa permisos 0700 para la carpeta y 0600 para el perfil y la clave de Apple. Este perfil está fuera de Git y del contexto Docker. Solo se carga de forma explícita con `bun run check:identity:local`. El comando señala los proveedores pendientes sin enviar datos ni crear la base. En el servidor final ajusta las rutas a ese equipo e inyecta los secretos únicamente en el servicio de identidad. Guarda los secretos en el gestor del entorno y evita compartirlos en chat, capturas o comandos.

1. **Correo**. Crea la [cuenta de Resend](https://resend.com/signup) y agrega `avisos.cobrario.com` en [Domains](https://resend.com/domains). El dominio principal usa servidores con el [patrón de IONOS](https://www.ionos.com/help/domains/general-information-about-dns-settings/default-dns-settings-for-11-ionos-domains/). Cuando se autoricen los cambios de DNS, carga solo los registros para SPF y DKIM generados por [Resend](https://resend.com/docs/add-a-domain). Conserva los MX del dominio principal. Verifica el estado del subdominio y genera una [clave de solo envío](https://resend.com/docs/dashboard/api-keys/permissions) limitada a ese subdominio. El remitente es `Cobrario <seguridad@avisos.cobrario.com>`.
2. **SMS**. Completa el alta de [Twilio](https://www.twilio.com/docs/usage/trials) con tu correo y celular. Usa Programmable Messaging. Selecciona un remitente numérico compatible con [México](https://www.twilio.com/en-us/guidelines/mx/sms) y revisa los [permisos geográficos](https://help.twilio.com/articles/223181108). Autoriza el coste antes de contratar un número o activar envíos. Usa una [API Key dedicada](https://www.twilio.com/docs/usage/requests-to-twilio). El SID de cuenta empieza por AC y el de la clave por SK. El servidor admite `POINT_TWILIO_TOKEN` por compatibilidad solo si ambos campos de la clave están vacíos. Antes del lanzamiento prueba un SMS personalizado en una cuenta habilitada para ese uso.
3. **Google**. Usa un proyecto de Google Cloud para producción, con [marca](https://console.cloud.google.com/auth/branding), audiencia externa, correo de soporte y permisos `openid email`. Registra `cobrario.com` como dominio autorizado y crea un [cliente web](https://console.cloud.google.com/auth/clients) para el puente de identidad. Copia el [retorno exacto](https://developers.google.com/identity/protocols/oauth2/web-server) de la tabla. La [verificación de marca](https://developers.google.com/identity/verification/authentication-verification) requiere preparar el sitio público, la política de privacidad y la acreditación del dominio. Mantén pendiente la publicación hasta que estén aprobados.
4. **Apple**. Antes de contratar la [membresía](https://developer.apple.com/programs/enroll/), considera que el [acceso web](https://developer.apple.com/documentation/signinwithapple/configuring-your-environment-for-sign-in-with-apple) requiere una app en App Store con Sign in with Apple. Cuando esté disponible, vincula el Services ID al App ID primario, registra ambos dominios y el retorno de la tabla. Configura el relay de correo para quienes oculten su dirección. Protege el archivo original como `.tools/production/apple.p8`. Si el gestor inyecta la clave directamente usa `POINT_APPLE_PRIVATE_KEY` y deja vacía la ruta. Configurar ambos campos deshabilita Apple.

Ambos productos usan el mismo puente de identidad de Wallet. El registro público y la recuperación requieren que estén configurados los dos servicios de entrega. Con uno ausente, las cuentas existentes conservan el acceso por contraseña o PIN. Las opciones de Google y Apple solo aparecen para proveedores configurados. El alta privada para el primer propietario continúa disponible en [Producción](PRODUCCION.md).

**Acceso con Google o Apple**. Primero registra la cuenta de Cobrario o Wallet y verifica sus dos contactos. Para una cuenta antigua, verifica los datos usando también tu contraseña o PIN actual. En el acceso escribe tu negocio y usuario o tu celular de Wallet y elige el proveedor. En su navegador usa el mismo correo verificado. Si Apple oculta tu correo, la dirección de retransmisión tiene que coincidir con la registrada. Vuelve a la pantalla de Cobrario e introduce el código de ocho dígitos dentro de dos minutos. El primer ingreso asocia el identificador del proveedor. Una cuenta externa distinta con el mismo correo no puede sustituirlo.

**Operación**. Configura los orígenes de [Producción](PRODUCCION.md), TLS y límites de solicitudes por IP en el proxy. Evita registrar cuerpos, cookies, URL completas de retorno y códigos. Los desafíos son temporales y se guardan en memoria en un único proceso. Para operar con varias instancias se requiere almacenamiento compartido con caducidad, consumo atómico y límites globales. La base contiene teléfonos, correos, claves públicas e identificadores externos. Restringe el acceso y protege los respaldos.

## Comprobación sin publicar

- `bun test tests`, `bun run test:backend` y `bun run test:release` comprueban caducidad, límites, aislamiento, sesiones y registro. La última prueba intercepta el tráfico de proveedores y firma respuestas sintéticas de Google y Apple con claves temporales.
- `bun run build:release` seguido de `bun run test:access:ui` verifica la interfaz de caja con respuestas simuladas. Sobre el servidor temporal de `start:identity`, ejecuta `bun run test:access:pos` y `bun run test:access:wallet`. Requieren Chrome, crean cuentas ficticias y respetan el minuto de espera entre códigos. La segunda prueba utiliza un autenticador virtual.
- En `mobile`, `flutter test --no-pub --dart-define=POINT_IDENTITY_E2E=true test/identity_live_test.dart` comprueba Flutter contra el mismo servidor. Para las pruebas anteriores de sincronización y ventas usa `start:rust` sin verificación.
- Antes de abrir el registro al público, confirma la entrega a destinatarios autorizados, el ingreso con los dos proveedores reales, el rechazo de una cuenta equivocada y la biometría en dispositivos físicos. Comprueba también que las sesiones previas se cierran después de recuperar el acceso.
