import 'dart:convert';

import 'package:flutter/services.dart';

import 'essential_backup.dart';
import 'catalog_search.dart' show gtinKey;
import 'product_limits.dart';
import 'store.dart' show RecordMap;

// Same JSON as the browser's Esencial backup. No account, token, tenant or outbox.
class EssentialRegister {
  static const channel = MethodChannel('point/essential');
  static const maxBytes = EssentialBackup.maxBytes;
  final List<RecordMap> items;
  final List<RecordMap> sales;
  EssentialRegister._(this.items, this.sales);
  factory EssentialRegister.empty() => EssentialRegister._([], []);

  static void require(bool valid) {
    if (!valid) {
      throw const FormatException('Revisa los datos de Esencial local.');
    }
  }

  static void fields(RecordMap row, Set<String> allowed) {
    require(row.length == allowed.length && row.keys.every(allowed.contains));
  }

  static bool amount(Object? v, {int min = 0}) =>
      v is int && v >= min && v <= 999999999;
  static void text(Object? v, {bool required = false, int limit = 100}) {
    require(
      v is String &&
          v.length <= limit &&
          (!required || v.trim().isNotEmpty) &&
          !RegExp(r'[\x00-\x1f\x7f]').hasMatch(v),
    );
  }

  static void validateItem(RecordMap p) {
    fields(p, {'name', 'code', 'category', 'stock', 'cost', 'price'});
    text(p['name'], required: true, limit: productNameLimit);
    text(p['code']);
    text(p['category']);
    require(
      p['code'] == p['code'].trim() &&
          amount(p['price'], min: 1) &&
          amount(p['stock']) &&
          amount(p['cost']),
    );
  }

  factory EssentialRegister.decode(Uint8List bytes) {
    require(bytes.length <= maxBytes);
    final data = jsonDecode(utf8.decode(bytes)) as RecordMap;
    fields(data, {'items', 'sales'});
    final items = List<RecordMap>.from(data['items']);
    final sales = List<RecordMap>.from(data['sales']);
    final codes = <String>{};
    for (final p in items) {
      validateItem(p);
      if (p['code'] != '') require(codes.add(gtinKey(p['code'])));
    }
    for (final s in sales) {
      fields(s, {'at', 'lines', 'returned', 'total'});
      require(
        s['at'] is int &&
            s['at'] >= 0 &&
            s['at'] < 4102444800000 &&
            s['returned'] is bool &&
            s['total'] is int,
      );
      final lines = s['lines'] as List;
      require(lines.isNotEmpty && lines.length <= 500);
      int total = 0;
      final seen = <int>{};
      for (final line in lines.cast<RecordMap>()) {
        fields(line, {'name', 'index', 'price', 'qty'});
        text(line['name'], required: true, limit: productNameLimit);
        require(
          amount(line['index']) &&
              line['index'] < items.length &&
              seen.add(line['index']) &&
              amount(line['price'], min: 1) &&
              amount(line['qty'], min: 1),
        );
        total += (line['price'] as int) * (line['qty'] as int);
        require(total <= 9007199254740991);
      }
      require(s['total'] == total);
    }
    return EssentialRegister._(items, sales);
  }

  Uint8List encode() {
    final bytes = utf8.encode(jsonEncode({'items': items, 'sales': sales}));
    if (bytes.length > maxBytes) {
      throw StateError(
        'No hay espacio en el registro local. Guarda una copia antes de continuar.',
      );
    }
    return bytes;
  }

  static Future<EssentialRegister> read() async {
    final bytes = await channel.invokeMethod<Uint8List>('read');
    return bytes == null
        ? EssentialRegister.empty()
        : EssentialRegister.decode(bytes);
  }

  Future<void> save() async {
    if (await channel.invokeMethod<bool>('write', encode()) != true) {
      throw StateError(
        'No se confirmó el guardado. Vuelve a abrir Esencial antes de cobrar.',
      );
    }
  }

  Future<bool> export(String password) async {
    final sealed = await EssentialBackup.seal(encode(), password);
    return await channel.invokeMethod<bool>('export', sealed) == true;
  }

  EssentialRegister edit(RecordMap item, {int? index}) {
    validateItem(item);
    final code = gtinKey(item['code']);
    if (code.isNotEmpty &&
        items.indexed.any(
          (r) => r.$1 != index && gtinKey(r.$2['code']) == code,
        )) {
      throw StateError('Este código ya existe en tu inventario.');
    }
    final next = [...items];
    if (index == null) {
      next.add(item);
    } else {
      next[index] = item;
    }
    return EssentialRegister._(next, sales);
  }

  EssentialRegister charge(Map<int, int> cart) {
    require(cart.isNotEmpty && cart.length <= 500);
    final next = [...items];
    final lines = <RecordMap>[];
    int total = 0;
    for (final e in cart.entries) {
      final p = items[e.key];
      require(e.value > 0 && e.value <= p['stock']);
      next[e.key] = {...p, 'stock': p['stock'] - e.value};
      lines.add({
        'index': e.key,
        'name': p['name'],
        'price': p['price'],
        'qty': e.value,
      });
      total += (p['price'] as int) * e.value;
      require(total <= 9007199254740991);
    }
    return EssentialRegister._(next, [
      {
        'at': DateTime.now().millisecondsSinceEpoch,
        'lines': lines,
        'returned': false,
        'total': total,
      },
      ...sales,
    ]);
  }

  EssentialRegister refund(int index) {
    final sale = sales[index];
    if (sale['returned'] == true) {
      throw StateError('Ya se devolvió esta venta.');
    }
    final next = [...items];
    for (final line in sale['lines']) {
      final i = line['index'] as int;
      final stock = items[i]['stock'] + line['qty'];
      require(amount(stock));
      next[i] = {...items[i], 'stock': stock};
    }
    final history = [...sales];
    history[index] = {...sale, 'returned': true};
    return EssentialRegister._(next, history);
  }
}
