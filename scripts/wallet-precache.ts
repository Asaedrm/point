// Cache the deployable front end, including the PDF and QR chunks. Never cache API responses.
const dir = Bun.argv.includes('--rust') ? 'dist/wallet-rust/browser' : 'dist/wallet/browser';
const paths = Array.from(new Bun.Glob('**/*').scanSync({ cwd: dir, onlyFiles: true }))
  .filter((p) => p !== 'sw.js' && !p.endsWith('.map'))
  .map((p) => '/' + p);
const source = await Bun.file('wallet/sw.js').text();
await Bun.write(
  dir + '/sw.js',
  source.replace('__VERSION__', String(Date.now())).replace('__ASSETS__', JSON.stringify(paths)),
);
