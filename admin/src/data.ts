// Todas las cantidades monetarias están en centavos de MXN. La demo toma una
// instantánea al abrirse y conserva los mismos importes al recargar durante el día.
export const plans = ['Esencial', 'Pro', 'Plus'] as const;
export const methods = ['Tarjeta', 'Efectivo', 'Transferencia', 'NFC'] as const;
export const channels = ['Caja', 'Tienda en línea', 'WhatsApp'] as const;
export type Days = 7 | 30 | 90;

export interface Merchant {
  id: string;
  name: string;
  city: string;
  category: string;
  branches: number;
  tills: number;
  plan: (typeof plans)[number];
  fee: number;
  owner: string;
  since: number;
  suspended: boolean;
}

export interface Sale {
  id: string;
  merchantId: string;
  at: number;
  total: number;
  method: (typeof methods)[number];
  branch: string;
  till: string;
  walletId?: string;
  orderId?: string;
  channel: (typeof channels)[number];
  status: 'Completada' | 'Devuelta';
}

export interface Totals {
  volume: number;
  transactions: number;
  ticket: number;
  wallets: number;
  walletTickets: number;
  orders: number;
  refunds: number;
  refunded: number;
  active: number;
  newMerchants: number;
  mrr: number;
}

type Breakdown = { name: string; amount: number; count: number };

export interface Period extends Totals {
  start: number;
  end: number;
  daily: (Totals & { at: number })[];
  sales: Sale[];
  methods: Breakdown[];
  channels: Breakdown[];
}

export interface Report {
  current: Period;
  previous: Period;
  byMerchant: (Merchant & { current: Totals; previous: Totals })[];
}

const now = new Date();
function midnight(daysAgo: number) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo).getTime();
}

const branches = ['Centro', 'Norte', 'Sur', 'Poniente'];
const tillName = (index: number) => 'Caja 0' + (index + 1);
const fees = { Esencial: 34900, Pro: 69900, Plus: 129900 };

const products = {
  Despensa: [
    'Avena 500 g',
    'Pan integral',
    'Café de grano',
    'Leche entera 1 L',
    'Huevo 12 pzas.',
    'Aceite 1 L',
    'Frijol negro 1 kg',
    'Arroz 1 kg',
  ],
  Comida: [
    'Latte de vainilla',
    'Croissant',
    'Espresso doble',
    'Té verde',
    'Panqué',
    'Capuchino',
    'Galleta de avena',
    'Sándwich de pavo',
  ],
  Salud: [
    'Protector solar',
    'Gel de manos',
    'Jabón neutro',
    'Gasas',
    'Cepillo dental',
    'Agua micelar',
    'Crema de manos',
    'Pasta dental',
  ],
  Tecnología: [
    'Audífonos inalámbricos',
    'Teclado USB',
    'Mouse óptico',
    'Adaptador USB',
    'Cable HDMI',
    'Cargador',
    'Memoria USB',
    'Funda de celular',
  ],
  Hogar: [
    'Lámpara de escritorio',
    'Juego de toallas',
    'Cojín',
    'Maceta',
    'Sábana',
    'Vela aromática',
    'Portarretrato',
    'Jarrón',
  ],
  Ropa: [
    'Playera de algodón',
    'Camisa de lino',
    'Sudadera',
    'Pantalón',
    'Cinturón',
    'Gorra',
    'Calcetines',
    'Blusa de algodón',
  ],
};

// Nombre, ciudad, giro, titular, antigüedad en días, sucursales, plan y suspensión inicial.
const stores: [
  string,
  string,
  keyof typeof products,
  string,
  number,
  number,
  Merchant['plan'],
  boolean?,
][] = [
  ['Mercado Oliva', 'Ciudad de México', 'Despensa', 'Ana Martínez', 528, 4, 'Plus'],
  ['Café Bruma', 'Guadalajara', 'Comida', 'Omar Luna', 467, 4, 'Plus'],
  ['Farmacia Vital', 'Monterrey', 'Salud', 'Sofía Cruz', 338, 3, 'Plus'],
  ['Nodo Digital', 'Ciudad de México', 'Tecnología', 'Diego Soto', 309, 2, 'Pro'],
  ['Casa Lino', 'Puebla', 'Hogar', 'Elena Reyes', 256, 2, 'Pro'],
  ['Estudio Sur', 'Mérida', 'Ropa', 'Regina Fuentes', 234, 2, 'Pro'],
  ['La Alacena', 'Querétaro', 'Despensa', 'Luis Ibarra', 228, 3, 'Plus'],
  ['Café Ámbar', 'Oaxaca', 'Comida', 'Laura Ríos', 211, 2, 'Pro'],
  ['Botica Central', 'León', 'Salud', 'Pedro Paz', 209, 1, 'Pro'],
  ['Textil Nube', 'Puebla', 'Ropa', 'Jorge León', 198, 1, 'Esencial'],
  ['Trigo y Sal', 'Tijuana', 'Comida', 'Nora Ruiz', 187, 2, 'Pro'],
  ['Casa Sauce', 'Morelia', 'Hogar', 'Alicia Mata', 185, 1, 'Esencial'],
  ['Abarrotes Sol', 'Mérida', 'Despensa', 'Andrés Robles', 181, 1, 'Esencial', true],
  ['Punto Naranja', 'Guadalajara', 'Tecnología', 'Carlos Herrera', 172, 1, 'Pro'],
  ['Loma Verde', 'Monterrey', 'Despensa', 'Rosa García', 152, 2, 'Pro'],
  ['Azul Estudio', 'Toluca', 'Ropa', 'Paola Ortiz', 141, 1, 'Esencial'],
  ['Cosecha Local', 'Oaxaca', 'Despensa', 'Mariana Vela', 122, 1, 'Esencial'],
  ['Taller Arena', 'Querétaro', 'Hogar', 'Óscar Rojas', 106, 1, 'Esencial', true],
  ['Pan de Barrio', 'León', 'Comida', 'Mateo Peña', 89, 1, 'Esencial'],
  ['Pixel Norte', 'Chihuahua', 'Tecnología', 'Roberto Lara', 63, 1, 'Esencial'],
  ['Farmacia Alba', 'Puebla', 'Salud', 'Miguel Pardo', 38, 1, 'Pro'],
  ['Menta Café', 'Tijuana', 'Comida', 'Claudia Neri', 24, 1, 'Esencial'],
  ['La Despensa', 'Ciudad de México', 'Despensa', 'David Torres', 15, 2, 'Pro'],
  ['Bazar Nopal', 'Guadalajara', 'Ropa', 'Diana Sáenz', 4, 1, 'Esencial'],
];

export const merchants: Merchant[] = stores.map(
  ([name, city, category, owner, age, branches, plan, suspended = false], i) => ({
    id: 'COM-' + (1001 + i),
    name,
    city,
    category,
    owner,
    since: midnight(age),
    branches,
    tills: branches * (plan === 'Esencial' ? 1 : 2),
    plan,
    fee: fees[plan],
    suspended,
  }),
);

function randomSequence(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

const sampleStock = randomSequence(27);
export const inventory = merchants.flatMap((m, i) =>
  branches.slice(0, m.branches).flatMap((branch) =>
    products[stores[i][2]].map((product, index) => ({
      merchantId: m.id,
      branch,
      product,
      sku: 'SKU-' + (10001 + i * 10 + index),
      stock: sampleStock() < 0.05 ? 0 : 1 + Math.floor(sampleStock() * 65),
      min: 6 + index,
      cost: (index + 2) * (m.category === 'Tecnología' ? 4200 : 780),
    })),
  ),
);

// Los dos comercios suspendidos inicialmente dejaron de operar hace siete días.
// Una acción en el panel solo modifica el estado actual, nunca los cortes históricos.
const pausedAt = midnight(7);
function trading(m: Merchant, at: number) {
  return m.since <= at && (!m.suspended || at < pausedAt);
}

const typicalTicket = { Despensa: 295, Comida: 175, Salud: 275, Tecnología: 660, Hogar: 360, Ropa: 325 };
function generateSales(): Sale[] {
  const random = randomSequence(203);
  const result: Sale[] = [];
  for (let ago = 179; ago >= 0; ago--) {
    const start = midnight(ago);
    const end = ago === 0 ? +now : midnight(ago - 1) - 1;
    // Variación estacional más un crecimiento gradual de la actividad.
    const demand = 1.05 - ago * 0.0019 + 0.145 * Math.cos(ago * 0.94) + 0.075 * Math.cos(ago * 1.7);
    for (const [i, m] of merchants.entries()) {
      if (!trading(m, start)) continue;
      const average = typicalTicket[stores[i][2]];
      const count = Math.round((i < 3 ? 26 : 12) * m.branches * demand * (0.72 + random() * 0.56));
      for (let n = 0; n < count; n++) {
        const id = 100001 + result.length;
        const pay = random();
        const source = random();
        const channel = channels[source < 0.81 ? 0 : source < 0.94 ? 1 : 2];
        result.push({
          id: 'VT-' + id,
          merchantId: m.id,
          at: start + Math.floor(random() * (end - start + 1)),
          total: 50 * Math.round(average * (0.45 + 3.1 * random())),
          method: methods[pay < 0.46 ? 0 : pay < 0.8 ? 1 : pay < 0.93 ? 2 : 3],
          branch: branches[Math.floor(random() * m.branches)],
          till: tillName(Math.floor((random() * m.tills) / m.branches)),
          walletId: random() < 0.38 ? 'W-' + (10001 + Math.floor(random() * 13000)) : undefined,
          orderId: channel === 'Caja' ? undefined : 'PD-' + id,
          channel,
          status: random() < 0.018 ? 'Devuelta' : 'Completada',
        });
      }
    }
  }
  return result.sort((a, b) => b.at - a.at);
}
export const sales = generateSales();

export function branchReport(merchant: Merchant, period: Period) {
  const rows = period.sales.filter((s) => s.merchantId === merchant.id && s.status === 'Completada');
  function summary(name: string, rows: Sale[]) {
    return { name, count: rows.length, volume: rows.reduce((sum, s) => sum + s.total, 0) };
  }
  return branches.slice(0, merchant.branches).map((name) => {
    const branch = rows.filter((s) => s.branch === name);
    const tills = Array.from({ length: merchant.tills / merchant.branches }, (_, i) =>
      summary(
        tillName(i),
        branch.filter((s) => s.till === tillName(i)),
      ),
    );
    return { ...summary(name, branch), tills };
  });
}

function totals(
  rows: Sale[],
  scope: Merchant[],
  start: number,
  end: number,
  suspended: Set<string>,
): Totals {
  let volume = 0,
    transactions = 0,
    walletTickets = 0,
    orders = 0,
    refunds = 0,
    refunded = 0;
  const wallets = new Set<string>();
  for (const sale of rows) {
    if (sale.status === 'Devuelta') {
      refunds++;
      refunded += sale.total;
      continue;
    }
    transactions++;
    volume += sale.total;
    if (sale.walletId) {
      wallets.add(sale.walletId);
      walletTickets++;
    }
    if (sale.orderId) orders++;
  }
  const active = scope.filter((m) => (end === +now ? !suspended.has(m.id) : trading(m, end)));
  return {
    volume,
    transactions,
    ticket: transactions ? Math.round(volume / transactions) : 0,
    wallets: wallets.size,
    walletTickets,
    orders,
    refunds,
    refunded,
    active: active.length,
    newMerchants: scope.filter((m) => m.since >= start && m.since <= end).length,
    mrr: active.reduce((sum, m) => sum + m.fee, 0),
  };
}

function breakdown(rows: Sale[], key: 'method' | 'channel', names: readonly string[]): Breakdown[] {
  return names.map((name) => {
    const matches = rows.filter((s) => s[key] === name && s.status === 'Completada');
    return { name, count: matches.length, amount: matches.reduce((sum, s) => sum + s.total, 0) };
  });
}

export function report(days: Days, merchantId: string, suspended: Set<string>): Report {
  const scope = merchants.filter((m) => !merchantId || m.id === merchantId);
  const cutoff = midnight(days * 2 - 1);
  const rows = sales.filter((s) => s.at >= cutoff && (!merchantId || s.merchantId === merchantId));

  function period(offset: number): Period {
    const start = midnight(offset + days - 1);
    const end = offset === 0 ? +now : midnight(offset - 1) - 1;
    const list = rows.filter((s) => s.at >= start && s.at <= end);
    // Los tickets ya están en orden descendente. Un único recorrido basta
    // para reagruparlos en días locales, aun si cambia el horario de verano.
    let cursor = list.length;
    const daily = Array.from({ length: days }, (_, i) => {
      const ago = days + offset - 1 - i;
      const at = midnight(ago);
      const until = ago ? midnight(ago - 1) - 1 : +now;
      const last = cursor;
      while (cursor && list[cursor - 1].at <= until) cursor--;
      return { at, ...totals(list.slice(cursor, last), scope, at, until, suspended) };
    });
    return {
      start,
      end,
      daily,
      sales: list,
      methods: breakdown(list, 'method', methods),
      channels: breakdown(list, 'channel', channels),
      ...totals(list, scope, start, end, suspended),
    };
  }

  const current = period(0);
  const previous = period(days);
  function perMerchant(period: Period) {
    const groups = new Map(scope.map((m) => [m.id, [] as Sale[]]));
    for (const sale of period.sales) groups.get(sale.merchantId)?.push(sale);
    return (m: Merchant) => totals(groups.get(m.id) ?? [], [m], period.start, period.end, suspended);
  }
  const latest = perMerchant(current);
  const prior = perMerchant(previous);
  const byMerchant = scope
    .map((m) => ({
      ...m,
      suspended: suspended.has(m.id),
      current: latest(m),
      previous: prior(m),
    }))
    .sort((a, b) => b.current.volume - a.current.volume);
  return { current, previous, byMerchant };
}
