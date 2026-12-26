declare const POINT_STAGING: boolean;
export const staging = typeof POINT_STAGING !== 'undefined' && POINT_STAGING;

export function setPageTitle(title: string) {
  document.title = staging ? 'Staging · ' + title : title;
}
