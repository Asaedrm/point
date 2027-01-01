import 'dart:convert';

import 'package:flutter/foundation.dart' show compute;
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart' show StringCharacters;

import 'growth.dart' show normalizeSearch;
import 'store.dart' show RecordMap;

final _gtin = RegExp(r'^(?:[0-9]{8}|[0-9]{12,14})$');
String gtinKey(String input) =>
    _gtin.hasMatch(input) ? input.padLeft(14, '0') : input;

final _separator = RegExp(r'[^a-z0-9]+');
String _words(String text) =>
    normalizeSearch(text)
        .replaceAll('ñ', 'n')
        .replaceAll(_separator, ' ')
        .trim();

final _measure = RegExp(
  r'(\d+(?:[.,]\d+)?)\s*(mililitros?|ml|cl|litros?|lts?|l|kilogramos?|kilos?|kg|gramos?|grs?|g|mg|oz|piezas?|pzas?|pz)\b',
  caseSensitive: false,
);
final _count = RegExp(r'^\d+(?:[.,]\d+)?$');
final _multiple = RegExp(
  r'\d\s*[x×*]\s*\d|\d\s*(?:botellas?|latas?|pack)\b',
  caseSensitive: false,
);
final _price = RegExp(r'[$€£]|\b(?:mxn|usd|pesos?)\b', caseSensitive: false);

// Compare converted amounts, keeping mass, volume and pieces separate.
class _Size {
  final num amount;
  final String unit;
  const _Size(this.amount, this.unit);

  static _Size? fromMatch(Match match) {
    final value = num.tryParse(match[1]!.replaceAll(',', '.'));
    if (value == null || value <= 0 || value > 1000000) return null;
    final unit = match[2]!.toLowerCase();
    if (unit.startsWith('l')) return _Size(value * 1000, 'ml');
    if (unit.startsWith('k')) return _Size(value * 1000, 'g');
    if (unit.startsWith('g')) return _Size(value, 'g');
    if (unit.startsWith('p')) return _Size(value, 'pzas');
    if (unit == 'cl') return _Size(value * 10, 'ml');
    if (unit == 'mg' || unit == 'oz') return _Size(value, unit);
    return _Size(value, 'ml');
  }

  String get label {
    final large = amount >= 1000 && (unit == 'ml' || unit == 'g');
    final number = large ? amount / 1000 : amount;
    final suffix = large ? (unit == 'ml' ? 'L' : 'kg') : unit;
    return '${number.toStringAsFixed(4).replaceFirst(RegExp(r'\.?0+$'), '')} $suffix';
  }

  bool matches(num n) =>
      amount == n ||
      ((unit == 'ml' || unit == 'g') && amount >= 1000 && amount / 1000 == n);
}

// The brand field can be a longer company name containing the same brand.
bool _sharesBrandPhrase(String name, String brand) {
  final tokens = _words(brand).split(' ');
  if (tokens.length < 2) return false;
  final title = ' ${_words(name)} ';
  for (var i = 1; i < tokens.length; i++) {
    final pair = '${tokens[i - 1]} ${tokens[i]}';
    if (pair.length >= 6 && title.contains(' $pair ')) return true;
  }
  return false;
}

class CatalogItem {
  final String code, name, brand, pack, category;
  final String _name, _brand;
  final _Size? _size;
  final bool conflict;
  CatalogItem._(
    this.code,
    this.name,
    this.brand,
    this.pack,
    this.category,
    this._name,
    this._brand,
    this._size,
    this.conflict,
  );

  factory CatalogItem(RecordMap row) {
    String name = row['name'];
    final String brand = row['brand'];
    final String source = _price.hasMatch(row['pack']) ? '' : row['pack'];
    final nameMatches = _measure.allMatches(name).toList();
    final full = _measure.matchAsPrefix(source);
    final declared = full != null && full.end == source.length
        ? _Size.fromMatch(full)
        : null;
    final embedded = nameMatches.length == 1
        ? _Size.fromMatch(nameMatches.first)
        : null;
    final multiple = _multiple.hasMatch(name) || _multiple.hasMatch(source);
    final conflict =
        !multiple &&
        (nameMatches.length > 1 ||
            (declared != null &&
                embedded != null &&
                declared.label != embedded.label));
    final size = multiple || conflict ? null : declared ?? embedded;
    if (size != null && embedded != null) {
      final stripped = name
          .replaceFirst(nameMatches.first[0]!, '')
          .replaceAll(RegExp(r'\(\s*\)|\s+'), ' ')
          .trim()
          .replaceFirst(RegExp(r'(?:\s+de|[,\-–/])$', caseSensitive: false), '')
          .trim();
      if (stripped.isNotEmpty) name = stripped;
    }
    final pack = size?.label ?? (conflict ? '' : source);
    return CatalogItem._(
      row['code'],
      name,
      brand,
      pack,
      row['category'],
      _words(name).replaceAll(' ', ''),
      _words(brand).replaceAll(' ', ''),
      size,
      conflict,
    );
  }

  String get label {
    final compact = _name;
    final maker = _brand;
    var title = name;
    if (maker.isNotEmpty &&
        (compact == maker ||
            compact == maker + maker ||
            (compact.length >= 4 &&
                _words(brand).startsWith('${_words(name)} ')))) {
      title = brand;
    } else if (maker.isNotEmpty &&
        !compact.contains(maker) &&
        title.length + brand.length + pack.length + 2 <= 100 &&
        !_sharesBrandPhrase(name, brand)) {
      title = '$title $brand';
    }
    final suffix =
        pack.isEmpty ||
            _words(title)
                .replaceAll(' ', '')
                .endsWith(_words(pack).replaceAll(' ', ''))
        ? ''
        : ' $pack';
    if (suffix.length >= 100) return title.characters.take(100).toString();
    return title.characters.take(100 - suffix.length).toString().trimRight() +
        suffix;
  }
}

class CatalogResults {
  final List<CatalogItem> items;
  final List<String> sizes;
  const CatalogResults(this.items, [this.sizes = const []]);
}

// Give common single-serve sizes a visible shortcut even for long ranges.
const _popular = [
  '500 ml',
  '600 ml',
  '1 L',
  '355 ml',
  '1.5 L',
  '2 L',
  '500 g',
  '1 kg',
];

class MexicanCatalog {
  final Map<String, CatalogItem> _index;
  MexicanCatalog(Iterable<CatalogItem> rows)
    : _index = {for (final item in rows) gtinKey(item.code): item};
  int get length => _index.length;
  CatalogItem? exact(String code) => _index[gtinKey(code.trim())];
  Iterable<CatalogItem> search(String text) => results(text).items;

  CatalogResults results(String text, {String? selected}) {
    final q = text.trim();
    if (q.length < 3) return const CatalogResults([]);
    if (_gtin.hasMatch(q)) return CatalogResults([?exact(q)]);
    if (RegExp(r'^\d{7,}$').hasMatch(q)) {
      return CatalogResults(
        _index.values.where((p) => p.code.startsWith(q)).take(40).toList(),
      );
    }
    final match = _measure.firstMatch(q);
    final size = match == null ? null : _Size.fromMatch(match);
    final terms = <String>[];
    num? number;
    for (final token
        in (match == null ? q : q.replaceFirst(match[0]!, ' ')).split(
          RegExp(r'\s+'),
        )) {
      if (size == null && _count.hasMatch(token) && number == null) {
        number = num.tryParse(token.replaceAll(',', '.'));
      } else {
        terms.addAll(
          _words(token).split(' ').where((t) => t.isNotEmpty && t != 'de'),
        );
      }
    }
    if (terms.isEmpty && size == null && number == null) {
      return const CatalogResults([]);
    }
    final whole = terms.join();
    final requested = size?.label;
    bool accepts(CatalogItem p) {
      if (requested != null) return p._size != null && p.pack == requested;
      if (number != null) return p._size?.matches(number) == true;
      return true;
    }

    final matches = <CatalogItem>[];
    final other = <CatalogItem>[];
    var named = false;
    for (final p in _index.values) {
      final byName = terms.every(p._name.contains);
      if (byName) {
        if (p._name == whole ||
            (p._name == p._brand && p._name.startsWith(whole))) {
          named = true;
        }
        if (accepts(p)) matches.add(p);
      } else if (!named &&
          accepts(p) &&
          terms.every((t) => p._name.contains(t) || p._brand.contains(t))) {
        other.add(p);
      }
    }
    // A beverage made by a matching company is not necessarily that beverage.
    final rows = named ? matches : [...matches, ...other];
    final sizes = <String, int>{};
    final hits = <({CatalogItem item, int score})>[];
    for (final p in rows) {
      final compact = p._name;
      final rank =
          compact == whole || (compact == p._brand && compact.startsWith(whole))
          ? 0
          : compact.startsWith(whole)
          ? 1
          : 2;
      final popular = _popular.indexOf(p.pack);
      final score =
          (p._size == null ? 100 : 0) +
          rank * 10 +
          (popular < 0 ? 9 : popular) +
          (named || terms.every(compact.contains) ? 0 : 200);
      if (p._size != null && requested == null && number == null) {
        sizes.update(
          p.pack,
          (old) => old < score ? old : score,
          ifAbsent: () => score,
        );
      }
      if (selected == null || p.pack == selected) {
        hits.add((item: p, score: score));
      }
    }
    final filters = sizes.keys.toList()
      ..sort((a, b) => sizes[a]!.compareTo(sizes[b]!));
    hits.sort((a, b) {
      final order = a.score.compareTo(b.score);
      return order != 0 ? order : a.item.code.compareTo(b.item.code);
    });
    return CatalogResults(hits.map((v) => v.item).toList(), filters);
  }

  static MexicanCatalog parse(String data) {
    final rows = jsonDecode(data)['products'] as List;
    return MexicanCatalog(rows.cast<RecordMap>().map(CatalogItem.new));
  }

  static Future<MexicanCatalog>? _cache;
  static Future<MexicanCatalog> load() => _cache ??= _read();
  static Future<MexicanCatalog> _read() async {
    try {
      final data = await rootBundle.loadString(
        'assets/catalogo-mx.txt',
        cache: false,
      );
      return await compute(parse, data);
    } catch (_) {
      _cache = null;
      rethrow;
    }
  }
}
