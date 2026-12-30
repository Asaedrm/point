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
