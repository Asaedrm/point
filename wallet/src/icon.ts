import { Component, Input } from '@angular/core';
const paths: Record<string, string> = {
  fingerprint:
    'M4 8A9 9 0 0 1 21 12M3 13v-1m3 6c1-2 1-4 1-6a5 5 0 0 1 10 0c0 4-1 7-2 9m-6-1c2-3 2-5 2-8a1 1 0 1 1 2 0c0 4 0 6-2 10m8-4 1-4',
  wallet: 'M20 8H5a2 2 0 1 1 0-4h13v4M3 6v12a2 2 0 0 0 2 2h15V8m1 4h-5a2 2 0 1 0 0 4h5z',
  tickets: 'M5 3l3 2 4-2 4 2 3-2v18l-3-2-4 2-4-2-3 2zM9 9h6M9 13h4',
  chart: 'M4 19v-6m8 6V5m8 14V9',
  profile: 'M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21a8 7 0 0 1 16 0',
  qr: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h3v3h4v4m-7-4v4h3m4-7h.01',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  right: 'm9 6 6 6-6 6',
  left: 'm15 6-6 6 6 6',
  expand: 'M8 3H3v5m13-5h5v5M8 21H3v-5m13 5h5v-5',
  close: 'M6 6l12 12M18 6 6 18',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  check: 'm4 12 5 5 11-11',
  shop: 'M4 11v10h16V11M2 9l3-6h14l3 6q-1 5-5 2-2 3-5 0-3 3-5 0-4 3-5-2ZM10 21v-5h4v5',
  coffee: 'M4 8h13v5a6 6 0 0 1-6 6h-1a6 6 0 0 1-6-6zM17 9h1a3 3 0 0 1 0 6h-1M3 21h16M8 3v2m5-2v2',
  basket: 'M2 10h20l-2.5 10h-15zM6 10l4-7m8 7-4-7M9 14v2m6-2v2',
  health: 'M9 3h6v6h6v6h-6v6H9v-6H3V9h6z',
  headset: 'M3 15v-3a9 9 0 0 1 18 0v3M3 14q0-2 2-2h3v8H5q-2 0-2-2zM21 14q0-2-2-2h-3v8h3q2 0 2-2z',
  home: 'M3 10l9-8 9 8v10h-6v-7H9v7H3z',
  shirt: 'M8 3Q12 10 16 3l6 3-2 5-3-1v11H7V10l-3 1-2-5z',
  point: 'M12 2 2 8l10 6 10-6ZM2 12l10 6 10-6M2 16l10 6 10-6',
  shield: 'M12 2l8 3v6q0 7-8 11-8-4-8-11V5zM8 12l3 3 5-6',
  gift: 'M4 11v10h16V11M2 7h20v4H2zM12 7v14M12 7Q5-3 5 4q0 3 7 3Q19-3 19 4q0 3-7 3',
  phone: 'M7 2h10q2 0 2 2v16q0 2-2 2H7q-2 0-2-2V4q0-2 2-2ZM11 18h2',
  plus: 'M12 5v14M5 12h14',
  sync: 'M4 10a8 8 0 0 1 14-4l2 3m0-6v6h-6m6 5a8 8 0 0 1-14 4l-2-3m0 6v-6h6',
};
@Component({
  selector: 'wi',
  template:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path [attr.d]="paths[name]"/></svg>',
  styles: [':host,svg{width:1em;height:1em;display:block;flex:none}'],
})
export class WalletIcon {
  @Input() name = '';
  paths = paths;
}
