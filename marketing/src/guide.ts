const filters = document.querySelector<HTMLFormElement>('#filters')!;
const query = filters.querySelector<HTMLInputElement>('#find')!;
const area = filters.querySelector<HTMLSelectElement>('#area')!;
const app = filters.querySelector<HTMLSelectElement>('#app')!;
const tier = filters.querySelector<HTMLSelectElement>('#tier')!;
const output = filters.querySelector<HTMLOutputElement>('#match-count')!;
const empty = document.querySelector<HTMLElement>('#empty')!;
const normalize = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
const filler = new Set([
  'como',
  'hacer',
  'el',
  'la',
  'los',
  'las',
  'un',
  'una',
  'de',
  'en',
  'al',
  'para',
]);
const entries = Array.from(document.querySelectorAll<HTMLDetailsElement>('#topics details'), (group) => {
  const count = group.querySelector('summary small')!;
  const rows = Array.from(group.querySelectorAll('li'), (row) => ({
    row,
    terms: normalize(row.textContent + ' ' + (row.dataset.keywords ?? '')),
    apps: row.dataset.apps!.split('|'),
    minimum: Number(row.dataset.tier),
  }));
  return { group, rows, count };
});
function search() {
  const words = normalize(query.value)
    .replace(/[¿?¡!.,]/g, '')
    .split(/\s+/)
    .filter((word) => !filler.has(word));
  const filtered = !!(query.value.trim() || area.value || app.value || tier.value);
  let matches = 0;
  for (const { group, rows, count } of entries) {
    const skip = area.value && area.value !== group.dataset.group;
    let found = 0;
    for (const { row, terms, apps, minimum } of rows) {
      row.hidden =
        !!skip ||
        !words.every((word) => terms.includes(word)) ||
        (!!tier.value && (minimum < 0 || minimum > Number(tier.value))) ||
        (!!app.value && !apps.includes(app.value));
      if (!row.hidden) found++;
    }
    matches += found;
    group.hidden = found === 0;
    group.open = filtered && found > 0;
    count.textContent = String(found);
  }
  output.value = matches === 1 ? '1 resultado' : matches + ' resultados';
  empty.hidden = matches > 0;
}
filters.addEventListener('submit', (event) => event.preventDefault());
filters.addEventListener('input', search);
filters.addEventListener('reset', () => {
  queueMicrotask(search);
  query.focus();
});
filters.hidden = false;
search();
