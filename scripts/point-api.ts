import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

// Only Wallet and the API child receive the ephemeral service credential.
export async function startApi({
  database,
  demo = false,
  trialAdmin,
}: {
  database?: string;
  demo?: boolean;
  trialAdmin?: string;
}) {
  const token = randomBytes(32).toString('hex');
  const cwd = resolve(import.meta.dir, '../backend');
  const api = Bun.spawn([resolve(cwd, 'target/release/point-api')], {
    cwd,
    env: {
      PATH: process.env.PATH,
      ...(process.env.TZ ? { TZ: process.env.TZ } : {}),
      ...(process.env.POINT_RELEASE === '1' ? { POINT_RELEASE: '1' } : {}),
      ...(process.env.POINT_SUPER_ADMIN ? { POINT_SUPER_ADMIN: process.env.POINT_SUPER_ADMIN } : {}),
      ...(process.env.POINT_TOTP_KEY ? { POINT_TOTP_KEY: process.env.POINT_TOTP_KEY } : {}),
      ...(process.env.POINT_MP_TENANT ? { POINT_MP_TENANT: process.env.POINT_MP_TENANT } : {}),
      ...(demo || trialAdmin
        ? { POINT_TRIALS: '1', POINT_COUPON_ADMIN: trialAdmin ?? process.env.POINT_COUPON_ADMIN ?? '' }
        : {}),
      POINT_API_TOKEN: token,
      POINT_API_PORT: '0',
      POINT_WALLET_DEMO: demo ? '1' : '0',
      ...((database ?? process.env.POINT_API_DB)
        ? { POINT_API_DB: database ?? process.env.POINT_API_DB }
        : {}),
    },
    stdout: 'pipe',
    stderr: 'inherit',
  });
  try {
    const reader = api.stdout.getReader();
    let line = '';
    while (!line.includes('\n')) {
      const { done, value } = await reader.read();
      if (done) throw Error('Point API no pudo iniciar.');
      line += new TextDecoder().decode(value);
    }
    const port = line.match(/http:\/\/127\.0\.0\.1:(\d+)/)?.[1];
    if (!port) throw Error('Falta el puerto de Point API.');
    return { api, env: { POINT_API_PORT: port, POINT_API_TOKEN: token, POINT_MARKET_RUST: '1' } };
  } catch (error) {
    api.kill();
    throw error;
  }
}
