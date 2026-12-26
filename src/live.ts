import { posApi } from './connection';

type Subscription =
  | { kind: 'admin'; binding: string }
  | { kind: 'pos'; binding: string }
  | { kind: 'pos'; session: string }
  | { kind: 'wallet'; session: string }
  | { kind: 'store'; code: string; id?: string };

// Treat every connection as a possible gap. HTTP remains authoritative.
export function watchChanges(subscription: Subscription, refresh: () => void, expired: () => void) {
  let socket: WebSocket | undefined;
  let retry = 0,
    deadline = 0,
    delay = 500;
  let stopped = false;
  function reconnect() {
    if (stopped || retry) return;
    retry = window.setTimeout(
      () => {
        retry = 0;
        connect();
      },
      delay + Math.random() * 500,
    );
    delay = Math.min(30000, delay * 2);
  }
  function connect() {
    if (stopped || socket || !navigator.onLine) return;
    try {
      const ws = (socket = new WebSocket(posApi.replace(/^http/, 'ws') + 'live'));
      deadline = window.setTimeout(() => ws.close(), 9000);
      ws.onopen = () => ws.send(JSON.stringify(subscription));
      ws.onmessage = ({ data }) => {
        if (stopped || (data !== 'ready' && data !== 'changed')) return;
        clearTimeout(deadline);
        delay = 500;
        refresh();
      };
      ws.onclose = ({ code }) => {
        clearTimeout(deadline);
        socket = undefined;
        if (stopped) return;
        if (code === 4401 || code === 4403) {
          stop();
          expired();
        } else reconnect();
      };
    } catch {
      reconnect();
    }
  }
  function stop() {
    stopped = true;
    window.removeEventListener('online', connect);
    clearTimeout(deadline);
    clearTimeout(retry);
    socket?.close();
  }
  window.addEventListener('online', connect);
  connect();
  return stop;
}
