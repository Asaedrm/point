import { AuthError } from './identity-codes';
import { identityGateway } from './identity';
import { randomBytes } from 'node:crypto';
import { walletSession, walletCookie } from './wallet-session';
import { readFileSync, lstatSync } from 'node:fs';
import { sandbox } from './mercado-pago';
import {
  rustPointOrigins,
  rustAdminOrigins,
  rustWalletOrigins,
  releasePointOrigins,
  walletOrigin,
  releaseAdminOrigins,
  releaseWalletOrigins,
} from '../src/wallet-origins';

const buyer = new Set(['identity', 'login', 'logout', 'read', 'demo', 'store', 'place', 'track']);
const register = new Set([
  'info',
  'resolve',
  'deliver',
  'redeem',
  'balance',
  'publish',
  'orders',
  'order-status',
]);

// Local, server-side adapter. Never forward caller-supplied authorization or arbitrary URLs.
export function rustBridge(port: number, token: string, release = false) {
  const publicUrl = (release ? walletOrigin : rustWalletOrigins[0]) + '/';
  const customers = release ? releaseWalletOrigins : rustWalletOrigins;
  const employees = release ? releasePointOrigins : rustPointOrigins;
  const owners = release ? releaseAdminOrigins : rustAdminOrigins;
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[a-f0-9]{64}$/i.test(token))
    throw Error('Falta la conexión privada a Cobrario API.');
  const accounts = identityGateway(port, token, release);
  const tenant = process.env.POINT_MP_TENANT;
  let terminal: ReturnType<typeof sandbox> | undefined;
  if (!release && tenant) {
    const path = '.tools/mp-seller-token';
    if (!lstatSync(path).isFile() || (lstatSync(path).mode & 0o077) !== 0)
      throw Error('Protege la credencial de prueba con permisos 0600.');
    terminal = sandbox(readFileSync(path, 'utf8').trim());
  }
  let start = Date.now();
  let attempts = 0,
    writes = 0,
    logins = 0;
  return async (req: Request) => {
    const { pathname, search } = new URL(req.url);
    if (pathname === '/mock/identity/apple') return accounts.callback(req, 'apple');
    if (pathname === '/mock/identity/google') return accounts.callback(req, 'google');
    const pos = pathname.startsWith('/api/pos/');
    const action = pathname.slice(pos ? '/api/pos/'.length : '/mock/'.length);
    if (pos ? !/^[a-z][a-z-]*(\/[a-z-]+)?$/.test(action) : !buyer.has(action) && !register.has(action))
      return new Response(null, { status: 404 });
    if (
      pos &&
      (action === 'internal-approval' ||
        (release &&
          ((action === 'register' && !accounts.config.verification) ||
            action === 'terminal' ||
            action === 'invoices')))
    )
      return new Response(null, { status: 404 });
    const origin = req.headers.get('Origin');
    if (release && !pos && (action === 'demo' || (register.has(action) && action !== 'info')))
      return new Response(null, { status: 404 });
    const admin = !!origin && owners.includes(origin);
    const allowed = !pos && buyer.has(action) ? customers : pos && admin ? owners : employees;
    const campaigns = ['coupons', 'coupons/save'];
    if (!admin && pos && campaigns.includes(action)) return new Response(null, { status: 403 });
    if (
      admin &&
      (!pos ||
        ![
          'login',
          'logout',
          'me',
          'overview',
          'subscription',
          'branch-comparison',
          ...campaigns,
        ].includes(action))
    )
      return new Response(null, { status: 403 });
    const native =
      origin === 'tauri://localhost' ||
      origin === 'http://tauri.localhost' ||
      origin === 'https://tauri.localhost';
    const mobile =
      origin === null &&
      (pos || (register.has(action) && req.method === 'POST')) &&
      req.headers.get('X-Point-Client') === 'flutter';
    if (pos && action === 'device-session' && !mobile) return new Response(null, { status: 403 });
    if (!mobile && !(native && (pos || action === 'info')) && (!origin || !allowed.includes(origin)))
      return new Response(null, { status: 403 });
    const headers = {
      ...(origin ? { 'Access-Control-Allow-Origin': origin } : {}),
      'Access-Control-Allow-Headers': 'Content-Type, X-Point-Session, X-Point-Branch, X-Point-Binding',
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Methods': pos ? 'GET, POST, OPTIONS' : 'POST, OPTIONS',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      Vary: 'Origin',
    };
    const json = (data: unknown, status = 200) => Response.json(data, { status, headers });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (req.method !== 'POST' && !(pos && req.method === 'GET')) return json(null, 405);
    if (Date.now() - start >= 60000) {
      start = Date.now();
      attempts = writes = logins = 0;
    }
    if (++attempts > 3600) return json({ error: 'rate_limited' }, 429);
    if (['login', 'device-session', 'register', 'password'].includes(action) && ++logins > 30)
      return json({ error: 'rate_limited' }, 429);
    if (
      !pos &&
      !['info', 'demo', 'store', 'read', 'track', 'balance', 'orders'].includes(action) &&
      ++writes > 180
    )
      return json({ error: 'rate_limited' }, 429);
    if (!pos && action === 'info') return json({ url: publicUrl });
    const binding = req.headers.get('X-Point-Binding');
    if (action !== 'identity' && (admin || (release && pos && !native && !mobile)) && !binding)
      return json(null, 403);
    if (binding && (!pos || mobile || native || !/^[a-f0-9]{32}$/.test(binding))) return json(null, 403);
    const cookie = 'point_pos_' + binding;
    const internal = new Headers({
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + token,
    });
    if (pos) {
      if (mobile && action === 'device-session') {
        if (req.method !== 'POST') return json(null, 405);
        internal.set('X-Point-Client', 'flutter');
      }
      for (const key of ['X-Point-Session', 'X-Point-Branch']) {
        const value = req.headers.get(key);
        if (value) internal.set(key, value);
      }
      if (binding) {
        internal.delete('X-Point-Session');
        const session = req.headers
          .get('Cookie')
          ?.split(';')
          .map((x) => x.trim())
          .find((x) => x.startsWith(cookie + '='))
          ?.slice(cookie.length + 1);
        if (session && /^[0-9a-f]{64}$/.test(session)) internal.set('X-Point-Session', session);
      }
    }
    try {
      if (pos && action === 'terminal') {
        if (!terminal || req.method !== 'POST') return json(null, 403);
        const request = async (route: string, body?: object) =>
          fetch('http://127.0.0.1:' + port + '/v1/pos/' + route, {
            method: body ? 'POST' : 'GET',
            headers: internal,
            body: body ? JSON.stringify(body) : undefined,
            redirect: 'error',
            signal: AbortSignal.timeout(4500),
          });
        const me = await request('me');
        if (!me.ok) return json(null, me.status);
        const { scope } = await me.json();
        if (scope.tenant !== tenant) return json(null, 403);
        const draft = await req.json();
        const quote = await request('quote', { lines: draft.lines });
        if (!quote.ok || (await quote.json()).total !== draft.amount) return json(null, 409);
        const status = await terminal(scope, draft);
        if (status.state !== 'approved') return json(status);
        const approval = await request('internal-approval', {
          order: status.order,
          lines: draft.lines,
          amount: draft.amount,
        });
        return json(await approval.json(), approval.status);
      }
      let loginResponse: Response | undefined;
      let authBody: string | undefined;
      if (['login', 'register', 'identity'].includes(action)) {
        if (req.method !== 'POST') return json(null, 405);
        const data = await req.json().catch(() => null);
        if (!data || typeof data !== 'object' || Array.isArray(data)) return json(null, 400);
        const app = pos ? 'pos' : 'wallet';
        if (action === 'identity')
          return json(await accounts.action(app, data, origin ?? '', req.headers.get('Cookie') ?? ''));
        const result = await accounts.login(app, data, origin ?? '', action === 'register');
        if (result) loginResponse = Response.json(result);
        else if (
          mobile &&
          pos &&
          action === 'login' &&
          typeof data.password === 'string' &&
          req.headers.get('X-Point-Remember') === '1'
        ) {
          internal.set('X-Point-Client', 'flutter');
          internal.set('X-Point-Remember', '1');
        }
        // In verified mode /login cannot create an account via the old name field.
        authBody = JSON.stringify(
          !pos && !accounts.config.legacy ? { phone: data.phone, pin: data.pin } : data,
        );
      }
      let handle: string | undefined;
      let body: ArrayBuffer | string | undefined;
      if (release && !pos && (action === 'read' || action === 'logout')) {
        const data = await req.json().catch(() => null);
        const secret = walletSession(req.headers.get('Cookie') ?? '', data?.session);
        if (!secret) return json(null, 401);
        handle = data.session;
        body = JSON.stringify({ ...data, session: secret });
      } else if (req.method === 'POST') body = authBody ?? (await req.arrayBuffer());
      const path = pos ? 'pos/' + action + search : action;
      const response =
        loginResponse ??
        (await fetch('http://127.0.0.1:' + port + '/v1/' + path, {
          method: req.method,
          headers: internal,
          body,
          signal: AbortSignal.timeout(4500),
          redirect: 'error',
        }));
      if (!response.headers.get('Content-Type')?.startsWith('application/json')) {
        await response.body?.cancel();
        return json(null, response.status);
      }
      if (response.ok && release && !pos && (action === 'login' || handle)) {
        const data = await response.json();
        if (action === 'logout' && handle)
          return Response.json(data, {
            headers: { ...headers, 'Set-Cookie': walletCookie(handle, '') },
          });
        if (!data.session) return json(data);
        if (handle) return json({ ...data, session: handle });
        const alias = randomBytes(32).toString('hex');
        return Response.json(
          { ...data, session: alias },
          { headers: { ...headers, 'Set-Cookie': walletCookie(alias, data.session) } },
        );
      }
      if (response.ok && pos && action === 'me') {
        const profile = await response.json();
        return json({
          ...profile,
          card: release
            ? 'disabled'
            : profile.scope.tenant === tenant
              ? terminal
                ? 'sandbox'
                : 'disabled'
              : 'demo',
        });
      }
      if (response.ok && action === 'publish') {
        const { code } = await response.json();
        return json({ code, url: publicUrl + '#tienda/' + code });
      }
      if (response.ok && binding && ['login', 'register', 'logout', 'password'].includes(action)) {
        const { session, ...data } = await response.json();
        return Response.json(data, {
          headers: {
            ...headers,
            'Set-Cookie':
              cookie +
              '=' +
              (session || '') +
              '; Path=/api/pos/; HttpOnly; SameSite=Strict;' +
              (release ? ' Secure;' : '') +
              ' Max-Age=' +
              (session ? 43200 : 0),
          },
        });
      }
      return new Response(response.body, {
        status: response.status,
        headers: { ...headers, 'Content-Type': 'application/json' },
      });
    } catch (error) {
      if (error instanceof AuthError) return json({ error: 'identity' }, error.status);
      return json({ error: 'Cobrario API no disponible.' }, 503);
    }
  };
}
