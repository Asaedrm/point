import { storefrontSlug } from '../../scripts/store-domain';

export type ShopProfile = {
  description: string;
  color: string;
  hours: string;
  location: string;
  contact: string;
  logo: string;
  cover: string;
};
export const blankProfile = (): ShopProfile => ({
  description: '',
  color: '#2859eb',
  hours: '',
  location: '',
  contact: '',
  logo: '',
  cover: '',
});
export const statuses = {
  active: 'Activa',
  inactive: 'Pausada',
  unpublished: 'Sin publicar',
  grace: 'En gracia',
  expired: 'Plus vencido',
  suspended: 'Suspendida',
};
export type ShopStatus = keyof typeof statuses;
export type ShopSetup = {
  plan: string;
  until?: number | null;
  status: ShopStatus;
  slug?: string | null;
  code?: string | null;
  version: number;
  renameAfter?: number | null;
  profile?: ShopProfile | null;
  url?: string;
  fallback?: string;
};
export type Counts = { visits: number; orders: number; completed: number; sales: number };
export type Comparison = { current: Counts; previous: Counts };
export type ShopStats = Comparison & {
  branches: (Comparison & { id: string; name: string })[];
  products: { id: number; name: string; views: number }[];
};
export const normalizeShopName = (value: string) =>
  value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[^a-z0-9]/g, '');
export const plausibleShopName = (value: string) => /^[a-z0-9]{3,48}$/.test(value);
export const conversion = (stats: Counts) => (stats.visits > 0 ? stats.orders / stats.visits : null);

// Text over merchant colors needs to remain legible in both light and dark themes.
export function contrastingText(hex: string) {
  const channels = /^#[a-f\d]{6}$/i.test(hex) ? hex.slice(1) : '2859eb';
  const [r, g, b] = channels.match(/../g)!.map((val) => {
    const v = parseInt(val, 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#000000' : '#ffffff';
}
export function publicShopUrl(shop: ShopSetup, allowLocal = false) {
  if (
    !shop.slug ||
    storefrontSlug('https://' + shop.slug + '.cobrario.com') !== shop.slug ||
    !shop.code ||
    !/^[a-f0-9]{32}$/.test(shop.code) ||
    !shop.url
  )
    return '';
  const exact = 'https://' + shop.slug + '.cobrario.com/';
  const path = '/#tienda/' + shop.code;
  if (shop.url === exact || shop.url === 'https://wallet.cobrario.com' + path) return shop.url;
  if (
    allowLocal &&
    ['http://127.0.0.1:4303', 'http://localhost:4303'].some((origin) => shop.url === origin + path)
  )
    return shop.url;
  return '';
}
