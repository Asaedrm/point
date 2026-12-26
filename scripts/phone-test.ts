// Local USB test for the Android debug build. Never load a real store, payment
// terminal or messaging provider. Only expose the native Point API on loopback.
import { execFileSync } from 'node:child_process';
import { mkdirSync, lstatSync } from 'node:fs';
import { resolve } from 'node:path';
import { startApi } from './point-api';
import { rustBridge } from './rust-bridge';
import { liveBridge } from './live';

if (process.env.POINT_RELEASE === '1') throw Error('Usa un entorno de desarrollo.');
process.umask(0o077);
delete process.env.POINT_MP_TENANT;
delete process.env.POINT_IDENTITY_LOCAL;
const folder = resolve('.tools/phone-test');
mkdirSync(folder, { recursive: true, mode: 0o700 });
const info = lstatSync(folder);
if (!info.isDirectory() || info.mode & 0o077) throw Error('Protege el directorio de prueba con 0700.');
const serial = execFileSync('adb', ['-d', 'get-serialno'], { encoding: 'utf8' }).trim();
const adb = (...args: string[]) =>
  execFileSync('adb', ['-s', serial, ...args], { encoding: 'utf8', timeout: 8000 });
if (adb('get-state').trim() !== 'device') throw Error('Conecta y autoriza un Android por USB.');
const mapping = 'tcp:4303';
const existing = adb('reverse', '--list')
  .split('\n')
  .map((row) => row.trim().split(/\s+/))
  .find((row) => row[1] === mapping);
if (existing && existing[2] !== mapping) throw Error('El puerto USB 4303 ya tiene otro destino.');
const { api, env } = await startApi({ database: resolve(folder, 'point.sqlite') });
let connected = false;
try {
  const port = Number(env.POINT_API_PORT);
  const bridge = rustBridge(port, env.POINT_API_TOKEN);
  const live = liveBridge(port, env.POINT_API_TOKEN, false);
  Bun.serve({
    hostname: '127.0.0.1',
    port: 4303,
    maxRequestBodySize: 256 * 1024,
    websocket: live.websocket,
    fetch(req, server) {
      const path = new URL(req.url).pathname;
      if (req.headers.has('Origin') || !path.startsWith('/api/pos/'))
        return new Response(null, { status: 404 });
      if (path === '/api/pos/live') return live.upgrade(req, server);
      return bridge(req);
    },
  });
  if (!existing) {
    adb('reverse', '--no-rebind', mapping, mapping);
    connected = true;
  }
  console.log('Point por USB disponible en 127.0.0.1:4303. Solo datos ficticios. Ctrl+C para salir.');
  process.on('SIGINT', () => api.kill());
  process.on('SIGTERM', () => api.kill());
  await api.exited;
} finally {
  api.kill();
  if (connected) {
    try {
      adb('reverse', '--remove', mapping);
    } catch {
      console.warn('No se pudo cerrar la conexión USB. Desconecta el cable.');
    }
  }
}
process.exit(api.exitCode ?? 1);
