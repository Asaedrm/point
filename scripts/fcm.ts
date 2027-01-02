// No user-supplied text or URLs cross the FCM boundary. This module is only
// imported by the Bun bridge. The Rust process never needs provider secrets.
import { lstatSync, readFileSync } from 'node:fs';
import { createPrivateKey } from 'node:crypto';
import { SignJWT } from 'jose';

const oauth = 'https://oauth2.googleapis.com/token';
const scope = 'https://www.googleapis.com/auth/firebase.messaging';
const messages = {
  blocked: 'Hay un bloqueo de soporte. Abre Admin para revisar los casos pendientes.',
  order: 'Nuevo pedido en tu tienda. Abre Caja para prepararlo.',
  stock: 'Un producto llegó al mínimo. Revisa el inventario.',
  cut: 'Se registró un corte de caja. Revisa el cierre.',
  refund: 'Se registró una devolución. Consulta el historial.',
};
type Platform = 'web' | 'android' | 'ios';
type AppConfig = {
  apiKey: string;
  appId: string;
  messagingSenderId: string;
  projectId: string;
  vapidKey?: string;
};
type Job = { id: number; attempt: number; fid: string; platform: Platform; kind: keyof typeof messages };
type Transport = (url: string, init: RequestInit) => Promise<Response>;
type Env = Record<string, string | undefined>;

function app(raw: string | undefined, project: string, platform: Platform): AppConfig | undefined {
  if (!raw) return;
  const { apiKey, appId, messagingSenderId, projectId, vapidKey } = JSON.parse(raw);
  if (
    projectId !== project ||
    typeof apiKey !== 'string' ||
    !/^[A-Za-z0-9_-]{25,60}$/.test(apiKey) ||
    typeof messagingSenderId !== 'string' ||
    !/^\d{5,20}$/.test(messagingSenderId) ||
    typeof appId !== 'string' ||
    !appId.startsWith('1:' + messagingSenderId + ':' + platform + ':') ||
    !/^[0-9a-z:]+$/.test(appId) ||
    (platform === 'web' && (typeof vapidKey !== 'string' || !/^[A-Za-z0-9_-]{87}$/.test(vapidKey)))
  ) {
    throw Error();
  }
  // Explicit allowlist. Never spread environment JSON into a public response.
  return { apiKey, appId, messagingSenderId, projectId, ...(platform === 'web' ? { vapidKey } : {}) };
}

export function firebase(env: Env, send: Transport = fetch) {
  if (!env.POINT_FCM_SERVICE_ACCOUNT && !env.POINT_FCM_SERVICE_FILE) return null;
  try {
    const file = env.POINT_FCM_SERVICE_FILE;
    if (file) {
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.size > 32768 || stat.mode & 0o077 || env.POINT_FCM_SERVICE_ACCOUNT)
        throw Error();
    }
    const data = JSON.parse(file ? readFileSync(file, 'utf8') : env.POINT_FCM_SERVICE_ACCOUNT!);
    const { project_id: project, client_email: email, private_key: pem } = data;
    if (
      data.type !== 'service_account' ||
      typeof project !== 'string' ||
      !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project) ||
      typeof email !== 'string' ||
      !email.endsWith('.gserviceaccount.com')
    )
      throw Error();
    const key = createPrivateKey(pem);
    if (key.asymmetricKeyType !== 'rsa') throw Error();
    const clients = {
      web: app(env.POINT_FCM_WEB, project, 'web'),
      android: app(env.POINT_FCM_ANDROID, project, 'android'),
      ios: app(env.POINT_FCM_IOS, project, 'ios'),
    };
    const admin = {
      android: app(env.POINT_FCM_ADMIN_ANDROID, project, 'android'),
      ios: app(env.POINT_FCM_ADMIN_IOS, project, 'ios'),
      web: undefined,
    };
    if (!clients.web && !clients.android && !clients.ios && !admin.android && !admin.ios) return null;
    let access = '';
    let until = 0;
    const request = (url: string, body: string | URLSearchParams, authorization?: string) =>
      send(url, {
        method: 'POST',
        redirect: 'error',
        body,
        signal: AbortSignal.timeout(8000),
        headers: authorization
          ? { Authorization: 'Bearer ' + authorization, 'Content-Type': 'application/json' }
          : { 'Content-Type': 'application/x-www-form-urlencoded' },
      });

    async function authorize() {
      if (access && Date.now() < until) return access;
      const assertion = await new SignJWT({ scope })
        .setProtectedHeader({ alg: 'RS256' })
        .setIssuer(email)
        .setAudience(oauth)
        .setIssuedAt()
        .setExpirationTime('55m')
        .sign(key);
      const result = await request(
        oauth,
        new URLSearchParams({
          assertion,
          grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        }),
      );
      const body = await result.json();
      if (
        !result.ok ||
        typeof body?.access_token !== 'string' ||
        !body.access_token ||
        !Number.isFinite(body.expires_in) ||
        body.expires_in <= 60
      )
        throw Error();
      until = Date.now() + (Math.min(3600, body.expires_in) - 60) * 1000;
      access = body.access_token;
      return access;
    }

    async function deliver(jobs: Job[]) {
      if (!jobs.length) return [];
      const token = await authorize();
      return Promise.all(
        jobs.map(async ({ id, attempt, kind, fid, platform }) => {
          const receipt = { id, attempt, fid };
          const operator = kind === 'blocked';
          if (!(operator ? admin : clients)[platform] || !Object.hasOwn(messages, kind))
            return { ...receipt, outcome: 'discard' };
          const notification = { title: operator ? 'Cobrario Admin' : 'Cobrario', body: messages[kind] };
          const message = {
            fid,
            notification,
            data: { kind, delivery: String(id) },
            ...(platform === 'web'
              ? { webpush: { headers: { TTL: '300' } } }
              : platform === 'android'
                ? { android: { ttl: '300s', notification: { tag: 'cobrario-' + id } } }
                : {
                    apns: {
                      headers: {
                        'apns-expiration': String(Math.floor(Date.now() / 1000) + 300),
                        'apns-collapse-id': 'cobrario-' + id,
                      },
                    },
                  }),
          };
          try {
            const result = await request(
              'https://fcm.googleapis.com/v1/projects/' + project + '/messages:send',
              JSON.stringify({ message }),
              token,
            );
            const body = await result.json().catch(() => null);
            if (result.ok && typeof body?.name === 'string') return { ...receipt, outcome: 'accepted' };
            if (
              result.status === 404 &&
              Array.isArray(body?.error?.details) &&
              body.error.details.some((item: any) => item?.errorCode === 'UNREGISTERED')
            )
              return { ...receipt, outcome: 'invalid' };
            if (result.status === 401) until = 0;
            if (result.status === 400) return { ...receipt, outcome: 'discard' };
            const seconds = Number(result.headers.get('Retry-After'));
            return {
              ...receipt,
              outcome: 'retry',
              retryAfter: Number.isSafeInteger(seconds) ? seconds : 0,
            };
          } catch {
            return { ...receipt, outcome: 'retry' };
          }
        }),
      );
    }
    return { clients, admin, deliver };
  } catch {
    // JSON parse errors can include fragments of secrets.
    throw Error('Configuración FCM inválida. Revisa la cuenta de servicio y las apps de Firebase.');
  }
}

export function pushWorker(port: number, secret: string, shutdown?: AbortSignal) {
  const provider = firebase(process.env);
  if (!provider) return null;
  const call = async (path: 'claim' | 'finish', results?: object[]) => {
    const result = await fetch('http://127.0.0.1:' + port + '/v1/push/' + path, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(4500),
      headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
      body: results ? JSON.stringify(results) : undefined,
    });
    if (!result.ok) throw Error();
    return result.json();
  };
  async function work() {
    if (shutdown?.aborted) return;
    let delay = 4000;
    try {
      const jobs: Job[] = await call('claim');
      if (jobs.length) {
        const results = await provider!.deliver(jobs);
        await call('finish', results);
        if (results.some((r) => r.outcome !== 'accepted'))
          console.warn('FCM · lote con avisos pendientes o rechazados');
        if (jobs.length === 12) delay = 250;
      }
    } catch {
      if (shutdown?.aborted) return;
      delay = 30000;
      console.warn('FCM · entrega suspendida temporalmente');
    }
    if (!shutdown?.aborted) setTimeout(work, delay).unref();
  }
  setTimeout(work, 1000).unref();
  return { ...provider.clients, admin: provider.admin };
}
