// Prepare static assets only. Never upload builds or contact a hosting provider.
const staging = Bun.argv.includes('--staging');
for (const app of ['point', 'wallet', 'admin']) {
  const output = (staging ? 'dist/staging/' : 'dist/release/') + app;
  const build = Bun.spawn(
    [
      'bun',
      'run',
      'ng',
      'build',
      app,
      '--output-path',
      output,
      '--define=POINT_RELEASE=true',
      '--define=POINT_STAGING=' + staging,
      ...(app === 'admin' ? ['--browser=admin/src/production.ts'] : []),
    ],
    { stdout: 'inherit', stderr: 'inherit' },
  );
  if (await build.exited) process.exit(1);
  const dir = output + '/browser';
  // Strict CSP blocks Angular's inline onload handler for noncritical styles.
  const index = dir + '/index.html';
  let html = await Bun.file(index).text();
  if (staging) {
    const scripts = Array.from(new Bun.Glob('**/*.js').scanSync({ cwd: dir, onlyFiles: true }));
    const js = (await Promise.all(scripts.map((file) => Bun.file(dir + '/' + file).text()))).join('\n');
    if (
      !js.includes('https://api.cobrario.com') ||
      /\b(?:point|wallet|admin)\.asaedrm\.com/.test(js)
    )
      throw Error('Revisa los destinos del cliente de staging de ' + app);
    html = html.replace('<title>', '<meta name="robots" content="noindex,nofollow"><title>Staging · ');
    if (app === 'wallet' || app === 'point' || app === 'admin') {
      const manifest = dir + '/manifest.webmanifest';
      const data = await Bun.file(manifest).json();
      const product = app === 'point' ? 'Caja' : app === 'admin' ? 'Admin' : 'Wallet';
      await Bun.write(
        manifest,
        JSON.stringify({ ...data, name: `Cobrario ${product} Staging`, short_name: `${product} Stg` }),
      );
    }
  }
  await Bun.write(index, html.replaceAll(` media="print" onload="this.media='all'"`, ''));
  if (app === 'point') {
    for (const page of ['alta.html', 'codigos.html']) {
      const file = Bun.file(dir + '/' + page);
      if (await file.exists()) await file.delete();
    }
  }
  if (app === 'admin') continue;
  const paths = Array.from(new Bun.Glob('**/*').scanSync({ cwd: dir, onlyFiles: true }))
    .filter((path) => path !== 'sw.js' && !path.endsWith('.map'))
    .map((path) => '/' + path);
  const source = await Bun.file('wallet/sw.js').text();
  await Bun.write(
    dir + '/sw.js',
    source
      .replaceAll('point-wallet-', 'point-' + app + '-')
      .replace('__VERSION__', String(Date.now()))
      .replace('__ASSETS__', JSON.stringify(paths)),
  );
}
