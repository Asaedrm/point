// Hosted clients share the API. Local development keeps its loopback gateway.
export const stagingImage = false;
export const pointOrigin = 'https://caja.cobrario.com';
export const walletOrigin = 'https://wallet.cobrario.com';
export const adminOrigin = 'https://admin.cobrario.com';
export const gatewayOrigin = 'https://api.cobrario.com';
export const releasePointOrigins = [pointOrigin];
export const releaseAdminOrigins = [adminOrigin];
export const releaseWalletOrigins = [walletOrigin];
export const rustPointOrigins = ['http://localhost:4301', 'http://127.0.0.1:4301'];
export const rustWalletOrigins = ['http://localhost:4303', 'http://127.0.0.1:4303'];
export const rustAdminOrigins = ['http://localhost:4304', 'http://127.0.0.1:4304'];

export function walletApi(origin: string) {
  if (rustPointOrigins.includes(origin)) return rustWalletOrigins[1] + '/mock/';
  return (origin === pointOrigin ? walletOrigin : 'http://127.0.0.1:4203') + '/mock/';
}
