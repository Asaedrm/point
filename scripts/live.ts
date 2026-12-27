import { walletSession } from './wallet-session';
import type { Server, ServerWebSocket } from 'bun';
import {
  releasePointOrigins,
  releaseWalletOrigins,
  releaseAdminOrigins,
  rustPointOrigins,
  rustWalletOrigins,
  rustAdminOrigins,
} from '../src/wallet-origins';

const native = ['tauri://localhost', 'http://tauri.localhost', 'https://tauri.localhost'];
type Data = {
  client: 'native' | 'pos' | 'admin' | 'buyer';
  cookie: string;
  watch?: object;
  version?: string;
  deadline?: Timer;
};
type Socket = ServerWebSocket<Data>;
const tokenPattern = /^[0-9a-f]{64}$/;
const idPattern = /^[0-9a-f]{32}$/;
function subscribe(data: Data, input: any, release: boolean) {
  const { kind, session, binding, branch, code, id } = input;
  if (data.client === 'buyer') {
    if (kind === 'wallet') {
      const secret = release ? walletSession(data.cookie, session) : session;
      if (typeof secret === 'string' && tokenPattern.test(secret)) return { kind, session: secret };
    }
    if (
      kind === 'store' &&
      typeof code === 'string' &&
      idPattern.test(code) &&
      (id === undefined || (typeof id === 'string' && idPattern.test(id)))
    )
      return { kind, code, id };
  } else if (data.client === 'native') {
    if (
      kind === 'pos' &&
      typeof session === 'string' &&
      tokenPattern.test(session) &&
      (branch === undefined || (typeof branch === 'string' && idPattern.test(branch)))
    )
      return { kind, session, branch };
  } else if (kind === data.client && typeof binding === 'string' && idPattern.test(binding)) {
    const prefix = 'point_pos_' + binding + '=';
    const secret = data.cookie
      .split(';')
      .map((c) => c.trim())
      .find((c) => c.startsWith(prefix))
      ?.slice(prefix.length);
    if (secret && tokenPattern.test(secret)) return { kind, session: secret };
  }
  throw Error();
}

// One private commit stream for all clients. No browser can provide a tenant or
// subscribe to another branch by guessing a topic name.
export function liveBridge(port: number, token: string, release = false) {
  const clients = new Set<Socket>();
  const allowed = release
    ? [releasePointOrigins, releaseAdminOrigins, releaseWalletOrigins]
    : [rustPointOrigins, rustAdminOrigins, rustWalletOrigins];
  async function call(path: string, body: unknown) {
    const response = await fetch('http://127.0.0.1:' + port + '/v1/live/' + path, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(4500),
      redirect: 'error',
    });
    if (!response.ok) throw Error();
    return response.json();
  }
  let checking = false,
    dirty = false,
    watching = false;
  async function update() {
    dirty = true;
    if (checking) return;
    checking = true;
    try {
      while (dirty) {
        await Bun.sleep(65);
        dirty = false;
        const batch = [...clients].filter((ws) => ws.data.watch);
        if (!batch.length) break;
        const versions = await call(
          'versions',
          batch.map((ws) => ws.data.watch),
        );
        for (const [index, ws] of batch.entries()) {
          if (!clients.has(ws)) continue;
          const version = versions[index];
          if (version === null) ws.close(4401, 'session');
          else if (typeof version !== 'string') ws.close(1011);
          else if (version !== ws.data.version) {
            ws.send(ws.data.version === undefined ? 'ready' : 'changed');
            ws.data.version = version;
          }
        }
      }
    } catch {
      for (const ws of clients) ws.close(1011);
    } finally {
      checking = false;
    }
  }
  async function listen() {
    if (watching) return;
    watching = true;
    let seq = 0,
      checked = Date.now();
    try {
      while (clients.size) {
        const next = await call('wait', seq);
        if (next !== seq || Date.now() - checked > 15000) {
          seq = next;
          checked = Date.now();
          await update();
        }
      }
    } catch {
      for (const ws of clients) ws.close(1011);
    } finally {
      watching = false;
    }
  }
  let start = Date.now(),
    attempts = 0;
  return {
    upgrade(req: Request, server: Server<Data>) {
      const origin = req.headers.get('Origin');
      const client = !origin
        ? req.headers.get('X-Point-Client') === 'flutter'
          ? 'native'
          : null
        : native.includes(origin)
          ? 'native'
          : allowed[0].includes(origin)
            ? 'pos'
            : allowed[1].includes(origin)
              ? 'admin'
              : allowed[2].includes(origin)
                ? 'buyer'
                : null;
      if (!client || req.method !== 'GET' || new URL(req.url).search)
        return new Response(null, { status: 403 });
      if (Date.now() - start > 60000) {
        start = Date.now();
        attempts = 0;
      }
      if (clients.size >= 256 || ++attempts > 600) return new Response(null, { status: 429 });
      const cookie =
        client === 'pos' || client === 'admin' || (release && client === 'buyer')
          ? (req.headers.get('Cookie') ?? '')
          : '';
      if (!server.upgrade(req, { data: { client, cookie } })) return new Response(null, { status: 400 });
    },
    websocket: {
      idleTimeout: 60,
      sendPings: true,
      maxPayloadLength: 512,
      backpressureLimit: 4096,
      closeOnBackpressureLimit: true,
      open(ws: Socket) {
        clients.add(ws);
        ws.data.deadline = setTimeout(() => ws.close(4408), 5000);
      },
      message(ws: Socket, message: string | Buffer) {
        try {
          if (ws.data.watch || typeof message !== 'string') throw Error();
          ws.data.watch = subscribe(ws.data, JSON.parse(message), release);
          ws.data.cookie = '';
          clearTimeout(ws.data.deadline);
          void update();
          void listen();
        } catch {
          ws.close(4403);
        }
      },
      close(ws: Socket) {
        clearTimeout(ws.data.deadline);
        clients.delete(ws);
        ws.data.watch = undefined;
      },
    },
  };
}
