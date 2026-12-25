let closing = false;
let wallet = Bun.spawn(['bun', 'run', 'build:wallet'], { stdout: 'inherit', stderr: 'inherit' });
void wallet.exited.then((code) => {
  if (closing || code !== 0) return;
  wallet = Bun.spawn(['bun', 'scripts/wallet-demo.ts'], { stdout: 'inherit', stderr: 'inherit' });
});
const preview = Bun.spawn(['bun', 'scripts/ticket-preview.ts'], {
  stdout: 'inherit',
  stderr: 'inherit',
});
const web = Bun.spawn(
  ['bun', 'run', 'ng', 'serve', 'point', '--port', '4200', ...process.argv.slice(2)],
  {
    stdout: 'inherit',
    stderr: 'inherit',
  },
);
function close() {
  closing = true;
  web.kill();
  wallet.kill();
  preview.kill();
}
process.on('SIGTERM', close);
process.on('SIGINT', close);
await web.exited;
closing = true;
wallet.kill();
preview.kill();
process.exitCode = web.exitCode ?? 0;
