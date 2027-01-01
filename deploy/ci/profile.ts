// bun --no-env-file deploy/ci/profile.ts staging|production <new-directory> [--working-tree]
// Only the disposable source tree changes. Never rewrite bundles, signatures, or the pilot checkout.
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const root = realpathSync(resolve(import.meta.dir, '../..'));
const inputs = [
  '.dockerignore',
  'angular.json',
  'package.json',
  'bun.lock',
  'tsconfig.json',
  'admin/src',
  'admin/public',
  'admin/tsconfig.json',
  'src',
  'public',
  'wallet/src',
  'wallet/public',
  'wallet/sw.js',
  'wallet/tsconfig.json',
  'mobile/assets/cartel.svg',
  'mobile/assets/products',
  'mobile/assets/catalog.json',
  'marketing/src',
  'marketing/public',
  'marketing/astro.config.mjs',
  'marketing/package.json',
  'marketing/package-lock.json',
  'backend/src',
  'backend/Cargo.toml',
  'backend/Cargo.lock',
  'src-tauri',
  'scripts/*.ts',
  'deploy/ci',
  'deploy/staging/origins.ts',
  'deploy/staging/web.ts',
  'deploy/staging/Dockerfile*',
];

// New hard-coded origins must be reviewed before entering a release build.
const hosts = new Set([
  'package.json',
  'src/wallet-origins.ts',
  'src/app/shop-studio.html',
  'src/app/shop-studio.ts',
  'src/app/shop-model.ts',
  'admin/src/shop-directory.html',
  'scripts/store-domain.ts',
  'scripts/check-staging-desktop.ts',
  'scripts/release.ts',
  'scripts/provision-staging-wallet.ts',
  'scripts/seed-candidate.ts',
  'scripts/serve-staging.ts',
  'scripts/serve-release.ts',
  'deploy/staging/web.ts',
  'deploy/staging/origins.ts',
  'deploy/staging/Dockerfile.web',
  'marketing/astro.config.mjs',
  'marketing/public/robots.txt',
  'marketing/public/sitemap.xml',
  'marketing/src/pages/index.astro',
  'marketing/src/Plans.astro',
  'marketing/src/website.ts',
  'scripts/rust-bridge.ts',
  'src/app/essential.html',
  'admin/src/website.html',
]);

function sourceFor(file: string, data: Buffer, staging: boolean) {
  if (/^(deploy\/ci|src-tauri|backend)\//.test(file) || data.includes(0)) return data;
  let source = data.toString('utf8');
  // The original pilot deliberately accepts old demo clients. Neither new environment inherits them.
  if (file === 'deploy/staging/origins.ts' || file === 'deploy/staging/web.ts') {
    source = source
      .replace(/^ *['"]https:\/\/[^'"]+\.asaedrm\.com['"],\s*$/gm, '')
      .replace(/, ['"]https:\/\/wallet-staging\.asaedrm\.com['"]/g, '')
      .replace(/^ *\[['"][^'"]+\.asaedrm\.com['"], [^\]]+\],\s*$/gm, '');
    if (source.includes('asaedrm.com')) throw Error('Revisa los alias heredados en ' + file);
  }
  if (/staging\\?\.cobrario\\?\.com/i.test(source)) throw Error('Fuente ya perfilada en ' + file);
  if (!/cobrario\\?\.com/i.test(source)) return data;
  if (!hosts.has(file)) throw Error('Revisa el dominio fijo en ' + file);
  if (!staging) return source;
  // This also handles the escaped dots in the exact storefront origin regexp.
  source = source.replace(/\bcobrario(\\?)\.com\b/g, 'staging$1.cobrario$1.com');
  if (/cobrario\\?\.com/i.test(source.replace(/staging(\\?)\.cobrario\1\.com/g, '')))
    throw Error('Origen sin aislar en ' + file);
  if (file === 'marketing/public/robots.txt') return 'User-agent: *\nDisallow: /\n';
  if (file === 'marketing/src/pages/index.astro')
    source = source.replace('<head>', '<head>\n  <meta name="robots" content="noindex,nofollow"/>');
  return source;
}

export function profile(environment: string, destination: string, workingTree = false) {
  if (!['staging', 'production'].includes(environment) || !destination)
    throw Error('Se requieren staging o production y un directorio nuevo.');
  const files = execFileSync(
    'git',
    [
      'ls-files',
      '-z',
      '--cached',
      ...(workingTree ? ['--others', '--exclude-standard'] : []),
      '--',
      ...inputs,
    ],
    { cwd: root, encoding: 'utf8' },
  )
    .split('\0')
    .filter(Boolean);
  // A profile built from a partial index can otherwise pass origin checks but
  // omit modules imported by Angular, the gateway or the API.
  const mandatory = [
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
    'backend/src/website.rs',
    'backend/src/website.sql',
    'marketing/src/website.ts',
    'deploy/ci/api.ts',
    'deploy/ci/package.sh',
    'scripts/identity-mail.ts',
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
    'backend/src/membership_sales.rs',
    'admin/src/settlement.ts',
    'admin/src/payment-reconciliation.ts',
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
    'src/app/credit.html',
    'src/app/credit.css',
    'wallet/src/credit.ts',
    'wallet/src/delegates.ts',
    'wallet/src/delegates.html',
    'wallet/src/loyalty.css',
    'wallet/src/reorder.html',
    'wallet/src/reorder.ts',
    'wallet/src/credit.html',
    'wallet/src/credit.css',
    'src/app/period-reports.ts',
    'src/app/ticket-limits.ts',
    'src-tauri/src/updates.rs',
  ];
  const missing = mandatory.filter((file) => !files.includes(file));
  if (missing.length)
    throw Error(
      'Faltan fuentes en el perfil. Para una prueba local usa --working-tree. ' + missing.join(', '),
    );
  const out = resolve(destination);
  mkdirSync(out, { mode: 0o700 }); // Fail if the directory already exists, even if it is empty.
  for (const file of files) {
    if (/^scripts\/(test-|phone-test\.)/.test(file)) continue;
    if (file !== '.dockerignore' && /(^|\/)(\.|node_modules\/|target\/|dist\/|build\/)/.test(file))
      throw Error('Ruta privada o generada en los archivos de compilación.');
    const path = join(root, file);
    const info = lstatSync(path);
    if (!info.isFile() || realpathSync(path) !== path) throw Error('Archivo de compilación no regular.');
    const target = join(out, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, sourceFor(file, readFileSync(path), environment === 'staging'), {
      flag: 'wx',
      mode: info.mode & 0o777,
    });
  }
  // Written last so packaging cannot run in the checkout or in a partial profile.
  writeFileSync(join(out, 'CI_PROFILE'), environment + '\n', { flag: 'wx' });
}

if (import.meta.main) {
  const [environment, destination, ...flags] = Bun.argv.slice(2);
  if (flags.length && (flags.length !== 1 || flags[0] !== '--working-tree'))
    throw Error('Opción desconocida. Usa --working-tree solo para pruebas locales.');
  profile(environment, destination, flags.length === 1);
}
