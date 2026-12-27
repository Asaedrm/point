import { test, expect } from 'bun:test';
import { budgets, sourceIP, cleanImage } from '../scripts/shop-gateway';
import { storefrontSlug } from '../scripts/store-domain';
import { PNG } from 'pngjs';

test('Los límites de tiendas y de Caja son independientes y caducan al minuto', () => {
  let now = 0;
  const online = budgets(() => now),
    pos = budgets(() => now);
  expect(online('address', 1)).toBe(true);
  expect(online('address', 1)).toBe(false);
  expect(pos('address', 1)).toBe(true);
  expect(online('other', 1)).toBe(true);
  now = 60000;
  expect(online('address', 1)).toBe(true);
});
test('Solo un proxy configurado determina la IP, sin aceptar listas', () => {
  const prev = process.env.POINT_TRUSTED_PROXY;
  try {
    process.env.POINT_TRUSTED_PROXY = '172.19.0.7';
    const request = (ip: string) =>
      new Request('https://api.cobrario.com/', { headers: { 'X-Real-Ip': ip } });
    expect(sourceIP(request('127.0.0.1'), '172.19.0.8')).toBe('172.19.0.8');
    expect(sourceIP(request('192.0.2.15'), '::ffff:172.19.0.7')).toBe('192.0.2.15');
    expect(sourceIP(request('192.0.2.15, 127.0.0.1'), '172.19.0.7')).toBe('172.19.0.7');
  } finally {
    if (prev === undefined) delete process.env.POINT_TRUSTED_PROXY;
    else process.env.POINT_TRUSTED_PROXY = prev;
  }
});
test('Los servicios internos reservados en Rust tampoco sirven una tienda en la web', async () => {
  const code = await Bun.file('backend/src/shop_host.rs').text();
  const words = code
    .split('const RESERVED')[1]
    .split('];')[0]
    .matchAll(/"([a-z0-9]+)"/g);
  for (const [, slug] of words)
    expect(storefrontSlug('https://' + slug + '.cobrario.com')).toBeUndefined();
});
test('Recodificar JPEG descarta metadatos y bloquea contenidos inválidos o excesivos', async () => {
  const image = async (width: number, height: number) =>
    new Bun.Image(PNG.sync.write(new PNG({ width, height, fill: true })))
      .jpeg({ quality: 80 })
      .toBuffer();
  const jpeg = await image(40, 40);
  const marker = Buffer.from([255, 254, 0, 9, ...Buffer.from('private')]);
  const withComment = Buffer.concat([jpeg.subarray(0, 2), marker, jpeg.subarray(2)]);
  const url = (b: Buffer) => 'data:image/jpeg;base64,' + b.toString('base64');
  const answer = await cleanImage(url(withComment), 'logo');
  expect(Buffer.from(answer.split(',')[1], 'base64').includes('private')).toBe(false);
  expect(await cleanImage(answer, 'logo', answer)).toBe(answer);
  for (const invalid of [
    url(await image(257, 15)),
    url(Buffer.alloc(24577)),
    url(jpeg.subarray(0, 32)),
    url(jpeg) + '?',
    'data:image/svg+xml;base64,PHN2Zz4=',
    {},
    null,
  ])
    await expect(cleanImage(invalid, 'logo')).rejects.toThrow();
});
