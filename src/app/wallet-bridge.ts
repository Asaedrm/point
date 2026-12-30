import { credited, installationId, remaining, type Sale } from './model';
import type { WalletLink, WalletTicket } from '../../wallet/src/types';
import { release, gateway } from '../connection';
import { walletApi } from '../wallet-origins';

const base = release ? gateway + '/mock/' : walletApi(location.origin);
const prefix = 'point.wallet.pending.';
const inProgress = new Set<string>();
export async function request<T>(path: string, body: object): Promise<T> {
  const response = await fetch(base + path, {
    method: 'POST',
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5500),
  });
  if (!response.ok) throw Error('Wallet sin conexión');
  return response.json();
}
export function merchantId(branch: number) {
  const key = 'point.wallet.shop';
  const installation = localStorage.getItem(key) ?? installationId();
  localStorage.setItem(key, installation);
  return installation + '-' + branch;
}
export async function resolveWallet(value: string, branch: number) {
  const link = await request<WalletLink | null>('resolve', {
    value,
    merchant: merchantId(branch),
  });
  return link ? { token: link.token } : null;
}
export async function signupUrl() {
  const { url } = await request<{ url: string }>('info', {});
  return url + '#registro';
}
export async function walletSignup() {
  const url = await signupUrl();
  const QR = (await import('qrcode')).default;
  return QR.toDataURL(url, { width: 440, margin: 3 });
}
export const pending = (s: Sale) => !!localStorage.getItem(prefix + s.ref);
export function enqueue(s: Sale, shop: string) {
  if (!s.wallet || !s.ref) return;
  const { ref, id, at, box, method, received, exchangeOf, allowance } = s;
  const ticket: WalletTicket = {
    ref,
    id,
    at,
    shop,
    box,
    method,
    payments: s.payments,
    received,
    deposit: s.deposit,
    layawayId: s.layawayId,
    exchangeOf,
    allowance,
    credited: credited(s),
    rewardStep: s.rewardStep,
    returned: !!s.returned,
    lines: s.lines.map((l) => ({
      name: l.name,
      qty: l.qty,
      ...(l.unit ? { unit: l.unit } : {}),
      price: l.price,
      regularPrice: l.regularPrice,
      ...(l.warrantyDays
        ? { warrantyDays: l.warrantyDays, warrantyTerms: l.warrantyTerms, activeQty: remaining(s, l) }
        : {}),
    })),
  };
  localStorage.setItem(prefix + ref, JSON.stringify({ token: s.wallet.token, ticket }));
}
// Keep only the latest version for each receipt, including refunds made during a retry.
export async function flush() {
  const keys = Object.keys(localStorage).filter((k) => k.startsWith(prefix) && !inProgress.has(k));
  await Promise.all(
    keys.map(async (k) => {
      inProgress.add(k);
      try {
        let entry;
        while ((entry = localStorage.getItem(k))) {
          await request('deliver', JSON.parse(entry));
          if (entry === localStorage.getItem(k)) localStorage.removeItem(k);
        }
      } catch {
        /* Retry on focus, after a reconnect or with the next sale. */
      } finally {
        inProgress.delete(k);
      }
    }),
  );
}
