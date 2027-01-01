import 'categories.dart';
import 'product_limits.dart';
import 'store.dart';

const catalogHeader =
    'código,nombre,categoría,precio,costo,stock,mínimo,unidad';
const catalogTemplate =
    '$catalogHeader\n00123,Pan,Panadería,8.50,5.00,15,2,pza\n00456,Arroz,Abarrotes,32.00,25.00,5.250,1,kg';
const catalogByteLimit = 1024 * 1024;
const _columns = [
  'codigo',
  'nombre',
  'categoria',
  'precio',
  'costo',
  'stock',
  'minimo',
  'unidad',
];

int? counterMoney(String value) =>
    RegExp(r'^\d{1,9}(?:[.,]\d{1,2})?$').hasMatch(value.trim())
    ? asCents(value.trim())
    : null;

class CatalogPreview {
  final List<RecordMap> items;
  final List<RecordMap> errors;
  const CatalogPreview(this.items, this.errors);
  bool get valid => items.isNotEmpty && errors.isEmpty;

  // Preserve text codes, including UPC/EAN leading zeroes. Only a fully
  // validated batch goes to the server, where stock and uniqueness are checked again.
  factory CatalogPreview.parse(
    String source, {
    required bool finance,
    Iterable<RecordMap> existing = const [],
  }) {
    final text = source
        .replaceFirst(RegExp('^\uFEFF'), '')
        .replaceFirst(RegExp(r'[\r\n]+$'), '');
    if (text.length > catalogByteLimit) {
      throw const FormatException('El archivo supera 1 MB.');
    }
    final lines = text.split(RegExp(r'\r\n|\r|\n'));
    final header = lines.first;
    final sep = header.contains(';')
        ? ';'
        : header.contains('\t')
        ? '\t'
        : ',';
    final columns = csvFields(header, sep).map(inventoryKey).toList();
    if (columns.toSet().length != columns.length ||
        !{'codigo', 'nombre', 'precio', 'stock'}.every(columns.contains) ||
        columns.any((c) => !_columns.contains(c))) {
      throw const FormatException(
        'Encabezados incorrectos. Usa la plantilla CSV, con una fila por producto.',
      );
    }
    if (lines.length < 2 || lines.length > 501) {
      throw const FormatException('Importa de 1 a 500 filas de productos.');
    }
    final result = <RecordMap>[], errors = <RecordMap>[];
    final codes = <String, int>{};
    final categories = CategoryCatalog(existing, suggestions: false);
    String key(String code) =>
        RegExp(r'^0\d{12}$').hasMatch(code) ? code.substring(1) : code;
    final previous = existing.map((e) => key(e['code'] ?? '')).toSet();
    for (var row = 1; row < lines.length; row++) {
      try {
        final fields = csvFields(lines[row], sep);
        if (fields.length != columns.length) {
          throw const FormatException('Revisa el número de columnas.');
        }
        final values = Map<String, String>.fromIterables(columns, fields);
        final code = values['codigo']!, name = values['nombre']!;
        if (code.isEmpty || code.length > 40) {
          throw const FormatException(
            'Código obligatorio de hasta 40 caracteres.',
          );
        }
        if (name.isEmpty || name.length > productNameLimit) {
          throw const FormatException(
            'Nombre obligatorio de hasta $productNameLimit caracteres.',
          );
        }
        if (previous.contains(key(code))) {
          throw const FormatException('El código ya está en el catálogo.');
        }
        final other = codes[key(code)];
        if (other != null) {
          throw FormatException('Código repetido en la fila ${other + 1}.');
        }
        codes[key(code)] = row;
        final unit = switch (inventoryKey(values['unidad'] ?? '')) {
          '' || 'pieza' || 'pza' || 'pz' => null,
          'kg' => 'kg',
          'l' => 'L',
          _ => throw const FormatException('La unidad debe ser pza, kg o L.'),
        };
        final product = <String, dynamic>{
          'code': code,
          'name': name,
          'category': categories.resolve(values['categoria'] ?? ''),
          'unit': ?unit,
        };
        final price = counterMoney(values['precio']!);
        if (price == null || price == 0) {
          throw const FormatException(
            'Precio positivo con hasta dos decimales.',
          );
        }
        product['price'] = price;
        final cost = values['costo'] ?? '';
        if (cost.isNotEmpty) {
          if (!finance) {
            throw const FormatException(
              'Deja el costo en blanco o solicita permiso de finanzas.',
            );
          }
          product['cost'] =
              counterMoney(cost) ??
              (throw const FormatException('Revisa el costo.'));
        }
        for (final column in ['stock', 'minimo']) {
          final raw = values[column] ?? '';
          if (column == 'minimo' && raw.isEmpty) continue;
          final qty = parseQty(product, raw);
          if (qty == null || qty > 999999) {
            throw FormatException(
              'Revisa $column. Usa piezas enteras o hasta tres decimales para kg y L.',
            );
          }
          product[column == 'stock' ? 'stock' : 'min'] = qty;
        }
        result.add(product);
      } on FormatException catch (e) {
        errors.add({'row': row, 'message': e.message});
      } on StateError catch (e) {
        errors.add({'row': row, 'message': e.message});
      }
    }
    return CatalogPreview(result, errors);
  }
}

// Quotes and doubled quotes are supported. Embedded line breaks and control
// characters cannot be stored in a product and are rejected on their own row.
List<String> csvFields(String line, String separator) {
  final out = <String>[];
  var current = StringBuffer(), quoted = false, closed = false;
  void finish() {
    final field = current.toString().trim();
    if (RegExp(r'[\x00-\x1F\x7F-\x9F]').hasMatch(field)) {
      throw const FormatException('Hay caracteres de control.');
    }
    out.add(field);
    current = StringBuffer();
    closed = false;
  }

  for (var i = 0; i < line.length; i++) {
    final ch = line[i];
    if (quoted && ch == '"') {
      if (i + 1 < line.length && line[i + 1] == '"') {
        i++;
        current.write(ch);
      } else {
        quoted = false;
        closed = true;
      }
    } else if (quoted) {
      current.write(ch);
    } else if (ch == separator) {
      finish();
    } else if (ch == '"' && current.isEmpty && !closed) {
      quoted = true;
    } else if (ch == '"' || closed && ch.trim().isNotEmpty) {
      throw const FormatException('Revisa las comillas.');
    } else {
      current.write(ch);
    }
  }
  if (quoted) throw const FormatException('Falta cerrar las comillas.');
  finish();
  return out;
}
