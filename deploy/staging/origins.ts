// Replaces src/wallet-origins.ts only when building the isolated staging gateway.
export const stagingImage = true;
export const appOrigin = 'https://app.cobrario.com';
export const legacyPointOrigin = 'https://caja.cobrario.com';
export const pointOrigin = appOrigin;
export const walletOrigin = 'https://wallet.cobrario.com';
export const adminOrigin = 'https://admin.cobrario.com';
export const gatewayOrigin = 'https://api.cobrario.com';
// Keep existing installations able to sync pending operations during the move.
export const releasePointOrigins = [
  pointOrigin,
  legacyPointOrigin,
  'https://point.asaedrm.com',
  'https://point-staging.asaedrm.com',
];
export const releaseAdminOrigins = [adminOrigin];
export const releaseWalletOrigins = [walletOrigin, 'https://wallet-staging.asaedrm.com'];
export const rustPointOrigins: string[] = [];
export const rustAdminOrigins: string[] = [];
export const rustWalletOrigins: string[] = [];
