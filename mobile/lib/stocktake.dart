import 'store.dart';
import 'team.dart';

const maxCount = 999999;

class CountLine {
  final RecordMap entry;
  final RecordMap? product;
  final int tracked;
  CountLine(this.entry, this.product, this.tracked);

  int get id => entry['id'];
  String get name => product?['name'] ?? entry['name'];
  int get original => entry['stock'];
  int get quantity => entry['qty'];
  int get delta => quantity - original;
  bool get stale =>
      product == null ||
      entry['stale'] == true ||
      entry['version'] != product!['version'] ||
      product!['stock'] != original ||
      product!['code'] != entry['code'];
  String? get issue {
    if (product == null) return 'Producto no disponible. Retíralo del conteo.';
    if (stale) return 'Cambió el inventario. Vuelve a contar.';
    if (quantity < tracked) {
      return 'Hay ${displayQty(entry, tracked, pieces: true)} en lotes. Revisa el conteo o registra la merma en el lote.';
    }
    return null;
  }
}

extension Stocktake on Store {
  RecordMap? get stocktake => shop['stocktake'];

  // Snapshot the physical stock (including expired lots) at the first
  // observation of each item. Uncounted products are never written.
  List<CountLine> get counted {
    requirePermission('inventory');
    final catalog = {for (final p in products) p['id']: p};
    return [
      for (final e in rows(stocktake?['lines'] ?? []))
        CountLine(e, catalog[e['id']], tracked(e)),
    ];
  }

  CountLine scanCount(String code) {
    requirePermission('inventory');
    final p = lookup(code.trim());
    if (p == null) throw StateError('El código no está en esta sucursal.');
    if (measured(p)) {
      throw StateError('Captura la cantidad de ${p['name']} manualmente.');
    }
    final last = counted.where((e) => e.id == p['id']).firstOrNull;
    return setCount(p, (last?.quantity ?? 0) + 1);
  }

  CountLine setCount(RecordMap product, int qty, {bool recount = false}) {
    requirePermission('inventory');
    if (!products.contains(product) || qty < 0 || qty > maxCount) {
      throw StateError('Revisa el producto y la cantidad.');
    }
    final last = counted.where((e) => e.id == product['id']).firstOrNull;
    if (last != null && last.stale && !recount) {
      throw StateError('${last.name} · Vuelve a contar antes de sumar.');
    }
    if (stocktake == null) {
      final id = (shop['stocktakeCounter'] as int? ?? 0) + 1;
      shop['stocktakeCounter'] = id;
      shop['stocktake'] = <String, dynamic>{
        'id': id,
        'at': DateTime.now().millisecondsSinceEpoch,
        'actor': actor,
        'lines': <RecordMap>[],
      };
      logAction('Conteo iniciado', 'C$id · ${shop['name']}');
    }
    final list = rows(stocktake!['lines']);
    if (last != null) list.remove(last.entry);
    final entry = <String, dynamic>{
      for (final key in ['id', 'stock', 'name', 'code']) key: product[key],
      'qty': qty,
      'unit': ?product['unit'],
    };
    if (pos != null) {
      entry['version'] = product['version'];
      send('counts', {
        'action': 'save',
        'lines': [
          <String, dynamic>{
            'id': product['id'],
            'qty': qty,
            'version': product['version'],
          },
        ],
      });
    }
    list.insert(0, entry);
    if (last != null && last.stale) {
      logAction(
        'Producto recontado',
        "${product['name']} · ${displayQty(product, qty, pieces: true)}",
      );
    }
    return CountLine(entry, product, tracked(product));
  }

  void removeCount(int id) {
    requirePermission('inventory');
    if (stocktake == null) return;
    final list = rows(stocktake!['lines']);
    list.removeWhere((e) => e['id'] == id);
    if (list.isEmpty) {
      discardCount();
    } else {
      send('counts', {'action': 'remove', 'id': id});
    }
  }

  void discardCount() {
    requirePermission('inventory');
    final draft = stocktake;
    if (draft == null) return;
    send('counts', {'action': 'discard'});
    shop.remove('stocktake');
    logAction('Conteo descartado', "C${draft['id']} · Sin ajustes");
  }

  void applyCount() {
    requirePermission('inventory');
    final draft = stocktake;
    final lines = counted;
    if (draft == null || lines.isEmpty) {
      throw StateError('Primero cuenta un producto.');
    }
    // Validate the entire draft before changing a single item.
    for (final line in lines) {
      if (line.issue != null) throw StateError('${line.name} · ${line.issue}');
    }
    final changes = lines.where((l) => l.delta != 0);
    final id = draft['id'];
    for (final line in changes) {
      change(line.product!, line.delta, 'Conteo físico C$id');
    }
    final summary =
        'C$id · ${lines.length} productos · ${changes.length} ajustes';
    send('counts', {'action': 'apply'});
    logAction('Conteo confirmado', summary);
    shop['lastStocktake'] = {
      'at': DateTime.now().millisecondsSinceEpoch,
      'summary': summary,
    };
    shop.remove('stocktake');
  }
}
