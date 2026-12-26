import { staging } from './build-profile';

// Keep deployed clients and local development on their own gateways.
export const pointOrigin = staging ? 'https://point-staging.asaedrm.com' : 'https://point.asaedrm.com';
export const walletOrigin = staging
  ? 'https://wallet-staging.asaedrm.com'
  : 'https://wallet.asaedrm.com';
export const gatewayOrigin = staging ? 'https://api-point-staging.asaedrm.com' : walletOrigin;
export const rustPointOrigins = ['http://localhost:4301', 'http://127.0.0.1:4301'];
export const rustWalletOrigins = ['http://localhost:4303', 'http://127.0.0.1:4303'];

export function walletApi(origin: string) {
  if (staging) return gatewayOrigin + '/mock/';
  if (rustPointOrigins.includes(origin)) return rustWalletOrigins[1] + '/mock/';
  return (origin === pointOrigin ? walletOrigin : 'http://127.0.0.1:4203') + '/mock/';
}

export const adminOrigin = staging
  ? 'https://admin-point-staging.asaedrm.com'
  : 'https://admin.asaedrm.com';
export const rustAdminOrigins = ['http://localhost:4304', 'http://127.0.0.1:4304'];
