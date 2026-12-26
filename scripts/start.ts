import { startApi } from './point-api';

let closing = false;
const backend = process.env.POINT_MARKET_RUST === '1' ? await startApi({ demo: true }) : undefined;
const api = backend?.api;
let wallet = Bun.spawn(['bun', 'run', backend ? 'build:wallet:rust' : 'build:wallet'], {
  stdout: 'inherit',
  stderr: 'inherit',
});
void wallet.exited.then((code) => {
  if (closing) return;
  if (code !== 0) {
    if (backend) close();
    return;
  }
  wallet = Bun.spawn(['bun', 'scripts/wallet-demo.ts'], {
    env: { ...process.env, ...backend?.env },
    stdout: 'inherit',
    stderr: 'inherit',
  });
  if (backend)
    void wallet.exited.then(() => {
      if (!closing) close();
    });
});
const admin = backend
  ? Bun.spawn(['bun', 'run', 'ng', 'serve', 'admin', '--port', '4304'], {
      stdout: 'inherit',
      stderr: 'inherit',
    })
  : undefined;
const preview = backend
  ? undefined
  : Bun.spawn(['bun', 'scripts/ticket-preview.ts'], {
      stdout: 'inherit',
      stderr: 'inherit',
    });
const web = Bun.spawn(
  backend
    ? ['bun', 'scripts/pos-web.ts']
    : ['bun', 'run', 'ng', 'serve', 'point', '--port', '4200', ...process.argv.slice(2)],
  {
    stdout: 'inherit',
    stderr: 'inherit',
  },
);
function close() {
  closing = true;
  admin?.kill();
  api?.kill();
  web.kill();
  wallet.kill();
  preview?.kill();
}
process.on('SIGTERM', close);
process.on('SIGINT', close);
void api?.exited.then(() => {
  if (!closing) {
    console.error('Point API se detuvo. Revisa la salida de Cargo.');
    close();
  }
});
await web.exited;
if (!closing) close();
process.exitCode = web.exitCode ?? 0;
