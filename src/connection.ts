import { gatewayOrigin } from './wallet-origins';
import { staging } from './build-profile';

declare const POINT_RELEASE: boolean;
export const release = staging || (typeof POINT_RELEASE !== 'undefined' && POINT_RELEASE);
export const gateway = release
  ? gatewayOrigin
  : 'http://' + (location.hostname === 'localhost' ? 'localhost' : '127.0.0.1') + ':4303';
export const posApi = gateway + '/api/pos/';
// Wallet normally serves its API from the same host. Staging has a dedicated gateway.
export const buyerApi = staging ? gateway + '/mock/' : '/mock/';
export const connectedWallet = release || location.port === '4303';
