import { isIP } from 'node:net';

// A direct peer cannot supply an arbitrary X-Forwarded-For chain. Only the
// designated proxy is allowed to replace the peer with a single real IP.
export function sourceIP(req: Request, peer?: string) {
  const addr = peer?.replace(/^::ffff:/, '') ?? 'local';
  const real = req.headers.get('X-Real-Ip');
  return addr === process.env.POINT_TRUSTED_PROXY && real && isIP(real) ? real : addr;
}

// Separate admission budgets for anonymous and authenticated traffic.
// No raw network address is written to disk. Cardinality is strictly bounded.
export function budgets(clock = Date.now) {
  const buckets = new Map<string, number>();
  let start = clock();
  return (key: string, limit: number) => {
    if (clock() - start >= 60_000) {
      start = clock();
      buckets.clear();
    }
    const used = buckets.get(key) ?? 0;
    if (used >= limit || (!used && buckets.size >= 32768)) return false;
    buckets.set(key, used + 1);
    return true;
  };
}

// Only cache the immutable branch mapping, never entitlement, stock, tracking,
// public profiles or errors. Rust checks the current plan on every request.
export function resolveShop(port: number, token: string) {
  const cache = new Map<string, { code: string; expires: number }>();
  return async (slug: string) => {
    const item = cache.get(slug);
    if (item && item.expires > Date.now()) return item.code;
    const result = await fetch('http://127.0.0.1:' + port + '/v1/store-domain', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(2500),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ slug }),
    });
    if (!result.ok) {
      await result.body?.cancel();
      if (result.status >= 500) throw Error();
      return;
    }
    const code = (await result.json())?.code;
    if (typeof code !== 'string' || !/^[a-f0-9]{32}$/.test(code)) return;
    if (cache.size >= 4096) cache.delete(cache.keys().next().value!);
    cache.set(slug, { code, expires: Date.now() + 60000 });
    return code;
  };
}

// Some Bun builds lack the native image decoder. Keep existing images
// available and report a service outage only when a new upload needs it.
type JpegDecoder = new (bytes: Buffer) => {
  metadata(): Promise<{ format: string; width: number; height: number }>;
  jpeg(options: { quality: number }): { toBuffer(): Promise<Buffer> };
};
export class DecoderUnavailable extends Error {}
const prefix = 'data:image/jpeg;base64,';
export async function cleanImage(value: unknown, kind: 'logo' | 'cover', existing?: string) {
  if (value === '' || value === undefined) return '';
  const [max, width, height] = kind === 'logo' ? [24576, 256, 256] : [92160, 1280, 640];
  if (
    typeof value !== 'string' ||
    value.length > prefix.length + 4 * Math.ceil(max / 3) ||
    !value.startsWith(prefix)
  )
    throw Error();
  const b64 = value.slice(prefix.length);
  const bytes = Buffer.from(b64, 'base64');
  if (
    bytes.length < 16 ||
    bytes.length > max ||
    bytes.toString('base64') !== b64 ||
    bytes.readUInt16BE() !== 0xffd8 ||
    bytes.readUInt16BE(bytes.length - 2) !== 0xffd9
  )
    throw Error();
  if (existing && value === existing) return existing;
  const { Image } = Bun as typeof Bun & { Image?: JpegDecoder };
  if (typeof Image !== 'function') throw new DecoderUnavailable();
  const input = new Image(bytes);
  const info = await input.metadata();
  if (
    info.format !== 'jpeg' ||
    info.width < 1 ||
    info.height < 1 ||
    info.width > width ||
    info.height > height
  )
    throw Error();
  // Force a full decode and a new JPEG. No EXIF, original filename or GPS
  // data goes to the database, even for a hand-crafted client.
  for (const quality of [83, 68, 51, 36, 20]) {
    const encoded = await new Image(bytes).jpeg({ quality }).toBuffer();
    if (encoded.length <= max) return prefix + encoded.toString('base64');
  }
  throw Error();
}
