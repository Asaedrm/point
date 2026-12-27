import { WebhookSignatureValidator } from 'mercadopago';
import { budgets, sourceIP } from './shop-gateway';
import { sandbox } from './mercado-pago';

// Staging only. The signed request is a signal to look up an existing virtual
// order. It cannot authorize a sale or supply the amount, tenant or status.
export function pointWebhook(
  port: number,
  token: string,
  seller?: string,
  secret?: string,
  transport: typeof fetch = fetch,
) {
  const terminal = seller && secret && secret.length >= 24 ? sandbox(seller, transport) : undefined;
  const budget = budgets();
  const reply = (status: number) =>
    new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });
  const internal = async (data: object) => {
    const res = await transport('http://127.0.0.1:' + port + '/v1/point/event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify(data),
      redirect: 'error',
      signal: AbortSignal.timeout(2800),
    });
    if (!res.ok) throw Error();
    return res.json();
  };
  return async (req: Request, peer?: string) => {
    if (!terminal || !secret || req.method !== 'POST') return reply(404);
    if (!budget(sourceIP(req, peer), 180)) return reply(429);
    const query = new URL(req.url).searchParams;
    const order = query.get('data.id'),
      event = req.headers.get('x-request-id');
    if (
      !event ||
      !order ||
      !/^[a-zA-Z0-9-]{1,100}$/.test(event) ||
      !/^ORD[A-Z0-9]{10,48}$/.test(order) ||
      query.getAll('data.id').length !== 1 ||
      query.get('type') !== 'order'
    )
      return reply(400);
    try {
      // The Point example uses milliseconds, while the SDK's tolerance
      // option assumes seconds. Validate one signed timestamp in either unit.
      const signature = req.headers.get('x-signature') ?? '';
      const times = signature
        .split(',')
        .map((x) => x.trim())
        .filter((x) => /^ts=/i.test(x));
      if (times.length !== 1 || !/^ts=(?:[0-9]{10}|[0-9]{13})$/.test(times[0])) return reply(401);
      WebhookSignatureValidator.validate({
        xSignature: signature,
        xRequestId: event,
        dataId: order,
        secret,
      });
      const ts = times[0].slice(3);
      if (Math.abs(Date.now() - Number(ts) * (ts.length === 10 ? 1000 : 1)) > 300_000) return reply(401);
    } catch {
      return reply(401);
    }
    const body = await req.json().catch(() => null);
    if (body?.type !== 'order' || body.live_mode !== false || body.data?.id !== order) return reply(400);
    try {
      const info = await internal({ order, event });
      if (!info) return reply(200);
      if (info.draft?.order !== order) return reply(503);
      const result = await terminal(info.scope, info.draft);
      await internal({ order, event, state: result.state });
      return reply(200);
    } catch {
      return reply(503);
    }
  };
}
