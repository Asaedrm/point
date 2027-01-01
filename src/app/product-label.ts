// These are editing aids only. The stored name stays compatible with existing
// inventories, tickets, backups and the shared catalog. Keep in sync with Flutter.
const measure =
  /(?:^|\s)(\d+(?:[.,]\d+)?)\s*(mililitros?|ml|centilitros?|cl|litros?|lts?|l|miligramos?|mg|kilogramos?|kilos?|kg|gramos?|grs?|g|piezas?|pzas?)\b/gi;
const ambiguous =
  /\d\s*[x×*]\s*\d|\d\s*(?:pzas?|piezas?|botellas?|latas?|packs?)\s+(?:de\s+)?\d|\b(?:multipack|packs?|modelos?|model|serie)\b/i;

function unitSymbol(unit: string, amount: string) {
  if (unit.startsWith('p')) return /^0*1([.,]0+)?$/.test(amount) ? 'pza' : 'pzas';
  if (unit.startsWith('k')) return 'kg';
  if (unit.startsWith('g')) return 'g';
  if (unit.startsWith('l')) return 'L';
  if (unit.startsWith('c')) return 'cl';
  return unit === 'mg' || unit.startsWith('milig') ? 'mg' : 'ml';
}

function sizes(text: string) {
  return [...text.matchAll(measure)]
    .filter((m) => !/^\dG$/.test(m[0].trim()))
    .map((m) => {
      const symbol = unitSymbol(m[2].toLowerCase(), m[1]);
      // Compare decimal quantities exactly, without rounding or losing the user's separator.
      const power = { ml: 0, cl: 1, L: 3, kg: 6, g: 3, mg: 0, pza: 0, pzas: 0 }[symbol];
      const family = ['L', 'cl', 'ml'].includes(symbol)
        ? 'volume'
        : symbol.startsWith('p')
          ? 'count'
          : 'mass';
      const parts = m[1].split(/[.,]/);
      const digits = parts.join('').replace(/^0+/, '');
      const significant = digits.replace(/0+$/, '');
      const exponent = power + digits.length - significant.length - (parts[1]?.length ?? 0);
      return {
        start: m.index!,
        end: m.index! + m[0].length,
        label: m[1] + ' ' + symbol,
        empty: !digits,
        key: [family, significant, exponent].join('/'),
      };
    });
}

export function composeLabel(input: string, extra = '') {
  let name = input.trim(),
    presentation = extra.trim();
  if (!name) throw Error('Escribe el nombre del producto.');
  if (/[\x00-\x1f\x7f-\x9f]/.test(input + extra)) throw Error('Usa solo caracteres imprimibles.');
  if (presentation.length > 40) throw Error('Usa hasta 40 caracteres para la presentación.');
  const inName = sizes(name).filter((m) => !m.empty),
    inExtra = sizes(presentation);
  const single = inName[0],
    other = inExtra[0];
  const exact = inExtra.length === 1 && other.start === 0 && other.end === presentation.length;
  if (exact) {
    if (other.empty) throw Error('La presentación debe ser mayor que cero.');
    presentation = other.label;
  }
  const canSplit =
    inName.length === 1 && single.start > 0 && single.end === name.length && !ambiguous.test(name);
  if (inName.length && inExtra.length) {
    if (inName.length !== 1 || inExtra.length !== 1 || single.key !== other.key)
      throw Error('El nombre ya incluye una medida. Deja la cantidad solo en Presentación.');
    if (canSplit) name = name.slice(0, single.start).trimEnd();
    else if (exact) presentation = '';
    else throw Error('Escribe la medida en un solo campo.');
  } else if (canSplit) {
    const combined = (single.label + ' ' + presentation).trim();
    if (combined.length <= 40) {
      presentation = combined;
      name = name.slice(0, single.start).trimEnd();
    }
  }
  if (presentation.length > 40) throw Error('Usa hasta 40 caracteres para la presentación.');
  const value = presentation ? name + ' ' + presentation : name;
  if (value.length > 100)
    throw Error('El nombre y la presentación juntos admiten hasta 100 caracteres.');
  return { name, presentation, value };
}

export function splitLabel(input: string) {
  try {
    const { name, presentation } = composeLabel(input);
    return { name, presentation };
  } catch {
    // Preserve even a legacy name that cannot be normalized within the limit.
    return { name: input, presentation: '' };
  }
}
export function productLabel(input: string, extra = '') {
  return composeLabel(input, extra).value;
}
