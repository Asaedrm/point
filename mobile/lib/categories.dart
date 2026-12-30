const uncategorized = 'Sin categoría';

// Keep the spelling used by this branch. The POS validates 100 UTF-16 units.
final _space = RegExp(r'\s+');
final _control = RegExp(r'[\x00-\x1f\x7f-\x9f]');
final _diacritics = RegExp(r'[\u0300-\u036f]');
final _wordBreak = RegExp('[^a-z0-9]');

String _tidy(String s) => s.trim().replaceAll(_space, ' ');

String inventoryKey(String value) =>
    _tidy(value)
        .toLowerCase()
        .replaceAll(_diacritics, '')
        .replaceAll('á', 'a')
        .replaceAll('é', 'e')
        .replaceAll('í', 'i')
        .replaceAll('ó', 'o')
        .replaceAll('ú', 'u')
        .replaceAll('ü', 'u')
        .replaceAll('ñ', 'n');

String categoryKey(String? value) =>
    inventoryKey(value == null || value.trim().isEmpty ? uncategorized : value);

const _starter = {
  'Bebidas': 'agua refresco jugo te soda cerveza',
  'Lácteos': 'leche yogur yogurt queso crema mantequilla',
  'Botanas': 'papas galletas chocolate cacahuates',
  'Panadería': 'pan bolillo concha baguette',
  'Abarrotes':
      'arroz huevo huevos aceite sal azucar frijol frijoles harina cafe cereal',
  'Limpieza': 'detergente cloro suavizante',
  'Higiene': 'shampoo champu desodorante',
  'Frutas y verduras': 'manzana jitomate aguacate platano',
};

String _firstWord(String name) => inventoryKey(name).split(_wordBreak).first;

class CategoryCatalog {
  final _names = <String, String>{};
  final _wordCategories = <String, Set<String>>{};
  late final List<String> options = _names.values.toList()
    ..sort((a, b) => inventoryKey(a).compareTo(inventoryKey(b)));

  CategoryCatalog(
    Iterable<Map<String, dynamic>> products, {
    int? ignoreId,
    bool suggestions = true,
  }) {
    final missing = categoryKey(uncategorized);
    for (final p in products) {
      if (p['archived'] == true) continue;
      final value = _tidy(p['category'] ?? '');
      final key = categoryKey(value);
      _names.putIfAbsent(key, () => key == missing ? uncategorized : value);
      if (!suggestions || key == missing || p['id'] == ignoreId) continue;
      final word = _firstWord(p['name']);
      if (word.length >= 2) (_wordCategories[word] ??= {}).add(key);
    }
  }

  String resolve(String raw) {
    final name = _tidy(raw);
    if (name.length > 100 || _control.hasMatch(name)) {
      throw StateError('Usa hasta 100 caracteres imprimibles en la categoría.');
    }
    final key = categoryKey(name);
    if (key == categoryKey(uncategorized)) return uncategorized;
    return _names[key] ?? name;
  }

  // Conflicting branch examples are a reason to ask, never to guess.
  String? suggestion(String name) {
    final word = _firstWord(name);
    if (word.length < 2) return null;
    final known = _wordCategories[word];
    if (known != null) return known.length == 1 ? _names[known.first] : null;
    for (final entry in _starter.entries) {
      if (entry.value.split(' ').contains(word)) return resolve(entry.key);
    }
    return null;
  }
}
