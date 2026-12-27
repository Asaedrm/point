import { normalized, type Product } from './model';

export const uncategorized = 'Sin categoría';
const tidy = (value: string) => value.trim().replace(/\s+/g, ' ');
export const categoryKey = (value: string) => normalized(tidy(value) || uncategorized);

export function categoryOptions(products: Product[]) {
  const names = new Map<string, string>();
  for (const p of products) {
    if (p.archived) continue;
    const key = categoryKey(p.category);
    if (!names.has(key))
      names.set(key, key === categoryKey(uncategorized) ? uncategorized : tidy(p.category));
  }
  return [...names.values()].sort((a, b) => a.localeCompare(b, 'es-MX'));
}

export function resolveCategory(raw: string, options: string[]) {
  const value = tidy(raw);
  const key = categoryKey(value);
  if (key === categoryKey(uncategorized)) return uncategorized;
  if (value.length > 100 || /\p{Cc}/u.test(value))
    throw Error('Usa hasta 100 caracteres en la categoría.');
  return options.find((c) => categoryKey(c) === key) ?? value;
}

const known: [string, string][] = [
  ['Bebidas', 'agua refresco jugo te soda cerveza'],
  ['Lácteos', 'leche yogur yogurt queso crema mantequilla'],
  ['Botanas', 'papas galletas chocolate cacahuates'],
  ['Panadería', 'pan bolillo concha baguette'],
  ['Abarrotes', 'arroz huevo huevos aceite sal azucar frijol frijoles harina cafe cereal'],
  ['Limpieza', 'detergente cloro suavizante'],
  ['Higiene', 'shampoo champu desodorante'],
  ['Frutas y verduras', 'manzana jitomate aguacate platano'],
];
const firstWord = (name: string) => normalized(name).split(/[^a-z0-9]/)[0];

// A suggestion is never applied without a click. A shop's own vocabulary
// takes precedence over the starter dictionary.
export function suggestCategory(name: string, products: Product[], ignoreId?: number) {
  const word = firstWord(name);
  if (word.length < 2) return '';
  const matches = categoryOptions(
    products.filter(
      (p) =>
        p.id !== ignoreId &&
        categoryKey(p.category) !== categoryKey(uncategorized) &&
        firstWord(p.name) === word,
    ),
  );
  if (matches.length)
    return matches.length === 1 ? resolveCategory(matches[0], categoryOptions(products)) : '';
  const suggestion = known.find(([, words]) => words.split(' ').includes(word))?.[0];
  return suggestion ? resolveCategory(suggestion, categoryOptions(products)) : '';
}
