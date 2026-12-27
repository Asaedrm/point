import { bootstrapApplication } from '@angular/platform-browser';
import { storefrontSlug } from '../../scripts/store-domain';

// Shoppers do not need Wallet credentials, PDF generation, demo fixtures or
// the offline cache of every Wallet asset on their first catalog request.
const isStore = () => !!storefrontSlug(location.origin) || location.hash.startsWith('#tienda/');
const storeMode = isStore();
if (storeMode) {
  void import('./storefront')
    .then(({ StorefrontPage }) => bootstrapApplication(StorefrontPage))
    .catch(console.error);
} else void import('./main').catch(console.error);
window.addEventListener('hashchange', () => {
  if (storeMode || isStore()) location.reload();
});
