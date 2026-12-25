import { WalletTicket } from './types';
export const brands: Record<string, { bg: string; ink: string; icon: string }> = {
  market: { bg: '#e1f5dc', ink: '#227446', icon: 'basket' },
  cafe: { bg: '#ffead8', ink: '#ac501d', icon: 'coffee' },
  health: { bg: '#dceeff', ink: '#206ac9', icon: 'health' },
  tech: { bg: '#eae7fc', ink: '#6051bb', icon: 'headset' },
  home: { bg: '#ffefc1', ink: '#926007', icon: 'home' },
  style: { bg: '#fce4ea', ink: '#ad375a', icon: 'shirt' },
  point: { bg: '#e5ecff', ink: '#2c57d9', icon: 'shop' },
};
export function samples(now = new Date()) {
  const data: WalletTicket[] = [];
  function add(
    days: number,
    hour: number,
    brand: string,
    shop: string,
    category: string,
    method: string,
    items: [string, number, number][],
    points = 0,
    warranty = 0,
  ) {
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, hour, 12 + data.length);
    const id = 8472 - 137 * data.length;
    data.push({
      id,
      ref: 'sample-' + id,
      at: Math.min(+at, +now - 360000),
      shop,
      category,
      method,
      brand,
      box: 'Caja 01',
      lines: items.map(([name, qty, price]) => ({ name, qty, price })),
      points,
      warranty: warranty ? +at + warranty * 86400000 : 0,
      credited: 0,
      returned: false,
      sample: true,
    });
  }
  add(
    0,
    10,
    'market',
    'Mercado Oliva',
    'Despensa',
    'Tarjeta',
    [
      ['Huevo blanco · 12 piezas', 1, 4800],
      ['Pan integral', 1, 5250],
      ['Leche entera 1 L', 2, 2850],
      ['Café de grano 250 g', 1, 12900],
    ],
    28,
  );
  add(
    1,
    17,
    'cafe',
    'Café Bruma',
    'Comida',
    'Efectivo',
    [
      ['Latte de vainilla', 1, 6800],
      ['Croissant de almendra', 1, 5400],
    ],
    12,
  );
  add(2, 12, 'health', 'Farmacia Vital', 'Salud', 'Tarjeta', [
    ['Protector solar 50 FPS', 1, 23900],
    ['Gel de manos', 2, 2750],
  ]);
  add(
    3,
    10,
    'tech',
    'Nodo Digital',
    'Tecnología',
    'Transferencia',
    [['Audífonos inalámbricos', 1, 84900]],
    84,
    365,
  );
  add(4, 11, 'home', 'Casa Lino', 'Hogar', 'Tarjeta', [['Lámpara de escritorio', 1, 41550]], 0, 180);
  add(
    6,
    9,
    'market',
    'Mercado Oliva',
    'Despensa',
    'Efectivo',
    [
      ['Manzanas 1 kg', 1, 6800],
      ['Aceite 1 L', 1, 5400],
      ['Frijol negro 1 kg', 1, 4150],
    ],
    16,
  );
  add(9, 16, 'style', 'Estudio Sur', 'Ropa', 'Tarjeta', [['Playera de algodón', 2, 21000]]);
  add(15, 11, 'cafe', 'Café Bruma', 'Comida', 'Efectivo', [['Espresso doble', 2, 4900]], 9);
  add(
    25,
    12,
    'market',
    'Mercado Oliva',
    'Despensa',
    'Efectivo',
    [
      ['Avena 500 g', 2, 4200],
      ['Granola 1 kg', 1, 10800],
    ],
    19,
  );
  add(
    31,
    17,
    'tech',
    'Nodo Digital',
    'Tecnología',
    'Tarjeta',
    [['Teclado inalámbrico', 1, 75900]],
    75,
    180,
  );
  add(34, 14, 'home', 'Casa Lino', 'Hogar', 'Tarjeta', [['Juego de toallas', 1, 37900]]);
  return data;
}
