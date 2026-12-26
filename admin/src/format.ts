const peso = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
const rounded = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 0 });
const day = new Intl.DateTimeFormat('es-MX', { month: 'short', day: 'numeric' });
const hour = new Intl.DateTimeFormat('es-MX', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

export const number = (value: number) => rounded.format(value);
export const money = (cents: number) => peso.format(cents / 100);
export const whole = (cents: number) => '$' + number(cents / 100);
export const date = (at: number) => day.format(at);
export const time = (at: number) => hour.format(at);
export const stamp = (at: number) => date(at) + ' · ' + time(at);
export const normalize = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
export const change = (now: number, before: number) =>
  before ? Math.round(((now - before) * 1000) / before) / 10 : now ? null : 0;
export const initials = (text: string) =>
  text
    .split(' ')
    .slice(0, 2)
    .map((word) => word[0])
    .join('');
export function download(name: string, rows: (string | number)[][]) {
  const data = rows
    .map((row) => row.map((value) => '"' + String(value).replaceAll('"', '""') + '"').join(','))
    .join('\r\n');
  const url = URL.createObjectURL(new Blob(['\uFEFF', data], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'point-' + name + '.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
