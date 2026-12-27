// One fictitious buyer, offline, in the isolated staging image only.
import { startApi } from './point-api';
import { stagingImage, walletOrigin } from '../src/wallet-origins';

const database = process.env.POINT_API_DB;
if (
  !stagingImage ||
  walletOrigin !== 'https://wallet.cobrario.com' ||
  database !== '/data/point.sqlite' ||
  process.stdin.isTTY ||
  !(await Bun.file(database).exists())
)
  throw Error('Se necesita la base existente y la imagen de staging.');
const { phone, pin } = await Bun.stdin.json();
if (phone !== '0000000001' || !/^\d{6}$/.test(pin) || pin === '123456')
  throw Error('Usa la cuenta ficticia de staging y un PIN nuevo.');
process.umask(0o077);
process.env.POINT_RELEASE = '1';
const { api, env } = await startApi({ database });
try {
  const post = async (path: string, data: object) => {
    const result = await fetch('http://127.0.0.1:' + env.POINT_API_PORT + '/v1/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.POINT_API_TOKEN },
      redirect: 'error',
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(8000),
    });
    if (!result.ok) throw Error(path + ' devolvió ' + result.status);
    return result;
  };
  const response = await post('identity/signup', {
    app: 'wallet',
    contact: { phone: '52' + phone, email: 'wallet-staging@example.invalid' },
    data: { phone, name: 'Comprador de prueba', pin },
  });
  const { session } = await response.json();
  if (!session) throw Error('No se pudo crear el comprador de prueba.');
  await post('logout', { session });
  console.log('Wallet de staging creada y sesión cerrada.');
} finally {
  api.kill();
  await api.exited;
}
