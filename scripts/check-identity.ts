// Offline configuration check. Do not print secret values, contact a provider,
// send a code, create an application or alter the local database.
import { isAbsolute } from 'node:path';
import { brevoConfig, fallbackConfig, twilioConfig } from './identity-codes';
import { socialLogins } from './identity-social';

const env = process.env;
const failures: string[] = [];
if (!isAbsolute(env.POINT_API_DB ?? ''))
  failures.push('POINT_API_DB debe ser una ruta absoluta privada.');
if (
  env.POINT_IDENTITY_LOCAL === '1' ||
  env.POINT_WALLET_DEMO === '1' ||
  env.POINT_MP_TENANT ||
  env.POINT_MP_TEST_TOKEN
)
  failures.push('Desactiva el modo local, la demo y la terminal de prueba.');
if (Bun.argv.includes('--wallet') && !twilioConfig(env))
  failures.push(
    'Twilio necesita Account SID (AC), API Key SID (SK), secreto y número SMS internacional.',
  );
if (!brevoConfig(env)) failures.push('Brevo necesita credenciales SMTP y un remitente verificado.');
if ((env.POINT_MAIL_FALLBACK || env.POINT_RESEND_KEY) && !fallbackConfig(env))
  failures.push('Para habilitar el respaldo configura POINT_MAIL_FALLBACK=resend y POINT_RESEND_KEY.');
const { enabled } = socialLogins(true);
if (Bun.argv.includes('--social') && !enabled.google)
  failures.push('Google necesita el ID de cliente OAuth web y su secreto.');
if (Bun.argv.includes('--social') && !enabled.apple)
  failures.push(
    'Apple necesita Services ID, Team ID, Key ID y clave P-256 PKCS#8 válida. Para un .p8 usa ruta absoluta privada y permisos 0600.',
  );
if (!/^[0-9a-f]{64}$/.test(env.POINT_TOTP_KEY ?? ''))
  failures.push('Falta la clave de cifrado de los autenticadores.');
if (failures.length) {
  for (const note of failures) console.error('Pendiente · ' + note);
  process.exitCode = 1;
} else
  console.log(
    'Configuración local completa. Falta validar la entrega y los proveedores en el entorno de destino.',
  );
