// Merge only public configuration. The private key is only available to `tauri bundle`.
import { mkdirSync } from 'node:fs';

export function desktopConfig(channel: string, version: string, pubkey: string) {
  if (!['staging', 'production'].includes(channel)) throw Error('Canal no válido.');
  if (!/^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){2}$/.test(version))
    throw Error('Se requiere una versión X.Y.Z.');
  const key = Buffer.from(pubkey, 'base64');
  if (
    !pubkey ||
    key.toString('base64') !== pubkey ||
    !/^untrusted comment: minisign public key: [0-9A-Fa-f]+\r?\nRW[A-Za-z0-9+/]{54}\r?\n?$/.test(
      key.toString(),
    )
  )
    throw Error('Se requiere la clave pública de Tauri para este canal.');
  const domain = channel === 'staging' ? 'staging.cobrario.com' : 'cobrario.com';
  return {
    version,
    // The standalone pilot has a different name. The updater must keep the
    // bundle name already installed on Macs and verified by sign.sh.
    ...(channel === 'staging' ? { productName: 'Cobrario Staging' } : {}),
    build: { beforeBuildCommand: null },
    bundle: {
      createUpdaterArtifacts: true,
      // Sign the test app before Tauri archives it and signs the update.
      ...(channel === 'staging' ? { macOS: { signingIdentity: '-' } } : {}),
    },
    plugins: {
      updater: {
        endpoints: [`https://app.${domain}/desktop/${channel}/latest.json`],
        pubkey,
        requireSignedVersion: true,
      },
    },
  };
}

if (import.meta.main) {
  const [channel, version] = Bun.argv.slice(2);
  const config = desktopConfig(channel, version, process.env.TAURI_UPDATER_PUBLIC_KEY?.trim() ?? '');
  const staging = channel === 'staging';
  const source = staging ? 'staging' : 'release';
  const base = await Bun.file(`src-tauri/tauri.${source}.conf.json`).json();
  const dir = 'dist/' + source + '/point/browser';
  const index = await Bun.file(dir + '/index.html').text();
  const api = staging ? 'https://api.staging.cobrario.com' : 'https://api.cobrario.com';
  const scripts = Array.from(new Bun.Glob('*.js').scanSync({ cwd: dir }));
  const js = (await Promise.all(scripts.map((f) => Bun.file(dir + '/' + f).text()))).join('\n');
  if (
    index.includes('<title>Staging · ') !== staging ||
    !js.includes(api) ||
    js.includes(staging ? 'https://api.cobrario.com' : 'https://api.staging.cobrario.com') ||
    base.build.frontendDist !== '../' + dir
  )
    throw Error('La compilación de Caja no corresponde al canal de escritorio.');
  mkdirSync('src-tauri/target', { recursive: true });
  await Bun.write(
    'src-tauri/target/channel.json',
    JSON.stringify({
      ...base,
      ...config,
      build: { ...base.build, ...config.build },
    }),
  );
}
