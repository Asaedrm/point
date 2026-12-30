declare const POINT_STAGING: boolean;
declare const POINT_RELEASE: boolean;
export const staging = typeof POINT_STAGING !== 'undefined' && POINT_STAGING;

export const production = !staging && typeof POINT_RELEASE !== 'undefined' && POINT_RELEASE;
export const posProfileHeaders: Record<string, string> = production
  ? { 'X-Point-Environment': 'production' }
  : staging ? { 'X-Point-Environment': 'staging' } : {};

export function setPageTitle(title: string) {
  document.title = staging ? 'Staging · ' + title : title;
}
