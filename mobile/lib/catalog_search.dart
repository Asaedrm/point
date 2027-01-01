import 'product_limits.dart';

// Product codes remain strings so that UPC aliases retain leading zeroes.
final _gtin = RegExp(r'^(?:[0-9]{8}|[0-9]{12,14})$');
String gtinKey(String input) =>
    _gtin.hasMatch(input) ? input.padLeft(14, '0') : input;

// A plausible retail GTIN is necessary, but it does not prove registration.
// The merchant must separately confirm this is a standard commercial product.
bool commercialGtin(String code) {
  if (!_gtin.hasMatch(code) || code.split('').toSet().length == 1) return false;
  var sum = 0;
  for (var i = 0; i < code.length; i++) {
    sum += (code.codeUnitAt(code.length - i - 1) - 48) * (i.isEven ? 1 : 3);
  }
  if (sum % 10 != 0) return false;
  if (code.length == 8) {
    return !code.startsWith('0') &&
        !code.startsWith('2') &&
        !code.startsWith('952') &&
        int.parse(code.substring(0, 3)) < 977;
  }
  // Exclude variable measures and inspect the underlying EAN even for cases.
  if (code.length == 14 && code.startsWith('9')) return false;
  final ean = code.length == 14 ? code.substring(1) : code.padLeft(13, '0');
  return !const ['2', '02', '04', '00000', '951', '952'].any(ean.startsWith) &&
      int.parse(ean.substring(0, 3)) < 980;
}

final _size = RegExp(
  r'\b(\d+(?:[.,]\d+)?)\s*(ml|l|g|kg)\b',
  caseSensitive: false,
);
final _pack = RegExp(r'\d\s*[x×*]\s*\d', caseSensitive: false);

// Never rewrite contributed names or infer a size from digits in the GTIN.
class CatalogItem {
  final String code, name, category;
  const CatalogItem._(this.code, this.name, this.category);

  String? get presentation {
    if (_pack.hasMatch(name)) return null;
    final measures = _size.allMatches(name);
    if (measures.length != 1) return null;
    final match = measures.first;
    final amount = double.tryParse(match[1]!.replaceAll(',', '.'));
    if (amount == null || amount <= 0 || amount > 1000000) return null;
    final unit = match[2]!.toLowerCase();
    final volume = unit == 'l' || unit == 'ml';
    final base = amount * (unit == 'l' || unit == 'kg' ? 1000 : 1);
    final value = base >= 1000 ? base / 1000 : base;
    final suffix = base >= 1000 ? (volume ? 'L' : 'kg') : (volume ? 'ml' : 'g');
    final quantity = value
        .toStringAsFixed(4)
        .replaceFirst(RegExp(r'\.?0+$'), '');
    return '$quantity $suffix';
  }

  static List<CatalogItem> parse(Object? products, String query) {
    if (products is! List || products.length > 80) {
      throw const FormatException();
    }
    final exact = commercialGtin(query);
    final seen = <String>{};
    final results = <CatalogItem>[];
    for (final row in products) {
      if (row is! Map<String, dynamic>) throw const FormatException();
      final code = row['code'], name = row['name'], category = row['category'];
      if (code is! String ||
          !commercialGtin(code) ||
          name is! String ||
          name.trim().isEmpty ||
          name.length > productNameLimit ||
          category is! String ||
          category.length > 100 ||
          RegExp(r'[\x00-\x1f\x7f]').hasMatch(name + category) ||
          (exact && gtinKey(code) != gtinKey(query)) ||
          !seen.add(gtinKey(code))) {
        continue;
      }
      results.add(CatalogItem._(code, name, category));
    }
    return results;
  }
}
