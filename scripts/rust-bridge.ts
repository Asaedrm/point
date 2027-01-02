import { budgets, cleanImage, DecoderUnavailable, resolveShop, sourceIP } from './shop-gateway';
import { AuthError } from './identity-codes';
import { identityGateway } from './identity';
import { randomBytes } from 'node:crypto';
import { walletSession, walletCookie } from './wallet-session';
import { readFileSync, lstatSync } from 'node:fs';
import { sandbox } from './mercado-pago';
import { pointAccounts } from './point-accounts';
import { channelsBridge } from './mercado-libre';
import { pushWorker } from './fcm';
import { storefrontLinks, storefrontSlug } from './store-domain';
import {
  stagingImage,
  appOrigin,
  rustPointOrigins,
  rustAdminOrigins,
  rustWalletOrigins,
  releasePointOrigins,
  releaseAdminOrigins,
  releaseWalletOrigins,
} from '../src/wallet-origins';

const storefront = new Set(['store-domain', 'store', 'store-event', 'place', 'track', 'share-cart']);
const requester = ['support/cases', 'support/create', 'support/thread', 'support/reply'];
const buyer = new Set([
  ...requester,
  'identity',
  'login',
  'logout',
  'read',
  'credit',
  'loyalty',
  'demo',
  ...storefront,
]);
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
export function rustBridge(
  port: number,
  token: string,
  release = false,
  shutdown?: AbortSignal,
  pilotSeller?: string,
  production = false,
) {
  const customers = release ? releaseWalletOrigins : rustWalletOrigins;
  const publicUrl = customers[0] + '/';
  const employees = release ? releasePointOrigins : rustPointOrigins;
  const owners = release ? releaseAdminOrigins : rustAdminOrigins;
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[a-f0-9]{64}$/i.test(token))
    throw Error('Falta la conexión privada a Cobrario API.');
  // Optional staged rollout. Existing sessions can always drain unsent operations.
  const pilotBusinesses = process.env.POINT_APP_TENANTS?.split(',').map((v) => v.trim());
  const accounts = identityGateway(port, token, release);
  const push = pushWorker(port, token, shutdown);
  const tenant = process.env.POINT_MP_TENANT;
  const readers = pointAccounts(
    production && release && !stagingImage ? process.env.POINT_CARD_ACCOUNTS : undefined,
  );
  let terminal: ReturnType<typeof sandbox> | undefined;
  const pilot = stagingImage && release && tenant === 'la-veracruzana' && !!pilotSeller;
  if (pilot && pilotSeller) terminal = sandbox(pilotSeller);
  if (!release && tenant) {
    const path = '.tools/mp-seller-token';
    if (!lstatSync(path).isFile() || (lstatSync(path).mode & 0o077) !== 0)
      throw Error('Protege la credencial de prueba con permisos 0600.');
    terminal = sandbox(readFileSync(path, 'utf8').trim());
  }
  const publicBudget = budgets(),
    privateBudget = budgets();
  const resolve = resolveShop(port, token);
  const websiteBudget = budgets();
  const catalogBudget = budgets();
  // Process-local, short-lived visit handles never authorize an account action.
  const visits = new Map<string, number>();
  const lifetime = 30 * 60_000;
  let images = 0;
  return async (req: Request, peer?: string) => {
    const addr = sourceIP(req, peer);
    const { pathname, search } = new URL(req.url);
    if (pathname === '/mock/website') {
      const origin = req.headers.get('Origin');
      if (
        origin !== 'https://cobrario.com' ||
        search ||
        ['Cookie', 'Authorization', 'X-Point-Session', 'X-Point-Binding', 'X-Point-Branch'].some((h) =>
          req.headers.has(h),
        )
      )
        return new Response(null, { status: 403 });
      const headers = {
        'Access-Control-Allow-Origin': origin,
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Content-Type': 'application/json',
        'X-Content-Type-Options': 'nosniff',
      };
      if (req.method === 'OPTIONS') return new Response(null, { headers, status: 204 });
      if (!['GET', 'POST'].includes(req.method)) return new Response(null, { status: 405, headers });
      if (!websiteBudget('website:' + addr, 90) || !websiteBudget('website:all', 1800))
        return new Response(null, { headers, status: 429 });
      try {
        let body: string | undefined;
        let handle: string | undefined;
        if (req.method === 'POST') {
          if (!/^text\/plain(?:;\s*charset=utf-8)?$/i.test(req.headers.get('Content-Type') || ''))
            return new Response(null, { status: 415, headers });
          const length = Number(req.headers.get('Content-Length'));
          if (!length || length > 180) return new Response(null, { status: 413, headers });
          const raw = await req.arrayBuffer();
          if (raw.byteLength > 180) return new Response(null, { status: 413, headers });
          const data = await new Response(raw).json().catch(() => null);
          if (
            !data ||
            typeof data.event !== 'string' ||
            !/^[a-z]{2,12}$/.test(data.event) ||
            Object.keys(data).some((k) => k !== 'event' && k !== 'session') ||
            typeof data.session !== 'string'
          )
            return new Response(null, { status: 400, headers });
          const now = Date.now();
          for (const [id, at] of visits) {
            if (now - at < lifetime) break;
            visits.delete(id);
          }
          if (visits.has(data.session)) {
            handle = data.session;
          } else {
            if (data.event !== 'view') return new Response(null, { status: 403, headers });
            if (
              !websiteBudget('new:' + addr, 24) ||
              !websiteBudget('starts', 300) ||
              visits.size >= 20000
            )
              return new Response(null, { status: 429, headers });
            handle = crypto.randomUUID();
          }
          if (!websiteBudget('visit:' + handle, 40)) return new Response(null, { status: 429, headers });
          body = JSON.stringify({ session: handle, event: data.event });
        }
        const res = await fetch('http://127.0.0.1:' + port + '/v1/website', {
          method: req.method,
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body,
          redirect: 'error',
          signal: AbortSignal.timeout(3000),
        });
        if (res.ok && handle) {
          await res.body?.cancel();
          visits.delete(handle);
          visits.set(handle, Date.now());
          return Response.json({ session: handle }, { headers });
        }
        if (!res.ok) await res.body?.cancel();
        return new Response(res.ok ? res.body : null, { status: res.status, headers });
      } catch {
        return new Response(null, { status: 503, headers });
      }
    }
    if (pathname === '/mock/identity/apple') return accounts.callback(req, 'apple');
    if (pathname === '/mock/identity/google') return accounts.callback(req, 'google');
    const pos = pathname.startsWith('/api/pos/');
    const action = pathname.slice(pos ? '/api/pos/'.length : '/mock/'.length);
    if (pos ? !/^[a-z][a-z-]*(\/[a-z-]+)?$/.test(action) : !buyer.has(action) && !register.has(action))
      return new Response(null, { status: 404 });
    if (
      pos &&
      (action.startsWith('internal-') ||
        (release &&
          ((action === 'register' && !accounts.config.verification) ||
            (['terminal', 'terminal/pending', 'terminal/refund', 'terminal/recover'].includes(action) &&
              !pilot &&
              !readers.enabled) ||
            action === 'invoices')))
    )
      return new Response(null, { status: 404 });
    const origin = req.headers.get('Origin');
    const slug = release && !pos && storefront.has(action) ? storefrontSlug(origin) : undefined;
    if (!pos && action === 'store-domain' && !slug) return new Response(null, { status: 403 });
    if (release && !pos && (action === 'demo' || (register.has(action) && action !== 'info')))
      return new Response(null, { status: 404 });
    const admin = !!origin && owners.includes(origin);
    const allowed = !pos && buyer.has(action) ? customers : pos && admin ? owners : employees;
    const alertActions = ['platform/alerts', 'platform/alerts-read', 'platform/alerts-device'];
    const catalogActions = ['platform/catalog', 'platform/catalog-review', 'platform/catalog-preview'];
    const catalogAdmin = pos && catalogActions.includes(action);
    const campaigns = [
      ...catalogActions,
      'platform/website',
      'platform/summary',
      ...alertActions,
      'platform/membership-sales',
      'shops/list',
      'shops/manage',
      'coupons',
      'coupons/save',
      'coupons/history',
      'support/triage',
      'support/businesses',
      'support/inspect',
    ];
    if (!admin && pos && campaigns.includes(action)) return new Response(null, { status: 403 });
    if (
      admin &&
      (!pos ||
        ![
          'login',
          'logout',
          'me',
          'two-factor',
          'subscription',
          ...requester.filter((action) => action !== 'support/create'),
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
    if (
      !slug &&
      !mobile &&
      !(native && (pos || action === 'info')) &&
      (!origin || !allowed.includes(origin))
    )
      return new Response(null, { status: 403 });
    const headers = {
      ...(origin ? { 'Access-Control-Allow-Origin': origin } : {}),
      'Access-Control-Allow-Headers': slug
        ? 'Content-Type'
        : 'Content-Type, X-Point-Session, X-Point-Branch, X-Point-Binding, X-Point-Environment',
      ...(slug ? {} : { 'Access-Control-Allow-Credentials': 'true' }),
      'Access-Control-Allow-Methods': pos ? 'GET, POST, OPTIONS' : 'POST, OPTIONS',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      Vary: 'Origin',
    };
    const replyHeaders = (status: number) =>
      status === 503 ? { ...headers, 'Retry-After': '2' } : headers;
    const json = (data: unknown, status = 200) =>
      Response.json(data, { status, headers: replyHeaders(status) });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (req.method !== 'POST' && !(pos && req.method === 'GET')) return json(null, 405);
    // Channel marker guards old installations against accidental cross-environment
    // writes. Authentication and branch permissions are still checked separately.
    const channel = req.headers.get('X-Point-Environment');
    if (
      pos &&
      !admin &&
      ((production && channel !== 'production') || (release && stagingImage && channel === 'production'))
    )
      return json({ error: 'wrong_environment' }, 412);
    const publicShop = !pos && storefront.has(action);
    const limited = () => json({ error: 'rate_limited' }, 429);
    if (publicShop) {
      if (
        !publicBudget('ip:' + addr, 360) ||
        !publicBudget('global', 18000) ||
        (slug && !publicBudget('host:' + slug, 1500)) ||
        ((action === 'place' || action === 'share-cart') && !publicBudget('new:' + addr, 24)) ||
        (action === 'store-event' && !publicBudget('event:' + addr, 80))
      )
        return limited();
    } else {
      if (!privateBudget('ip:' + addr, 3600)) return limited();
      if (
        [
          'login',
          'device-session',
          'register',
          'password',
          'revalidate',
          'two-factor',
          'recovery-key',
          'identity',
        ].includes(action) &&
        (!privateBudget('login:' + addr, 30) || !privateBudget('logins', 600))
      )
        return limited();
      if (
        !pos &&
        !['info', 'demo', 'read', 'balance', 'orders'].includes(action) &&
        !privateBudget('write:' + addr, 180)
      )
        return limited();
    }
    if (!pos && action === 'info') return json({ url: publicUrl });
    // Guest tokens never share the register session or a tenant selector.
    const selfInvoice = pos && action === 'self-invoice';
    if (selfInvoice) {
      if (
        req.method !== 'POST' ||
        search ||
        mobile ||
        native ||
        ['X-Point-Binding', 'X-Point-Session', 'X-Point-Branch'].some((h) => req.headers.has(h))
      )
        return json(null, 403);
      if (!publicBudget('self:' + addr, 30) || !publicBudget('self:all', 600)) return limited();
    }
    const binding = req.headers.get('X-Point-Binding');
    if (
      action !== 'identity' &&
      !selfInvoice &&
      (admin || (release && pos && !native && !mobile)) &&
      !binding
    )
      return json(null, 403);
    if (binding && (!pos || mobile || native || !/^[a-f0-9]{32}$/.test(binding))) return json(null, 403);
    const cookie = (admin ? 'point_admin_' : 'point_pos_') + binding;
    const intakePaused = !pos && process.env.POINT_PAUSE_WALLET_CASES === '1';
    if (intakePaused && action === 'support/create') return json(null, 403);
    const internal = new Headers({
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + token,
    });
    if (pos && !selfInvoice) {
      // The caller never selects the portal from request headers or JSON.
      internal.set('X-Point-Portal', admin ? 'admin' : 'app');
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
    if (pos && alertActions.includes(action)) {
      if (search) return json(null, 400);
      if (!internal.has('X-Point-Session')) return json(null, 401);
      if (req.headers.has('X-Point-Branch') || req.headers.has('X-Point-Session')) return json(null, 403);
      if (req.method !== (action === 'platform/alerts' ? 'GET' : 'POST')) return json(null, 405);
      if (req.method === 'POST') {
        const limit = action === 'platform/alerts-device' ? 512 : 32768;
        if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers.get('Content-Type') ?? ''))
          return json(null, 415);
        const size = Number(req.headers.get('Content-Length'));
        if (!size || size > limit) return json(null, 413);
      }
    }
    // Only signed-in merchants can search. Moderation also requires the
    // admin origin and its bound session cookie, enforced above.
    const catalogLimit = catalogAdmin ? 4096 : pos && action === 'global-catalog' ? 1024 : 0;
    if (catalogLimit) {
      if (req.method !== 'POST') return json(null, 405);
      if (search) return json(null, 400);
      if (!internal.has('X-Point-Session')) return json(null, 401);
      if (Number(req.headers.get('Content-Length')) > catalogLimit) return json(null, 413);
      if (catalogAdmin) {
        if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers.get('Content-Type') ?? ''))
          return json(null, 415);
        if (req.headers.has('X-Point-Branch') || req.headers.has('X-Point-Session')) return json(null, 403);
        if (!catalogBudget('admin:' + addr, 90) || !catalogBudget('admin', 360)) return limited();
      } else if (!catalogBudget('ip:' + addr, 120) || !catalogBudget('all', 2400)) return limited();
    }
    try {
      if (pos && action === 'channels-ml')
        return channelsBridge(req, port, internal, production && release && !stagingImage, json);
      if (
        pos &&
        (action === 'terminal' || action === 'terminal/refund' || action === 'terminal/recover')
      ) {
        if ((!terminal && !readers.enabled) || req.method !== 'POST') return json(null, 403);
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
        const device = readers.for(scope);
        const charge = device?.charge ?? (scope.tenant === tenant ? terminal : undefined);
        const account = device?.account ?? 'sandbox';
        if (!charge) return json(null, 403);
        const data = await req.json().catch(() => null);
        if (action === 'terminal/recover') {
          if (typeof data?.order !== 'string' || !/^ORD[A-Z0-9]{10,48}$/.test(data.order))
            return json(null, 400);
          const pending = await request('terminal/pending');
          if (!pending.ok) return json(null, pending.status);
          const row = await pending.json();
          if (
            !row ||
            row.state !== 'pending' ||
            row.order != null ||
            row.created !== data.at ||
            !row.card
          )
            return json(null, 409);
          const { attempt, lines, amount, card, box, shiftId } = row;
          const order = data.order;
          if (!(await charge.lookup(scope, { attempt, lines, amount: card, order })))
            return json(null, 409);
          const saved = await request('internal-terminal', {
            attempt,
            lines,
            amount,
            order,
            state: 'pending',
            tender: { account, card, box, shiftId },
          });
          if (!saved.ok) return json(null, saved.status);
          return json({ linked: (await saved.json()).ok === true, order });
        }
        if (action === 'terminal/refund') {
          if (!Number.isSafeInteger(data?.id) || data.id < 1) return json(null, 400);
          const pending = await request('internal-card-refund', { id: data.id });
          if (!pending.ok) return json(null, pending.status);
          const row = await pending.json();
          if (row.confirmed === true && row.id === data.id) return json(row);
          if (row.account !== account || row.id !== data.id) return json(null, 409);
          const confirmed = await charge.refund(
            { ...scope, user: row.actor },
            { amount: row.card, lines: row.lines, attempt: row.attempt, order: row.order },
            row.previous,
            row.amount,
          );
          if (!confirmed) return json({ id: data.id, confirmed: false });
          const done = await request('internal-card-refund', {
            id: row.id,
            order: row.order,
            account,
            refunded: row.previous + row.amount,
          });
          return done.ok ? json(await done.json()) : json(null, done.status);
        }
        if (!data || typeof data.attempt !== 'string' || !Array.isArray(data.lines))
          return json(null, 400);
        const tender =
          device || data.card != null
            ? { account, card: data.card ?? data.amount, box: data.box, shiftId: data.shiftId }
            : undefined;
        const input = {
          attempt: data.attempt,
          amount: data.amount,
          lines: data.lines,
          order: data.order,
          tender,
        };
        const reserved = await request('internal-terminal', input);
        if (!reserved.ok) return json(null, reserved.status);
        const reservation = await reserved.json();
        if (
          typeof reservation?.attempt !== 'string' ||
          !Number.isSafeInteger(reservation.checkedAt) ||
          (reservation.order !== null &&
            (typeof reservation.order !== 'string' ||
              !/^ORD[A-Z0-9]{10,48}$/.test(reservation.order))) ||
          (input.order != null && input.order !== reservation.order)
        )
          return json(null, 503);
        const draft = { ...input, attempt: reservation.attempt, order: reservation.order };
        const status = await charge(
          scope,
          { ...draft, amount: tender?.card ?? draft.amount },
          async (order) => {
            const saved = await request('internal-terminal', { ...draft, order, state: 'pending' });
            if (!saved.ok) throw Error('No se pudo guardar la orden.');
            const result = await saved.json();
            if (result?.ok !== true || typeof result.first !== 'boolean')
              throw Error('Falta confirmar la orden.');
            return result.first;
          },
        );
        if (status.state === 'rejected') {
          const saved = await request('internal-terminal', { ...draft, ...status });
          if (!saved.ok) return json(null, saved.status);
          if ((await saved.json())?.ok !== true) return json(null, 503);
        }
        if (status.state !== 'approved') return json(status);
        const approval = await request('internal-approval', {
          attempt: draft.attempt,
          checkedAt: reservation.checkedAt,
          order: status.order,
          lines: draft.lines,
          amount: draft.amount,
        });
        if (!approval.ok) return json(null, approval.status);
        const confirmed = await approval.json();
        if (confirmed?.order !== status.order || confirmed.state !== 'approved') return json(null, 503);
        return json(status);
      }
      let loginResponse: Response | undefined;
      let authBody: string | undefined;
      if (pos && action === 'platform/alerts-device') {
        if (req.method !== 'POST') return json(null, 405);
        const data = await req.json().catch(() => null);
        if (data?.action === 'enable') {
          if (data.platform !== 'ios' && data.platform !== 'android') return json(null, 400);
          if (!push?.admin[data.platform as 'ios' | 'android']) return json(null, 503);
        } else if (data?.action !== 'disable') return json(null, 400);
        authBody = JSON.stringify(data);
      }
      if (pos && action === 'push/enable') {
        if (req.method !== 'POST') return json(null, 405);
        const data = await req.json().catch(() => null);
        const platform = data?.platform;
        if (mobile ? platform !== 'android' && platform !== 'ios' : native || platform !== 'web')
          return json(null, 400);
        if (!push?.[platform as 'web' | 'android' | 'ios']) return json(null, 503);
        authBody = JSON.stringify(data);
      }
      if (['login', 'register', 'identity'].includes(action)) {
        if (req.method !== 'POST') return json(null, 405);
        const data = await req.json().catch(() => null);
        if (!data || typeof data !== 'object' || Array.isArray(data)) return json(null, 400);
        if (
          release &&
          pos &&
          origin === appOrigin &&
          pilotBusinesses &&
          (action === 'login' || action === 'register') &&
          (action !== 'login' ||
            data.request !== undefined ||
            typeof data.tenant !== 'string' ||
            !pilotBusinesses.includes(data.tenant.trim().toLowerCase()))
        )
          return json({ error: 'app_not_active' }, 403);
        const app = pos ? 'pos' : 'wallet';
        if (action === 'identity')
          return json(await accounts.action(app, data, origin ?? '', req.headers.get('Cookie') ?? ''));
        if (admin && data.request !== undefined) return json(null, 403);
        const result = admin
          ? undefined
          : await accounts.login(app, data, origin ?? '', action === 'register');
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
      if (slug && action === 'store-domain') {
        body = JSON.stringify({ slug });
      } else if (publicShop) {
        const data = await req.json().catch(() => null);
        if (typeof data?.code !== 'string' || !/^[a-f0-9]{32}$/.test(data.code)) return json(null, 400);
        if (slug && (await resolve(slug)) !== data.code) return json(null, 403);
        if (
          !publicBudget('shop:' + data.code, 1200) ||
          ((action === 'place' || action === 'share-cart') &&
            !publicBudget('orders:' + data.code, 120)) ||
          (action === 'store-event' && !publicBudget('stats:' + data.code, 400))
        )
          return limited();
        body = JSON.stringify(data);
      } else if (pos && action === 'shop/save') {
        if (req.method !== 'POST') return json(null, 405);
        const data = await req.json().catch(() => null);
        if (!data?.profile || typeof data.profile !== 'object' || Array.isArray(data.profile))
          return json(null, 400);
        if (data.profile.logo || data.profile.cover) {
          const read = async (route: string) =>
            fetch('http://127.0.0.1:' + port + '/v1/pos/' + route, {
              headers: internal,
              signal: AbortSignal.timeout(3000),
              redirect: 'error',
            });
          const me = await read('me');
          if (!me.ok) return json(null, me.status);
          const { scope } = await me.json();
          if (scope?.role !== 'owner') return json(null, 403);
          if (!privateBudget('media:' + scope.tenant, 15) || images >= 2) return limited();
          const existing = await read('shop');
          if (!existing.ok) return json(null, existing.status);
          const current = await existing.json();
          if (current.plan !== 'Plus') return json(null, 403);
          if (current.version !== data.version) return json(null, 409);
          if (images >= 2) return limited();
          images++;
          try {
            for (const key of ['logo', 'cover'] as const)
              data.profile[key] = await cleanImage(data.profile[key], key, current.profile?.[key]);
          } catch (error) {
            if (error instanceof DecoderUnavailable) return json({ error: 'image_unavailable' }, 503);
            return json({ error: 'image' }, 400);
          } finally {
            images--;
          }
        }
        body = JSON.stringify(data);
      } else if (
        release &&
        !pos &&
        (action === 'read' ||
          action === 'credit' ||
          action === 'loyalty' ||
          action === 'logout' ||
          requester.includes(action))
      ) {
        const data = await req.json().catch(() => null);
        const secret = walletSession(req.headers.get('Cookie') ?? '', data?.session);
        if (!secret) return json(null, 401);
        handle = data.session;
        body = JSON.stringify({ ...data, session: secret });
      } else if (catalogLimit) {
        // Some native clients send chunked requests with no Content-Length.
        const reader = req.body?.getReader();
        if (!reader) return json(null, 400);
        const buffer = new Uint8Array(catalogLimit);
        let bytes = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value.byteLength > buffer.length - bytes) {
            await reader.cancel();
            return json(null, 413);
          }
          buffer.set(value, bytes);
          bytes += value.byteLength;
        }
        body = buffer.buffer.slice(0, bytes);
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
      if (response.ok && intakePaused && action === 'support/cases')
        return json({ ...(await response.json()), creationDisabled: true });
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
      if (response.ok && pos && action === 'platform/alerts')
        return json({ ...(await response.json()), clients: push?.admin ?? {} });
      if (response.ok && pos && action === 'push') {
        const clients = mobile
          ? { android: push?.android, ios: push?.ios }
          : { web: native ? undefined : push?.web };
        return json({ ...(await response.json()), clients });
      }
      if (response.ok && pos && action === 'me') {
        const profile = await response.json();
        const cardBranches = readers.branches(profile.scope.tenant, profile.branches);
        return json({
          ...profile,
          ...(cardBranches.length ? { cardBranches } : {}),
          card: cardBranches.includes(profile.scope.branch)
            ? 'live'
            : pilot && profile.scope.tenant === tenant
              ? 'sandbox'
              : release
                ? 'disabled'
                : profile.scope.tenant === tenant
                  ? terminal
                    ? 'sandbox'
                    : 'disabled'
                  : 'demo',
        });
      }
      if (response.ok && ['publish', 'shop', 'shop/save'].includes(action)) {
        const record = await response.json();
        const { code, slug } = record;
        if (
          action !== 'publish' &&
          (!code || record.plan !== 'Plus' || !['active', 'unpublished'].includes(record.status))
        )
          return json(record);
        const links = storefrontLinks(
          publicUrl,
          code,
          slug,
          release &&
            (process.env.POINT_STOREFRONT_DNS === '1' ||
              !!(
                slug &&
                stagingImage &&
                process.env.POINT_STOREFRONT_ALIASES?.split(',').includes(slug)
              )),
        );
        return json({ ...record, ...links });
      }
      if (
        response.ok &&
        binding &&
        ['login', 'register', 'logout', 'password', 'two-factor'].includes(action)
      ) {
        const { session, ...data } = await response.json();
        // Enrollment returns a secret and URI. Only a confirmed change revokes the session.
        if (action === 'two-factor' && data.ok !== true) return json(data);
        if (data.twoFactorRequired === true) return json({ twoFactorRequired: true });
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
        headers: { ...replyHeaders(response.status), 'Content-Type': 'application/json' },
      });
    } catch (error) {
      if (error instanceof AuthError) return json({ error: 'identity' }, error.status);
      return json({ error: 'Cobrario API no disponible.' }, 503);
    }
  };
}
