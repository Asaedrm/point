import { invoke, isTauri } from '@tauri-apps/api/core';

export async function posterImage(url: string, shop: string) {
  const [{ default: QR }, response] = await Promise.all([import('qrcode'), fetch('cartel.svg')]);
  const svg = await response.text();
  if (!svg.includes('__MODULES__')) throw Error();
  const m = QR.create(url, { errorCorrectionLevel: 'M' }).modules;
  let path = '';
  for (let y = 0; y < m.size; y++) {
    for (let x = 0; x < m.size;) {
      if (!m.get(y, x)) {
        x++;
        continue;
      }
      const left = x;
      while (x < m.size && m.get(y, x)) x++;
      path += 'M' + left + ' ' + y + 'h' + (x - left) + 'v1H' + left + 'Z';
    }
  }
  const label = shop.trim().replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const result = svg
    .replace('__MODULES__', path)
    .replace('__SCALE__', String(200 / m.size))
    .replace('__SIZE__', String(Math.min(13, 340 / Math.max(1, shop.length))))
    .replace('__SHOP__', () => label);
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(result);
}

export async function printPoster() {
  if (isTauri() && navigator.userAgent.includes('Macintosh')) await invoke('print_poster');
  else window.print();
}
