// Initial branding of the fictitious shop only. It never overwrites an edited
// profile, changes a slug, publishes stock or reads a private address.
import assert from 'node:assert/strict';
import { lstatSync, readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { pointOrigin, gatewayOrigin } from './origins';

const profile = {
  color: '#15594b',
  description:
    'Tienda de prueba de Xalapa. Café de Coatepec, miel de azahar y abarrotes para tu despensa. Los pedidos y pagos son ficticios.',
  hours: 'Lunes a sábado de 8 a 19 h',
  contact: 'mostrador@example.invalid',
  location: 'Mostrador de abarrotes, Xalapa · sucursal ficticia',
};
assert.deepEqual(process.argv.slice(2), ['--first-profile']);
assert.equal(process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0', false);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const assets = await (async () => {
  try {
    const page = await browser.newPage();
    return await page.evaluate(() => {
      const make = (w: number, h: number) => {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const g = c.getContext('2d')!;
        const circle = (x: number, y: number, r: number, fill: string) => {
          g.beginPath();
          g.arc(x, y, r, 0, Math.PI * 2);
          g.fillStyle = fill;
          g.fill();
        };
        g.fillStyle = '#f7dfb2';
        g.fillRect(0, 0, w, h);
        if (w === h) {
          g.fillStyle = '#15594b';
          g.fillRect(0, 0, w, h);
          circle(112, 112, 96, '#f9e8cb');
          circle(112, 112, 92, '#15594b');
          g.fillStyle = '#f9e8cb';
          g.font = 'bold 96px Georgia,serif';
          g.textAlign = 'center';
          g.fillText('LV', 111, 146);
          circle(112, 172, 5, '#f7a15b');
        } else {
          circle(674, 92, 60, '#ee9255');
          for (const [i, fill] of ['#c0ab76', '#779984', '#437763', '#15594b'].entries()) {
            g.beginPath();
            g.moveTo(0, h);
            for (let x = 0; x <= w; x += 2)
              g.lineTo(
                x,
                147 + i * 47 + 37 * Math.sin((x + i * 241) / 100) + 14 * Math.sin((x + i * 25) / 55),
              );
            g.lineTo(w, h);
            g.fillStyle = fill;
            g.fill();
          }
          for (const x of [105, 168, 824, 890, 971]) {
            g.fillStyle = '#123d34';
            g.fillRect(x - 4, h - 133, 8, 133);
            for (let l = 0; l < 3; l++) {
              g.beginPath();
              g.moveTo(x, h - 205 + 43 * l);
              g.lineTo(x - 42, h - 112 + 43 * l);
              g.lineTo(x + 42, h - 112 + 43 * l);
              g.fill();
            }
          }
        }
        return c.toDataURL('image/jpeg', 0.84);
      };
      return { logo: make(224, 224), cover: make(1024, 350) };
    });
  } finally {
    await browser.close();
  }
})();
const path = '.tools/point-staging/hosted/la-veracruzana.json';
const file = lstatSync(path);
assert(file.isFile() && (file.mode & 0o077) === 0);
const account = JSON.parse(readFileSync(path, 'utf8'));
assert(account.tenant === 'la-veracruzana' && account.login === 'marina');
const headers: Record<string, string> = {
  'Content-Type': 'application/json',
  Origin: pointOrigin,
  'X-Point-Binding': crypto.randomUUID().replaceAll('-', ''),
};
const get = async (route: string, data?: object) => {
  const res = await fetch(gatewayOrigin + '/api/pos/' + route, {
    method: data ? 'POST' : 'GET',
    body: data ? JSON.stringify(data) : undefined,
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(res.status, 200, route);
  if (route === 'login') headers.Cookie = (res.headers.get('set-cookie') ?? '').split(';')[0];
  return res.json();
};
const online = await (await fetch(gatewayOrigin + '/readyz', { redirect: 'error' })).json();
assert(online.environment === 'staging' && online.ready);
try {
  const user = await get('login', account);
  assert(user.scope?.tenant === account.tenant && user.scope.role === 'owner');
  const entry = await get('shop');
  assert(entry.plan === 'Plus' && entry.status === 'active' && entry.slug === 'laveracruzana');
  assert(
    entry.version === 0 && !Object.values(entry.profile).some(Boolean),
    'Revisa el perfil existente, no se sobrescribió.',
  );
  const result = await get('shop/save', {
    version: entry.version,
    slug: entry.slug,
    profile: { ...profile, ...assets },
  });
  assert(
    result.code === entry.code &&
      result.slug === entry.slug &&
      result.profile.cover &&
      result.profile.logo,
  );
  console.log('OK · Perfil inicial de La Veracruzana. Alias y código conservados.');
} finally {
  if (headers.Cookie) await get('logout', {});
}
