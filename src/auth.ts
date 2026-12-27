import { posApi, buyerApi, release, connectedWallet } from './connection';

type Product = 'wallet' | 'pos';
export type AuthConfig = {
  emailOnly?: boolean;
  verification: boolean;
  legacy: boolean;
  google: boolean;
  apple: boolean;
};
const inactive: AuthConfig = { verification: false, legacy: false, google: false, apple: false };

export async function identity(app: Product, data: Record<string, unknown>): Promise<any> {
  const pos = app === 'pos';
  let response: Response;
  try {
    response = await fetch((pos ? posApi : buyerApi) + 'identity', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      redirect: 'error',
      cache: 'no-store',
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw Error('No se pudo conectar con Cobrario. Comprueba tu conexión.');
  }
  if (!response.ok) {
    const message: Record<number, string> = {
      400: 'Revisa los datos e inténtalo de nuevo.',
      401: 'Los códigos o los datos de acceso son incorrectos o vencieron.',
      403: 'Vuelve a iniciar sesión para continuar.',
      409: 'La cuenta ya está vinculada. Inicia sesión o recupera tu acceso.',
      429: 'Espera un minuto antes de solicitar otro código.',
      503: 'Este servicio no está disponible por el momento.',
    };
    throw Error(message[response.status] ?? 'No se pudo completar la solicitud. Inténtalo de nuevo.');
  }
  return response.json();
}

export async function authConfig(app: Product): Promise<AuthConfig> {
  if (app === 'wallet' && !connectedWallet) return { ...inactive, legacy: !release };
  try {
    const result = await identity(app, { action: 'config' });
    return {
      emailOnly: result.emailOnly === true,
      verification: result.verification === true,
      legacy: !release && result.legacy === true,
      google: result.google === true,
      apple: result.apple === true,
    };
  } catch {
    return { ...inactive };
  }
}

export async function socialStart(
  app: Product,
  provider: 'google' | 'apple',
  fields: Record<string, string>,
): Promise<{ url: string; request: string }> {
  const native = '__TAURI_INTERNALS__' in window;
  const popup = native ? null : window.open('about:blank', '_blank');
  if (popup) popup.opener = null;
  try {
    const result = await identity(app, { ...fields, action: 'social', provider });
    const url = new URL(result.url);
    const expected =
      provider === 'google'
        ? 'https://accounts.google.com/o/oauth2/v2/auth'
        : 'https://appleid.apple.com/auth/authorize';
    if (url.origin + url.pathname !== expected || url.username || url.password)
      throw Error('Proveedor no válido.');
    if (native) {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('open_identity', { url: url.href });
    } else if (popup) popup.location.replace(url.href);
    return { url: url.href, request: result.request };
  } catch (e) {
    popup?.close();
    throw e;
  }
}

export async function passkeyAvailable() {
  if (
    !connectedWallet ||
    !isSecureContext ||
    !window.PublicKeyCredential ||
    location.hostname === '127.0.0.1'
  )
    return false;
  try {
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

export async function enrollPasskey(session: string): Promise<void> {
  const { startRegistration } = await import('@simplewebauthn/browser');
  const { options, challenge } = await identity('wallet', { action: 'enroll-options', session });
  const credential = await startRegistration({ optionsJSON: options });
  await identity('wallet', { action: 'enroll', session, challenge, credential });
}

export async function removePasskeys(session: string): Promise<void> {
  await identity('wallet', { action: 'remove', session });
}

export async function passkeyLogin(): Promise<{ ticket: string }> {
  const { startAuthentication } = await import('@simplewebauthn/browser');
  const { options, challenge } = await identity('wallet', { action: 'passkey-options' });
  const credential = await startAuthentication({ optionsJSON: options });
  return identity('wallet', { action: 'passkey', challenge, credential });
}
