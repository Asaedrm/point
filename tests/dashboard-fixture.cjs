// Same contract as GET insights?kind=dashboard on an empty branch.
module.exports = function emptyDashboard(request) {
  const params = new URL(request.url()).searchParams;
  if (params.get('kind') !== 'dashboard') throw Error('Informe no previsto en esta prueba');
  const days = Number(params.get('days'));
  if (![7, 14, 30].includes(days)) throw Error('Periodo no previsto en esta prueba');
  const at = new Date().setHours(0, 0, 0, 0);
  return {
    date: new Date().toISOString().slice(0, 10),
    count: 0,
    total: 0,
    leaders: [],
    stats: Object.fromEntries(
      ['today', 'week', 'month', 'average'].map((k) => [k, { value: 0, prior: 0, pct: null }]),
    ),
    points: Array.from({ length: days }, (_, i) => ({
      at: at - (days - 1 - i) * 86400000,
      now: 0,
      previous: 0,
    })),
    payments: ['Efectivo', 'Tarjeta', 'Transferencia', 'NFC'].map((method) => ({
      method,
      value: 0,
      pct: 0,
    })),
  };
};
