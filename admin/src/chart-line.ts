// Interpolación cúbica sin sobrepasar los extremos de cada intervalo.
export function line(values: number[], min: number, max: number) {
  const step = 600 / (values.length - 1);
  const points = values.map((v) => (200 * (max - v)) / (max - min || 1));
  return points
    .map((y, i) => {
      if (!i) return 'M0 ' + y;
      const x = i * step,
        prev = points[i - 1];
      const slope = (j: number) => {
        const a = points[j] - points[j - 1],
          b = points[j + 1] - points[j];
        return a * b > 0 ? Math.sign(a) * Math.min(Math.abs(a), Math.abs(b)) : 0;
      };
      return [
        'C',
        x - step * 0.66,
        prev + slope(i - 1) / 3,
        x - step * 0.34,
        y - slope(i) / 3,
        x,
        y,
      ].join(' ');
    })
    .join(' ');
}
