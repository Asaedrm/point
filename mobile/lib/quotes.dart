import 'package:flutter/foundation.dart';
import 'package:intl/intl.dart';

import 'store.dart';
import 'team.dart';

String quoteDate(int at) =>
    DateFormat('dd/MM/yyyy').format(DateTime.fromMillisecondsSinceEpoch(at));

String quoteStatus(RecordMap document) {
  if (document['until'] < today().millisecondsSinceEpoch) return 'Vencida';
  return document['loaded'] == null ? 'Vigente' : 'Enviada al carrito';
}

RecordMap _snapshot(RecordMap line) => {
  for (final key in [
    'id',
    'name',
    'qty',
    'unit',
    'price',
    'regularPrice',
    'promotion',
    'total',
  ])
    if (line[key] != null) key: line[key],
};

// Compare exactly what the cashier saw, including changes to the promotion
// and quantity even if the final price happens to stay the same.
bool _sameLines(List<RecordMap> a, List<RecordMap> b) =>
    a.length == b.length && a.indexed.every((e) => mapEquals(e.$2, b[e.$1]));

class CartReview {
  final RecordMap source;
  final bool repeat;
  final String status;
  final List<RecordMap> original, current;
  final Map<int, int> _active;
  final int _walletRevision;
  bool _applied = false;

  CartReview._(
    this.source,
    this.repeat,
    this.status,
    this.original,
    this.current,
    Store db,
  ) : _active = Map.of(db.cart),
      _walletRevision = db.walletUpdates.value;

  bool get changed => !_sameLines(original, current);
  bool get template => !repeat && status != 'Vigente';
  bool get hasActive => _active.isNotEmpty;
  Map<int, int> get quantities => {
    for (final item in current) item['id']: item['qty'],
  };
  bool get alreadyLoaded => hasActive && mapEquals(_active, quantities);
}

extension SalesTools on Store {
  List<int> get favorites => (shop['favorites'] ??= <int>[]).cast<int>();
  void toggleFavorite(RecordMap product) {
    requirePermission('favorites');
    if (!products.contains(product)) {
      throw StateError('Producto no disponible en esta sucursal.');
    }
    final int id = product['id'];
    if (!favorites.remove(id)) favorites.add(id);
    send('favorites', {'productId': id, 'active': favorites.contains(id)});
  }

  List<RecordMap> get quotes => rows(shop['quotes'] ??= <RecordMap>[]);
  List<RecordMap> get openQuotes =>
      quotes.where((q) => quoteStatus(q) == 'Vigente').toList();

  List<RecordMap> get quoteItems => lines.map(_snapshot).toList();

  RecordMap issueQuote({int days = 7, List<RecordMap>? reviewed}) {
    requirePermission('sell');
    checkBasicTicket();
    if (discounts.isNotEmpty) {
      throw StateError('Quita los descuentos manuales para cotizar.');
    }
    if (days < 1 || days > 30) {
      throw StateError('La vigencia debe ser de 1 a 30 días.');
    }
    checkLineCount(cart.length);
    final items = quoteItems;
    if (items.isEmpty ||
        items.any(
          (l) =>
              l['qty'] < 1 ||
              l['total'] < 1 ||
              l['qty'] > available(find(l['id'])),
        ) ||
        reviewed != null && !_sameLines(reviewed, items)) {
      throw StateError('Revisa los precios y existencias antes de cotizar.');
    }
    final document = <String, dynamic>{
      'id': nextId(quotes.length + 1),
      'at': DateTime.now().millisecondsSinceEpoch,
      'until': afterDays(days).millisecondsSinceEpoch,
      'shop': shop['name'],
      'lines': items,
      'total': total(items),
    };
    quotes.insert(0, document);
    send('quotes', {
      'days': days,
      'lines': posLines(items),
    }, local: document['id']);
    logAction(
      'Cotización creada',
      "C${document['id']} · ${money(document['total'])}",
    );
    cart.clear();
    chooseWallet(null);
    return document;
  }

  CartReview reviewCart(RecordMap source, {bool repeat = false}) {
    if (repeat ? !history.contains(source) : !quotes.contains(source)) {
      throw StateError('Documento no disponible en esta sucursal.');
    }
    final original = <RecordMap>[], current = <RecordMap>[];
    final catalog = {for (final p in products) p['id']: p};
    for (final old in rows(source['lines'])) {
      final int count = repeat ? remaining(source, old) : old['qty'];
      if (count < 1) continue;
      original.add(_snapshot(line(old, count)));
      final product = catalog[old['id']];
      if (product == null) continue;
      final stock = available(product);
      if (stock <= 0) continue;
      current.add(_snapshot(quote(product, count > stock ? stock : count)));
    }
    return CartReview._(
      source,
      repeat,
      repeat ? '' : quoteStatus(source),
      original,
      current,
      this,
    );
  }

  // Loading never posts a sale. Pause only after all validations succeed, so
  // an expired lot or price change cannot displace the active shopper.
  void loadCart(
    CartReview review, {
    bool acceptChanges = false,
    bool asTemplate = false,
    bool pauseActive = false,
  }) {
    requirePermission('sell');
    final fresh = reviewCart(review.source, repeat: review.repeat);
    if (review._applied ||
        !mapEquals(review._active, cart) ||
        review._walletRevision != walletUpdates.value ||
        fresh.status != review.status ||
        !_sameLines(fresh.original, review.original) ||
        !_sameLines(fresh.current, review.current)) {
      throw StateError('El ticket cambió. Vuelve a revisar los productos.');
    }
    if (fresh.current.isEmpty) throw StateError('Sin productos disponibles.');
    checkLineCount(fresh.current.length);
    if (fresh.template && !asTemplate) {
      throw StateError('Confirma el uso como plantilla.');
    }
    if (fresh.changed && !acceptChanges) {
      throw StateError('Confirma los precios y las cantidades.');
    }
    if (fresh.alreadyLoaded) {
      throw StateError('El ticket ya contiene estos productos.');
    }
    if (cart.isEmpty && wallet != null) {
      throw StateError('Quita la Wallet en Vender antes de continuar.');
    }
    if (cart.isNotEmpty) {
      if (!pauseActive) {
        throw StateError('Pausa el ticket actual para continuar.');
      }
      pauseSale();
    }
    cart.addAll(fresh.quantities);
    review._applied = true;
    final doc = fresh.source;
    if (!fresh.repeat && !fresh.template && !fresh.changed) {
      send('quotes', {'action': 'load', 'id': doc['id']});
    }
    if (!fresh.repeat) doc['loaded'] = DateTime.now().millisecondsSinceEpoch;
    logAction(
      fresh.repeat ? 'Venta repetida' : 'Cotización al carrito',
      "${fresh.repeat ? '#' : 'C'}${doc['id']} · ${money(total(fresh.current))}",
    );
  }
}
