import { expect, test } from 'bun:test';
import {
  normalizeShopName,
  plausibleShopName,
  conversion,
  contrastingText,
  publicShopUrl,
  type ShopSetup,
} from '../src/app/shop-model';
import { validPicture } from '../src/app/shop-image';
import { PaymentDraft, type PendingTerminal } from '../src/app/payment-draft';

test('Dominio de la sucursal y QR de Wallet coinciden con el registro de la tienda', () => {
  const slug = normalizeShopName('Café / el Niño #67');
  expect(slug).toBe('cafeelnino67');
  expect(plausibleShopName(slug)).toBeTrue();
  for (const value of ['', 'ab', 'tëst', 'uno-dos', 'a'.repeat(49)])
    expect(plausibleShopName(value)).toBeFalse();
  const code = 'a'.repeat(32);
  const record: ShopSetup = {
    plan: 'Plus',
    status: 'active',
    version: 2,
    slug,
    code,
    url: 'https://' + slug + '.cobrario.com/',
  };
  expect(publicShopUrl(record)).toBe(record.url);
  const wallet = 'https://wallet.cobrario.com/#tienda/' + code;
  expect(publicShopUrl({ ...record, url: wallet })).toBe(wallet);
  for (const url of [
    'https://cafe.cobrario.com/',
    'https://api.cobrario.com/',
    wallet + '6',
    'https://' + slug + '.cobrario.com/login',
    'http://localhost:4303/#tienda/' + code,
  ])
    expect(publicShopUrl({ ...record, url })).toBe('');
  for (const unsafe of ['caja', 'wallet', 'admin', 'api', 'soporte', 'pagos'])
    expect(publicShopUrl({ ...record, slug: unsafe, url: 'https://' + unsafe + '.cobrario.com/' })).toBe(
      '',
    );
});
test('Contraste, conversión y ausencia de visitas', () => {
  expect(contrastingText('#000000')).toBe('#ffffff');
  expect(contrastingText('#FFFFFF')).toBe('#000000');
  const row = { visits: 0, orders: 3, completed: 1, sales: 2500 };
  expect(conversion(row)).toBeNull();
  expect(conversion({ ...row, visits: 12 })).toBe(0.25);
});
test('Rechaza archivos vacíos, formatos desconocidos y dimensiones excesivas antes de decodificar', () => {
  const image = new DataView(new ArrayBuffer(34));
  expect(validPicture(new DataView(new ArrayBuffer(4)))).toBeFalse();
  expect(validPicture(image)).toBeFalse();
  image.setUint32(0, 0x89504e47);
  image.setUint32(4, 0x0d0a1a0a);
  image.setUint32(12, 0x49484452);
  image.setUint32(16, 4000);
  image.setUint32(20, 4000);
  expect(validPicture(image)).toBeTrue();
  image.setUint32(20, 4001);
  expect(validPicture(image)).toBeFalse();
  image.setUint32(16, 0);
  expect(validPicture(image)).toBeFalse();
});
test('Recuperar una terminal exige el mismo ticket, monto y orden de artículos', () => {
  const first = { id: 1, qty: 3, price: 1600 },
    second = { id: 2, qty: 1, price: 2000 };
  const pending: PendingTerminal = {
    attempt: 'a'.repeat(32),
    amount: 6800,
    order: 'sandbox',
    created: Date.now(),
    state: 'approved',
    lines: [second, first],
  };
  const names = [
    { id: 1, name: 'Leche' },
    { id: 2, name: 'Pan' },
  ];
  for (const cart of [
    [first, second],
    [first],
    [second, { ...first, qty: 2 }],
    [second, { ...first, price: 1200 }],
  ]) {
    const draft = new PaymentDraft(pending.amount);
    draft.pendingOrder(pending, cart, names);
    expect(draft.pending?.matches).toBeFalse();
    expect(draft.pending?.lines[0].name).toBe('Leche');
    expect(draft.ready).toBeFalse();
    expect(draft.order).toBeUndefined();
  }
  const draft = new PaymentDraft(pending.amount);
  draft.pendingOrder(pending, pending.lines, names);
  expect(draft.ready).toBeTrue();
  expect(draft.method).toBe('Tarjeta');
  expect(draft.order).toBe(pending.order);
  expect(draft.attempt).toBe(pending.attempt);
  draft.checkingTerminal = true;
  expect(draft.ready).toBeFalse();
});
