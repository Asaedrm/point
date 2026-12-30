import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

// Only Wallet and the API child receive the ephemeral service credential.
export async function startApi({
  database,
  demo = false,
  liveCards = false,
  requireExisting = false,
  trialAdmin,
}: {
  database?: string;
  demo?: boolean;
  liveCards?: boolean;
  requireExisting?: boolean;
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
      ...(!demo && !trialAdmin && process.env.POINT_MEMBERSHIP_SETTLEMENTS === '1'
        ? { POINT_MEMBERSHIP_SETTLEMENTS: '1' }
        : {}),
      ...(process.env.POINT_SUPPORT_AGENTS
        ? { POINT_SUPPORT_AGENTS: process.env.POINT_SUPPORT_AGENTS }
        : {}),
      ...(process.env.POINT_MAP_PRIVACY_URL && process.env.POINT_MAP_CONTROLLER
        ? {
            POINT_MAP_PRIVACY_URL: process.env.POINT_MAP_PRIVACY_URL,
            POINT_MAP_CONTROLLER: process.env.POINT_MAP_CONTROLLER,
          }
        : {}),
      ...(process.env.POINT_TOTP_KEY ? { POINT_TOTP_KEY: process.env.POINT_TOTP_KEY } : {}),
      ...(process.env.POINT_MP_TENANT ? { POINT_MP_TENANT: process.env.POINT_MP_TENANT } : {}),
      ...(liveCards &&
      process.env.POINT_CARD_ACCOUNTS &&
      !demo &&
      !trialAdmin &&
      process.env.POINT_RELEASE === '1'
        ? { POINT_CARD_ORDERS: '1' }
        : {}),
      ...(demo && process.env.POINT_PROVIDER_MODE && process.env.POINT_PROVIDER_TENANT
        ? {
            POINT_PROVIDER_MODE: process.env.POINT_PROVIDER_MODE,
            POINT_PROVIDER_TENANT: process.env.POINT_PROVIDER_TENANT,
            ...(process.env.POINT_PROVIDER_SOCKET
              ? { POINT_PROVIDER_SOCKET: process.env.POINT_PROVIDER_SOCKET }
              : {}),
          }
        : {}),
      ...(demo || trialAdmin
        ? { POINT_TRIALS: '1', POINT_COUPON_ADMIN: trialAdmin ?? process.env.POINT_COUPON_ADMIN ?? '' }
        : {}),
      POINT_PARENT_PIPE: '1',
      POINT_API_TOKEN: token,
      POINT_REQUIRE_EXISTING: requireExisting ? '1' : '0',
      POINT_API_PORT: '0',
      POINT_WALLET_DEMO: demo ? '1' : '0',
      ...((database ?? process.env.POINT_API_DB)
        ? { POINT_API_DB: database ?? process.env.POINT_API_DB }
        : {}),
    },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'inherit',
  });
  // An unresponsive mount or stalled migration must fail startup, including
  // when the child never publishes its listening port.
  const deadline = setTimeout(() => api.kill('SIGKILL'), 60_000);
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
    if (api.exitCode === null) api.kill('SIGKILL');
    await api.exited;
    throw error;
  } finally {
    clearTimeout(deadline);
  }
}

type ApiEnv = { POINT_API_PORT: string; POINT_API_TOKEN: string };
const probes = new WeakMap<ApiEnv, Promise<boolean>>();

// A burst at the public endpoint shares one writer probe per gateway.
// Recheck on the next request without caching a prior healthy result.
export function apiReady(env: ApiEnv) {
  const current = probes.get(env);
  if (current) return current;
  const pending = probe(env).finally(() => probes.delete(env));
  probes.set(env, pending);
  return pending;
}

async function probe(env: ApiEnv) {
  try {
    const response = await fetch('http://127.0.0.1:' + env.POINT_API_PORT + '/health', {
      headers: { Authorization: 'Bearer ' + env.POINT_API_TOKEN },
      signal: AbortSignal.timeout(2000),
      redirect: 'error',
    });
    await response.body?.cancel();
    return response.status === 204;
  } catch {
    return false;
  }
}

type Listener = { stop(closeActiveConnections: boolean): Promise<void> };

// Stop ingress first. Let accepted requests finish against the live writer,
// including a terminal result arriving during a planned restart.
export async function serveUntilShutdown(
  api: Bun.Subprocess,
  listeners: Listener[],
  live: { close(): void },
) {
  let draining = false;
  let hardStop: ReturnType<typeof setTimeout> | undefined;
  const drain = async () => {
    if (draining) return;
    draining = true;
    hardStop = setTimeout(() => {
      if (api.exitCode === null) api.kill('SIGKILL');
    }, 14_000);
    const deadline = setTimeout(() => {
      for (const listener of listeners) void listener.stop(true);
      if (api.exitCode === null) api.kill();
    }, 5000);
    try {
      const stopped = listeners.map((listener) => listener.stop(false));
      live.close();
      await Promise.allSettled(stopped);
    } finally {
      clearTimeout(deadline);
      if (api.exitCode === null) api.kill();
    }
  };
  process.on('SIGINT', drain);
  process.on('SIGTERM', drain);
  try {
    await api.exited;
    return draining ? (api.exitCode ?? 1) : api.exitCode || 1;
  } finally {
    clearTimeout(hardStop);
    process.off('SIGINT', drain);
    process.off('SIGTERM', drain);
  }
}
