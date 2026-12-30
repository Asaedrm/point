// One-way adapter. Never publish stock, change a shipment, issue a refund,
// or pass an address, buyer identity or authorization header to the POS.
import { readFileSync, lstatSync } from 'node:fs';
import { isAbsolute } from 'node:path';

type Transport = (url: string, init: RequestInit) => Promise<Response>;
type Payload = Record<string, any>;
type Connection = {
  tenant: string;
  branch: string;
  mode: 'test' | 'ml';
  seller: string;
  accessToken: string;
  readOnly: true;
};
class Refused extends Error {
  constructor(readonly status: number) {
    super('Mercado Libre');
  }
}
function check(value: unknown, code = 409): asserts value {
  if (!value) throw new Refused(code);
}
function numeric(value: unknown) {
  check(typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value), 400);
  return value;
}
function identifier(value: unknown) {
  check(typeof value === 'string' || Number.isSafeInteger(value));
  return numeric(String(value));
}
function cents(value: unknown) {
  const parts = typeof value === 'number' && String(value).match(/^(\d+)(?:\.(\d{1,2}))?$/);
  check(parts);
  const result = Number(parts[1] + (parts[2] ?? '').padEnd(2, '0'));
  check(Number.isSafeInteger(result) && result <= 99_999_999_999);
  return result;
}

function configured(scope: Payload, production: boolean): Connection | undefined {
  const path = process.env.POINT_ML_READONLY_FILE;
  if (!path) return;
  check(isAbsolute(path), 503);
  const stat = lstatSync(path);
  check(stat.isFile() && !(stat.mode & 0o077) && stat.size < 256_000, 503);
  const accounts: Connection[] = JSON.parse(readFileSync(path, 'utf8'));
  check(Array.isArray(accounts), 503);
  const matches = accounts.filter((a) => a.tenant === scope.tenant && a.branch === scope.branch);
  if (!matches.length) return;
  const a = matches[0];
  check(
    matches.length === 1 &&
      a.readOnly === true &&
      typeof a.accessToken === 'string' &&
      /^[a-zA-Z0-9._-]{24,4096}$/.test(a.accessToken),
    503,
  );
  numeric(a.seller);
  // One seller per branch. Never split a listing across two inventories.
  check(accounts.filter((x) => x.seller === a.seller).length === 1, 503);
  check(
    production ? a.mode === 'ml' && process.env.POINT_ML_READONLY_LIVE === '1' : a.mode === 'test',
    403,
  );
  return a;
}

export async function mercadoRead(a: Connection, v: Payload, transport: Transport = fetch) {
  const signal = AbortSignal.timeout(5100);
  async function get(path: string): Promise<Payload> {
    const response = await transport('https://api.mercadolibre.com' + path, {
      method: 'GET',
      redirect: 'error',
      signal,
      cache: 'no-store',
      headers: {
        Authorization: 'Bearer ' + a.accessToken,
        Accept: 'application/json',
        'x-format-new': 'true',
      },
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Refused(response.status === 429 ? 429 : response.status === 404 ? 404 : 503);
    }
    const result = await response.json();
    check(result && typeof result === 'object' && !Array.isArray(result), 502);
    return result;
  }
  check(
    a.readOnly &&
      ['link', 'sync', 'create', 'dispatch', 'deliver', 'cancel', 'return'].includes(v.action),
    400,
  );
  check(
    typeof v.item === 'string' &&
      /^MLM\d{4,21}$/.test(v.item) &&
      typeof v.sku === 'string' &&
      v.sku.trim() === v.sku &&
      v.sku,
    400,
  );
  const me = await get('/users/me');
  check(
    identifier(me.id) === a.seller &&
      me.site_id === 'MLM' &&
      Array.isArray(me.tags) &&
      me.tags.includes('test_user') === (a.mode === 'test'),
    403,
  );
  const item = await get('/items/' + v.item);
  check(
    item.id === v.item &&
      item.site_id === 'MLM' &&
      item.currency_id === 'MXN' &&
      identifier(item.seller_id) === a.seller &&
      !item.variations?.length &&
      !item.stock_locations?.length &&
      item.shipping?.logistic_type !== 'fulfillment' &&
      ['active', 'paused'].includes(item.status),
  );
  const sku =
    item.attributes?.find((x: Payload) => x.id === 'SELLER_SKU')?.value_name ?? item.seller_custom_field;
  check(
    sku === v.sku &&
      Number.isSafeInteger(item.sold_quantity) &&
      Number.isSafeInteger(item.available_quantity),
  );
  const base = {
    mode: a.mode,
    seller: a.seller,
    tenant: a.tenant,
    branch: a.branch,
    requestId: v.requestId,
    action: v.action,
    item: v.item,
    sku,
    version: v.version,
    id: v.id,
  };
  if (v.action === 'link' || v.action === 'sync') {
    // Only a paused offer with zero availability can release a reviewed discrepancy.
    if (v.release) check(item.status === 'paused' && item.available_quantity === 0);
    return {
      ...base,
      product: v.product,
      qty: item.available_quantity,
      target: v.release ? 0 : (v.qty ?? 0),
      sold: item.sold_quantity,
      release: v.release === true,
    };
  }
  const reference = numeric(v.reference);
  const order = await get('/orders/' + reference);
  check(
    identifier(order.id) === reference &&
      identifier(order.seller?.id) === a.seller &&
      order.currency_id === 'MXN' &&
      !order.pack_id &&
      order.order_items?.length === 1 &&
      !order.order_items[0].item?.variation_id,
  );
  const line = order.order_items[0];
  const orderSku = line.item.seller_sku ?? line.item.seller_custom_field;
  // The initial connector accepts one unit per order. No guessing a split
  // shipment, quantity-dependent commission, bundle, or mixed refund.
  check(line.item.id === item.id && orderSku === sku && line.quantity === 1);
  const detail = {
    ...base,
    reference,
    qty: line.quantity,
    observed: item.available_quantity,
    sold: item.sold_quantity,
  };
  if (v.action === 'cancel') {
    check(order.status === 'cancelled' && !order.tags?.includes('delivered'));
    if (order.shipping?.id) {
      const shipment = await get('/shipments/' + identifier(order.shipping.id));
      check(shipment.status === 'cancelled' && !shipment.status_history?.date_shipped);
    }
    return detail;
  }
  if (v.action === 'return') {
    const claim = numeric(v.claim);
    const [caseFile, back] = await Promise.all([
      get('/post-purchase/v1/claims/' + claim),
      get('/post-purchase/v2/claims/' + claim + '/returns'),
    ]);
    check(
      identifier(caseFile.id) === claim &&
        caseFile.resource === 'order' &&
        identifier(caseFile.resource_id) === reference &&
        identifier(back.claim_id) === claim &&
        back.status === 'closed' &&
        back.status_money === 'refunded' &&
        back.orders?.length === 1 &&
        identifier(back.orders[0].order_id) === reference &&
        back.orders[0].item_id === v.item &&
        back.orders[0].return_quantity === 1,
    );
    return {
      ...detail,
      claim,
      count: 1,
      extra: v.extra,
      feeRefund: v.feeRefund,
      restock: v.restock,
      received: v.received === true,
      settled: v.settled === true,
    };
  }
  check(order.status === 'paid' && order.shipping?.id);
  const shipmentId = identifier(order.shipping.id);
  if (v.action === 'create') {
    const costs = await get('/shipments/' + shipmentId + '/costs');
    check(costs.senders?.length === 1 && identifier(costs.senders[0].user_id) === a.seller);
    const price = cents(line.unit_price);
    const orderedAt = Date.parse(order.date_created);
    check(cents(order.total_amount) === price && Number.isSafeInteger(orderedAt));
    return {
      ...detail,
      orderedAt,
      listing: v.listing,
      price,
      cost: v.cost,
      fee: cents(line.sale_fee),
      shipping: cents(costs.senders[0].cost),
    };
  }
  const shipment = await get('/shipments/' + shipmentId);
  check(identifier(shipment.id) === shipmentId);
  check(
    v.action === 'dispatch'
      ? ['shipped', 'delivered'].includes(shipment.status)
      : shipment.status === 'delivered',
  );
  return { ...detail, settled: true };
}

export async function channelsBridge(
  req: Request,
  port: number,
  headers: Headers,
  production: boolean,
  json: (data: unknown, status?: number) => Response,
) {
  if (req.method !== 'POST') return json(null, 405);
  const request = (path: string, body?: object) =>
    fetch('http://127.0.0.1:' + port + '/v1/pos/' + path, {
      method: body ? 'POST' : 'GET',
      headers,
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
    });
  try {
    const me = await request('me');
    if (!me.ok) return json(null, me.status);
    const { scope } = await me.json();
    check(scope?.role === 'owner', 403);
    const input = await req.json().catch(() => null);
    check(input && typeof input.action === 'string', 400);
    const entry = configured(scope, production);
    if (input.action === 'status') return json({ mode: entry?.mode ?? null });
    check(entry, 403);
    const payload = await mercadoRead(entry, input);
    const result = await request('internal-channels', payload);
    if (!result.ok) return json(null, result.status);
    return json(await result.json());
  } catch (error) {
    return json(null, error instanceof Refused ? error.status : 503);
  }
}
