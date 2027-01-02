// Only available in the isolated staging image. Keep credentials out of the build,
// process arguments, Compose labels, responses and all client-facing assets.
import { lstatSync, readFileSync, existsSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { stagingImage } from '../src/wallet-origins';
export function stagingProfile() {
  if (!stagingImage || process.env.POINT_API_DB !== '/data/point.sqlite')
    throw Error('Perfil no disponible.');
  const root = '/data/pilot';
  if (!existsSync(root + '/runtime.json')) return;
  const info = lstatSync(root);
  if (!info.isDirectory() || info.mode & 0o077 || info.uid !== process.getuid?.())
    throw Error('Carpeta de perfil inválida.');
  function read(name: string) {
    const file = root + '/' + name + '.json';
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 65536 || stat.mode & 0o077 || stat.uid !== info.uid)
      throw Error('Archivo de perfil inválido.');
    try {
      return JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      throw Error('Perfil de prueba no válido.');
    }
  }
  const runtime = read('runtime');
  if (
    runtime.environment !== 'hosted-staging' ||
    !/^operacion-cobrario\/[a-f0-9]{32}$/.test(runtime.POINT_SUPER_ADMIN) ||
    !/^[a-f0-9]{64}$/.test(runtime.POINT_TOTP_KEY)
  )
    throw Error('Falta la identidad privada de pruebas.');
  process.env.POINT_SUPER_ADMIN = runtime.POINT_SUPER_ADMIN;
  for (const key of ['POINT_MAP_PRIVACY_URL', 'POINT_MAP_CONTROLLER']) {
    delete process.env[key];
    if (typeof runtime[key] === 'string' && runtime[key].trim()) process.env[key] = runtime[key];
  }
  if (runtime.POINT_SUPPORT_AGENTS !== undefined) {
    const operators = runtime.POINT_SUPPORT_AGENTS;
    if (
      typeof operators !== 'string' ||
      (operators.trim() &&
        !operators.split(',').every((pair) => /^[a-z0-9_@.-]{3,64}\/[a-f0-9]{32}$/.test(pair.trim())))
    )
      throw Error('Perfil de agentes de soporte no válido.');
    process.env.POINT_SUPPORT_AGENTS = operators;
  }
  process.env.POINT_TOTP_KEY = runtime.POINT_TOTP_KEY;
  if (runtime.appTenants !== undefined) {
    if (!Array.isArray(runtime.appTenants) ||
        !runtime.appTenants.every((v: unknown) => typeof v === 'string' && /^[a-z0-9_@.-]{3,64}$/.test(v)))
      throw Error('Revisa los negocios autorizados para la migración.');
    process.env.POINT_APP_TENANTS = runtime.appTenants.join(',');
  }
  if (runtime.pauseWalletCases === true) process.env.POINT_PAUSE_WALLET_CASES = '1';
  const cfg = read('providers');
  for (const k of [
    'POINT_MP_WEBHOOK_SECRET',
    'POINT_BREVO_USER',
    'POINT_BREVO_PASSWORD',
    'POINT_MAIL_FROM',
    'POINT_MAIL_ALLOWLIST',
    'POINT_FCM_ADMIN_ANDROID',
    'POINT_FCM_ADMIN_IOS',
    'POINT_FCM_ANDROID',
    'POINT_FCM_WEB',
    'POINT_FCM_SERVICE_ACCOUNT',
  ]) {
    if (typeof cfg[k] === 'string' && cfg[k]) process.env[k] = cfg[k];
  }
  // Enable a wildcard only after DNS, SNI and alias isolation have passed.
  delete process.env.POINT_STOREFRONT_DNS;
  delete process.env.POINT_STOREFRONT_ALIASES;
  if (existsSync(root + '/domains.json')) {
    const { slugs, wildcard, proxy } = read('domains');
    if (wildcard === true) process.env.POINT_STOREFRONT_DNS = '1';
    if (
      typeof proxy === 'string' &&
      isIPv4(proxy) &&
      /^(10\.|172\.(1[6-9]|2[0-9]|3[0-1])\.)/.test(proxy)
    )
      process.env.POINT_TRUSTED_PROXY = proxy;
    if (!Array.isArray(slugs) || !slugs.every((s) => ['laveracruzana', 'papelytinta'].includes(s)))
      throw Error('Dominio de prueba no válido.');
    process.env.POINT_STOREFRONT_ALIASES = slugs.join(',');
  }
  if (typeof cfg.POINT_MP_SANDBOX_SELLER === 'string' && cfg.POINT_MP_SANDBOX_SELLER) {
    process.env.POINT_MP_TENANT = 'la-veracruzana';
    return cfg.POINT_MP_SANDBOX_SELLER as string;
  }
}
