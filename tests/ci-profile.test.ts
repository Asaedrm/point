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
      profile(environment, out, true);
      const read = (path: string) => readFileSync(join(out, path), 'utf8');
      const load = (path: string) => import(pathToFileURL(join(out, path)).href);
      const staging = environment === 'staging';
      const domain = staging ? 'staging.cobrario.com' : 'cobrario.com';
      const other = staging ? 'cobrario.com' : 'staging.cobrario.com';
      const api = 'https://api.' + domain;
      for (const file of [
        'backend/src/catalog_identity.rs',
        'backend/src/catalog_propagation.rs',
        'backend/src/catalog_moderation.rs',
        'backend/src/catalog_moderation.sql',
        'admin/src/catalog-admin.ts',
        'admin/src/catalog-admin.html',
        'admin/src/catalog-admin.css',
        'src/app/product-label.ts',
        'src/app/product-entry.ts',
        'backend/src/global_catalog.rs',
        'backend/src/global_catalog.sql',
        'backend/src/permissions.rs',
        'backend/src/shifts.sql',
        'backend/src/settlements.sql',
        'backend/src/credit.sql',
        'backend/src/counter.sql',
        'backend/src/rates.sql',
        'backend/src/rates.rs',
        'backend/src/continuity.sql',
        'backend/src/retail.sql',
        'backend/src/point_sales.sql',
        'backend/src/point_sales.rs',
        'backend/src/providers.sql',
        'backend/src/providers.rs',
        'backend/src/channels.sql',
        'backend/src/channels.rs',
        'backend/src/loyalty.sql',
        'backend/src/loyalty.rs',
        'backend/src/wallet_baskets.rs',
        'scripts/point-accounts.ts',
        'scripts/mercado-pago.ts',
        'scripts/mercado-libre.ts',
        'backend/src/retail.rs',
        'backend/src/containers.rs',
        'backend/src/supply.sql',
        'backend/src/supply.rs',
        'backend/src/supply_summary.rs',
        'backend/src/deposits.rs',
        'backend/src/continuity.rs',
        'backend/src/collection.rs',
        'backend/src/cash.rs',
        'backend/src/counter.rs',
        'backend/src/credit.rs',
        'backend/src/wallet_credit.rs',
        'admin/src/settlement.ts',
        'src/app/permissions.ts',
        'src/app/credit.ts',
        'src/app/credit-model.ts',
        'src/app/counter-model.ts',
        'src/app/card-ledger.ts',
        'src/app/provider-model.ts',
        'src/app/providers.ts',
        'src/app/providers.html',
        'src/app/providers.css',
        'src/app/channels.ts',
        'src/app/channels.html',
        'src/app/channels.css',
        'src/app/retail.ts',
        'src/app/retail-model.ts',
        'src/app/retail.css',
        'src/app/retail-config.html',
        'src/app/container-charge.html',
        'src/app/container-ledger.html',
        'src/app/scale-reader.ts',
        'src/app/supply-model.ts',
        'src/app/supply.ts',
        'src/app/supply.css',
        'src/app/supply.html',
        'src/app/external.ts',
        'src/app/external-model.ts',
        'src/app/reserved-credit.ts',
        'src/app/credit-followup.ts',
        'src/app/credit-followup.html',
        'src/app/credit-followup.css',
        'src/app/statement.html',
        'src/app/counter-catalog.ts',
        'src/app/counter-local.ts',
        'src/app/cash-panel.ts',
        'src/app/cash-form.html',
        'src/app/cash-history.html',
        'src/app/counter.css',
        'src/app/operator-guard.ts',
        'src/app/thermal.ts',
        'src/app/thermal-ticket.ts',
        'src/app/thermal.html',
        'src/app/thermal.css',
        'src-tauri/src/thermal.rs',
        'wallet/src/credit.ts',
        'wallet/src/delegates.ts',
        'wallet/src/delegates.html',
        'wallet/src/loyalty.css',
        'wallet/src/reorder.html',
        'wallet/src/reorder.ts',
        'src/app/period-reports.ts',
        'deploy/ci/package.sh',
        'scripts/identity-mail.ts',
      ]) {
        expect(read(file).length).toBeGreaterThan(0);
      }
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
      expect(read('marketing/src/website.ts')).toContain(api + '/mock/website');
      expect(read('deploy/staging/web.ts')).toContain(api + '/mock/website;');
      expect(read('scripts/rust-bridge.ts')).toContain("origin !== 'https://" + domain + "'");
      expect(read('src/app/essential.html')).toContain('https://' + domain + '/#planes');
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
        'mobile/assets/catalogo-mx.txt',
      ])
        expect(existsSync(join(out, excluded))).toBe(false);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 30_000); // Two full source copies can take longer than 5 s during parallel builds.
