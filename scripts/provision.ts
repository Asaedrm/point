// Run offline as the service account. Read one JSON document from a secret
// manager via stdin, never from command line arguments, logs or a public route.
import { isAbsolute } from 'node:path';
import { startApi } from './point-api';

const database = process.env.POINT_API_DB;
if (
  !database ||
  !isAbsolute(database) ||
  process.stdin.isTTY ||
  process.env.POINT_MP_TENANT ||
  process.env.POINT_WALLET_DEMO === '1'
)
  throw Error(
    'Se necesita una base privada absoluta y el alta por entrada estándar sin modo de pruebas.',
  );
const input = await Bun.stdin.text();
if (!input.trim() || input.length > 4096) throw Error('Alta vacía o demasiado larga.');
process.umask(0o077);
process.env.POINT_RELEASE = '1';
const { api, env } = await startApi({ database });
try {
  const request = (path: string, body: string, session?: string) =>
    fetch('http://127.0.0.1:' + env.POINT_API_PORT + '/v1/pos/' + path, {
      method: 'POST',
      body,
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + env.POINT_API_TOKEN,
        ...(session ? { 'X-Point-Session': session } : {}),
      },
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
  const result = await request('register', input);
  if (!result.ok) throw Error('Alta rechazada por el servicio (' + result.status + ').');
  const { session, scope } = await result.json();
  const closed = await request('logout', '{}', session);
  if (!closed.ok) throw Error('Cuenta creada. Revisa el cierre de la sesión inicial.');
  console.log('Negocio y propietario creados. Sesión inicial cerrada.');
  if (Bun.argv.includes('--print-support-id'))
    console.log(`POINT_SUPPORT_AGENTS=${scope.tenant}/${scope.user}`);
  else if (Bun.argv.includes('--print-admin-id'))
    console.log(`POINT_SUPER_ADMIN=${scope.tenant}/${scope.user}`);
} finally {
  api.kill();
  await api.exited;
}
