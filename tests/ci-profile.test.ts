import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { profile } from '../deploy/ci/profile';

test('Los perfiles de CI aíslan CORS, enlaces de tienda, CSP, escritorio y portada', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'cobrario-ci-'));
  try {
    expect(() => profile('prod', join(directory, 'bad'))).toThrow();
    expect(() => profile('production', directory)).toThrow();
    for (const environment of ['staging', 'production']) {
      const out = join(directory, environment);
      profile(environment, out);
      const read = (path: string) => readFileSync(join(out, path), 'utf8');
      const load = (path: string) => import(pathToFileURL(join(out, path)).href);
      const staging = environment === 'staging';
      const domain = staging ? 'staging.cobrario.com' : 'cobrario.com';
      const other = staging ? 'cobrario.com' : 'staging.cobrario.com';
      const api = 'https://api.' + domain;
      expect(read('CI_PROFILE')).toBe(environment + '\n');
      for (const path of ['src/wallet-origins.ts', 'deploy/staging/origins.ts']) {
        const origins = await load(path);
        expect(origins.gatewayOrigin).toBe(api);
        expect(origins.releasePointOrigins).toEqual(['https://app.' + domain, 'https://caja.' + domain]);
        expect(origins.releaseWalletOrigins).toEqual(['https://wallet.' + domain]);
        expect(origins.releaseAdminOrigins).toEqual(['https://admin.' + domain]);
      }
      const { liveBridge } = await load('scripts/live.ts');
      const live = liveBridge(1, '1'.repeat(64), true);
      const upgrade = (origin: string) =>
        live.upgrade(new Request(api + '/api/pos/live', { headers: { Origin: origin } }), {
          requestIP: () => null,
          upgrade: () => true,
        });
      expect(upgrade('tauri://localhost')).toBeUndefined();
      expect(upgrade('https://point.asaedrm.com').status).toBe(403);
      for (const subdomain of ['app', 'caja', 'admin', 'wallet', 'papeleria']) {
        expect(upgrade('https://' + subdomain + '.' + domain)).toBeUndefined();
        expect(upgrade('https://' + subdomain + '.' + other).status).toBe(403);
      }
      const { storefrontSlug, storefrontLinks } = await load('scripts/store-domain.ts');
      const shop = 'https://papeleria.' + domain;
      expect(storefrontSlug(shop)).toBe('papeleria');
      for (const rejected of [
        'https://papeleria.' + other,
        shop + '.invalid',
        'https://desktop.' + domain,
      ])
        expect(storefrontSlug(rejected)).toBeUndefined();
      const links = storefrontLinks('https://wallet.' + domain + '/', '1'.repeat(32), 'papeleria', true);
      expect(links.url).toBe(shop + '/');
      const { publicShopUrl } = await load('src/app/shop-model.ts');
      expect(publicShopUrl(links)).toBe(shop + '/');
      expect(publicShopUrl({ ...links, url: links.fallback })).toBe(links.fallback);
      expect(publicShopUrl({ ...links, url: links.url.replace(domain, other) })).toBe('');
      expect(read('deploy/staging/web.ts')).toContain(api + ' wss://api.' + domain);
      expect(read('deploy/staging/web.ts')).not.toContain('asaedrm.com');
      expect(read('scripts/check-staging-desktop.ts')).toContain(api);
      expect(read('marketing/astro.config.mjs')).toContain('https://' + domain);
      const home = read('marketing/src/pages/index.astro');
      expect(home).toContain('https://app.' + domain + '/');
      expect(home.includes('noindex,nofollow')).toBe(staging);
      expect(read('marketing/public/robots.txt').includes('Disallow: /')).toBe(staging);
      for (const file of ['src-tauri/tauri.staging.conf.json', 'backend/Cargo.lock'])
        expect(read(file)).toBe(readFileSync(resolve(import.meta.dir, '..', file), 'utf8'));
      for (const excluded of [
        '.tools',
        '.git',
        '.env.example',
        'dist',
        'src-tauri/target',
        'mobile/lib',
      ])
        expect(existsSync(join(out, excluded))).toBe(false);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
