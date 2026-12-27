import { createRemoteJWKSet, jwtVerify, SignJWT, type JWTPayload } from 'jose';
import { createPrivateKey, timingSafeEqual, type KeyObject } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { gatewayOrigin } from '../src/wallet-origins';
import {
  AuthError,
  digest,
  digits,
  field,
  randomId,
  emailAddress,
  target,
  type App,
  type Data,
  type Target,
} from './identity-codes';

const google = 'https://accounts.google.com',
  apple = 'https://appleid.apple.com';
const providers = {
  google: {
    authorize: google + '/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    keys: createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs')),
    issuer: [google, 'accounts.google.com'],
  },
  apple: {
    authorize: apple + '/auth/authorize',
    token: apple + '/auth/token',
    keys: createRemoteJWKSet(new URL(apple + '/auth/keys')),
    issuer: [apple],
  },
};
type Provider = keyof typeof providers;
type Claim = { provider: Provider; subject: string; email: string };
type Pending = {
  provider: Provider;
  target: Target;
  expires: number;
  request: string;
  nonce: string;
  verifier: string;
};
type Completed = { claim: Claim; target: Target; proof: Buffer; attempts: number; expires: number };
const callback = (provider: Provider) => gatewayOrigin + '/mock/identity/' + provider;
const env = process.env;
function clientID(p: Provider) {
  return p === 'google' ? env.POINT_GOOGLE_ID : env.POINT_APPLE_ID;
}
// A key can be mounted separately, so the .p8 need never be pasted into a shell or an env file.
export function appleSigningKey(config: Record<string, string | undefined>): KeyObject | undefined {
  const file = config.POINT_APPLE_PRIVATE_KEY_FILE;
  let pem = config.POINT_APPLE_PRIVATE_KEY?.replaceAll('\\n', '\n');
  try {
    if (file) {
      if (pem || !isAbsolute(file)) return;
      const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const info = fstatSync(fd);
        if (!info.isFile() || info.mode & 0o077 || info.size > 8192) return;
        pem = readFileSync(fd, 'utf8');
      } finally {
        closeSync(fd);
      }
    }
    if (!pem?.startsWith('-----BEGIN PRIVATE KEY-----')) return;
    const key = createPrivateKey(pem);
    if (key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1')
      return key;
  } catch {
    // Keep malformed or inaccessible credentials out of logs and disable this provider.
    return;
  }
}

async function clientSecret(p: Provider, key?: KeyObject) {
  if (p === 'google') return env.POINT_GOOGLE_SECRET!;
  if (!key) throw new AuthError(503);
  return new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid: env.POINT_APPLE_KEY_ID! })
    .setIssuer(env.POINT_APPLE_TEAM!)
    .setSubject(clientID(p)!)
    .setAudience(apple)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(key);
}

export function providerClaim(
  provider: Provider,
  payload: JWTPayload,
  nonce: string,
  audience: string,
): Claim {
  if (
    !payload.sub ||
    payload.nonce !== nonce ||
    !['true', true].includes(payload.email_verified as boolean | string) ||
    (payload.azp !== undefined && payload.azp !== audience)
  )
    throw new AuthError(401);
  const email = emailAddress(payload.email);
  // Google cannot attest continued ownership of a third-party mailbox.
  if (provider === 'google' && !email.endsWith('@gmail.com') && !payload.hd) throw new AuthError(401);
  return { provider, subject: payload.sub, email };
}
async function exchange(pending: Pending, code: string, appleKey?: KeyObject) {
  const { provider, verifier, nonce } = pending;
  const source = providers[provider],
    audience = clientID(provider)!;
  const response = await fetch(source.token, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(6500),
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: audience,
      client_secret: await clientSecret(provider, appleKey),
      code,
      redirect_uri: callback(provider),
      ...(provider === 'google' ? { code_verifier: verifier } : {}),
    }),
  });
  if (!response.ok) throw new AuthError(401);
  const { id_token } = await response.json();
  const { payload } = await jwtVerify(id_token, source.keys, {
    issuer: source.issuer,
    audience,
    algorithms: ['RS256'],
    requiredClaims: ['nonce', 'sub', 'exp', 'iat', 'email', 'email_verified'],
    maxTokenAge: '10m',
    clockTolerance: 10,
  });
  return providerClaim(provider, payload, nonce, audience);
}

function resultPage(code?: string) {
  const content = code
    ? '<h1>Confirma tu acceso</h1><p>Vuelve a la pantalla donde iniciaste sesión y escribe este código en los próximos dos minutos.</p><strong>' +
      code +
      '</strong><p>No lo compartas. Si no pediste este acceso, cierra esta ventana.</p>'
    : '<h1>Acceso incompleto</h1><p>Vuelve a Cobrario e inténtalo de nuevo con una cuenta de correo verificada.</p>';
  return new Response(
    '<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Acceso a Cobrario</title><style>body{background:#f4f7ff;color:#15233a;font:17px/1.5 system-ui;margin:12vh auto;padding:20px;max-width:440px}main{background:white;padding:32px;border-radius:20px}b,strong{color:#2456cc}strong{font-size:32px;letter-spacing:4px}h1{font-size:26px}</style><main><b>Cobrario</b>' +
      content +
      '</main></html>',
    {
      status: code ? 200 : 400,
      headers: {
        'Content-Type': 'text/html; charset=UTF-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      },
    },
  );
}

export function socialLogins(release: boolean, authorize = exchange) {
  const appleKey = release ? appleSigningKey(env) : undefined;
  const enabled = {
    google:
      release &&
      /^[\w-]+\.apps\.googleusercontent\.com$/.test(clientID('google') ?? '') &&
      !!env.POINT_GOOGLE_SECRET?.trim(),
    apple:
      release && !!(clientID('apple') && env.POINT_APPLE_TEAM && env.POINT_APPLE_KEY_ID && appleKey),
  };
  const pending = new Map<string, Pending>(),
    completed = new Map<string, Completed>();
  return {
    enabled,
    start(app: App, data: Data) {
      const provider = field(data.provider, /^(google|apple)$/) as Provider;
      if (!enabled[provider]) throw new AuthError(503);
      const now = Date.now();
      for (const map of [pending, completed])
        for (const [id, item] of map) if (item.expires <= now) map.delete(id);
      if (pending.size + completed.size >= 200) throw new AuthError(429);
      const state = randomId(),
        nonce = randomId(),
        verifier = randomId(),
        request = randomId();
      pending.set(state, {
        provider,
        target: target(app, data),
        expires: now + 300000,
        nonce,
        verifier,
        request,
      });
      const params = new URLSearchParams({
        client_id: clientID(provider)!,
        redirect_uri: callback(provider),
        response_type: 'code',
        nonce,
        state,
        ...(provider === 'google'
          ? {
              scope: 'openid email',
              prompt: 'select_account',
              code_challenge: digest(verifier).toString('base64url'),
              code_challenge_method: 'S256',
            }
          : { scope: 'email', response_mode: 'form_post' }),
      });
      return { request, url: providers[provider].authorize + '?' + params };
    },
    async callback(req: Request, provider: Provider) {
      try {
        if (!enabled[provider] || req.method !== (provider === 'apple' ? 'POST' : 'GET'))
          return resultPage();
        const params =
          provider === 'apple' ? new URLSearchParams(await req.text()) : new URL(req.url).searchParams;
        const state = params.get('state') ?? '',
          code = params.get('code');
        const item = pending.get(state);
        if (!item || item.provider !== provider || item.expires <= Date.now()) return resultPage();
        pending.delete(state);
        if (!code || params.has('error')) return resultPage();
        const claim = await authorize(item, code, appleKey);
        const short = digits(8);
        completed.set(item.request, {
          claim,
          target: item.target,
          proof: digest(short),
          attempts: 0,
          expires: Date.now() + 120000,
        });
        return resultPage(short);
      } catch {
        return resultPage();
      }
    },
    redeem(app: App, data: Data) {
      const id = field(data.request, /^[\w-]{43}$/);
      const entry = completed.get(id);
      if (!entry || entry.target.app !== app || entry.expires <= Date.now()) throw new AuthError(401);
      if (++entry.attempts >= 5) completed.delete(id);
      if (!timingSafeEqual(digest(field(data.code, /^\d{8}$/)), entry.proof)) throw new AuthError(401);
      completed.delete(id);
      return { target: entry.target, ...entry.claim };
    },
  };
}
