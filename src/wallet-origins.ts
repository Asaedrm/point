// The hosted demo and local development must never share customer data.
export const pointOrigin = 'https://point.asaedrm.com';
export const walletOrigin = 'https://wallet.asaedrm.com';

export function walletApi(origin: string) {
  return (origin === pointOrigin ? walletOrigin : 'http://127.0.0.1:4203') + '/mock/';
}
