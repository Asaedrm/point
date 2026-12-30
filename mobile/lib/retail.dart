part of 'store.dart';

DateTime afterDays(int days) {
  final base = today();
  return DateTime(base.year, base.month, base.day + days);
}

int savings(Iterable<RecordMap> lines) => lines.fold<int>(
  0,
  (value, item) =>
      value +
      lineAmount(
        {'unit': ?item['unit']},
        item['qty'],
        item['regularPrice'] ?? item['price'],
      ) -
      lineAmount(item, item['qty'], item['price']),
);

extension Retail on Store {
  List<RecordMap> get promotions => rows(shop['promotions'] ??= <RecordMap>[]);
  List<RecordMap> get lots => rows(shop['lots'] ??= <RecordMap>[]);
  List<RecordMap> get losses => rows(shop['losses'] ??= <RecordMap>[]);
  List<RecordMap> get _layaways => rows(shop['layaways'] ??= <RecordMap>[]);
  List<RecordMap> get layaways => visibleDocuments(_layaways);
  List<RecordMap> get advances => rows(shop['advances'] ??= <RecordMap>[]);
  List<RecordMap> get openLayaways =>
      layaways.where((l) => l['status'] == 'Activo').toList();
  List<RecordMap> get expiringLots {
    final cutoff = afterDays(7).millisecondsSinceEpoch;
    return lots.where((l) => l['qty'] > 0 && l['expires'] <= cutoff).toList();
  }

  List<RecordMap> get activePromotions {
    final day = today().millisecondsSinceEpoch;
    return promotions
        .where((p) => p['enabled'] && p['from'] <= day && day <= p['until'])
        .toList();
  }

  void createPromotion(
    RecordMap p,
    int percent,
    int minimum,
    DateTime start,
    DateTime end, {
    String label = '',
    RecordMap? existing,
  }) {
    requirePermission('promotions');
    if (!products.contains(p) ||
        percent < 1 ||
        percent > 99 ||
        minimum < 1 ||
        minimum > 999999 ||
        label.trim().length > 48 ||
        existing != null && !promotions.contains(existing)) {
      throw StateError('Revisa el producto, el porcentaje y las unidades.');
    }
    if (today(start).isAfter(today(end)) || today(end).isBefore(today())) {
      throw StateError('Elige una fecha final válida.');
    }
    final promo =
        existing ??
        <String, dynamic>{'id': nextId(promotions.length + 1), 'enabled': true};
    promo.addAll({
      'name': label.trim().isEmpty ? '$percent % de descuento' : label.trim(),
      'defaultName': label.trim().isEmpty,
      'product': p['id'],
      'percent': percent,
      'min': minimum,
      'from': today(start).millisecondsSinceEpoch,
      'until': today(end).millisecondsSinceEpoch,
    });
    if (existing == null) promotions.insert(0, promo);
    _syncOffer(promo, creating: existing == null);
    logAction(
      existing == null ? 'Promoción creada' : 'Promoción editada',
      "${p['name']} · $percent % desde ${displayQty(p, minimum, pieces: true)}",
    );
  }

  void _syncOffer(RecordMap offer, {bool creating = false}) {
    if (pos == null) return;
    send('promotions', {
      if (!creating) 'id': offer['id'],
      'productId': offer['product'],
      for (final k in ['name', 'min', 'percent']) k: offer[k],
      'active': offer['enabled'],
      'start': posDate(DateTime.fromMillisecondsSinceEpoch(offer['from'])),
      'end': posDate(DateTime.fromMillisecondsSinceEpoch(offer['until'])),
    }, local: creating ? offer['id'] : null);
  }

  void togglePromotion(RecordMap offer) {
    requirePermission('promotions');
    if (!promotions.contains(offer)) {
      throw StateError('Promoción no disponible.');
    }
    offer['enabled'] = !offer['enabled'];
    _syncOffer(offer);
    logAction(
      offer['enabled'] ? 'Promoción activada' : 'Promoción pausada',
      "${find(offer['product'])['name']} · ${offer['percent']} %",
    );
  }

  RecordMap quote(RecordMap p, int qty) {
    final item = line(p, qty);
    if (promotions.isEmpty) return item;
    var percent = 0;
    String? label;
    for (final offer in activePromotions) {
      if (offer['product'] == p['id'] &&
          qty >= offer['min'] &&
          offer['percent'] > percent) {
        percent = offer['percent'];
        label = offer['name'];
      }
    }
    if (percent == 0) return item;
    // Round once on the discounted unit, so a partial refund matches its receipt.
    final int rounded = (p['price'] * (100 - percent) + 50) ~/ 100;
    final price = rounded > 0 ? rounded : 1;
    if (price >= p['price']) return item;
    return {
      ...item,
      'regularPrice': p['price'],
      'promotion': label,
      'percent': percent,
      'price': price,
      'total': lineAmount(p, qty, price),
    };
  }

  int tracked(RecordMap p) => lots
      .where((l) => l['product'] == p['id'])
      .fold<int>(0, (n, l) => n + (l['qty'] as int));

  int available(RecordMap p, {DateTime? through}) {
    final int free = p['stock'] - (p['pickupHeld'] ?? 0);
    if (lots.isEmpty) return free;
    final day = today(through).millisecondsSinceEpoch;
    final held = lots
        .where((l) => l['product'] == p['id'] && l['expires'] < day)
        .fold<int>(0, (n, l) => n + (l['qty'] as int));
    return free - held;
  }

  void assignLot(RecordMap p, String code, int qty, DateTime expires) {
    requirePermission('inventory');
    code = code.trim().toUpperCase();
    if (!products.contains(p) ||
        code.isEmpty ||
        code.length > 40 ||
        qty <= 0 ||
        qty + tracked(p) > p['stock']) {
      throw StateError('Elige unidades en stock que aún no tengan lote.');
    }
    if (lots.any(
      (l) =>
          l['product'] == p['id'] &&
          l['code'].toLowerCase() == code.toLowerCase(),
    )) {
      throw StateError('El producto ya tiene un lote con ese código.');
    }
    lots.add({
      'id': nextId(lots.length + 1),
      'product': p['id'],
      'code': code,
      'qty': qty,
      'unit': ?p['unit'],
      'cost': p['cost'],
      'expires': today(expires).millisecondsSinceEpoch,
    });
    send('lots', {
      'productId': p['id'],
      'code': code,
      'expiry': posDate(expires),
      'qty': qty,
    }, local: lots.last['id']);
    if (pos != null) p['version']++;
    logAction(
      'Lote asignado',
      "${p['name']} · $code · ${displayQty(p, qty, pieces: true)}",
    );
  }

  void recordLoss(RecordMap p, int qty, String reason, {RecordMap? lot}) {
    requirePermission('inventory');
    if (!products.contains(p) ||
        qty < 1 ||
        reason.trim().isEmpty ||
        reason.length > 120) {
      throw StateError('Indica unidades y motivo de la merma.');
    }
    if (lot == null
        ? qty > p['stock'] - tracked(p)
        : !lots.contains(lot) ||
              lot['product'] != p['id'] ||
              qty > lot['qty']) {
      throw StateError('La cantidad supera las existencias elegidas.');
    }
    final int cost = lot?['cost'] ?? p['cost'] ?? 0;
    if (lot != null) lot['qty'] -= qty;
    final entry = <String, dynamic>{
      'at': DateTime.now().millisecondsSinceEpoch,
      'name': p['name'],
      'product': p['id'],
      'qty': qty,
      'cost': cost,
      'unit': ?p['unit'],
      'total': lineAmount(p, qty, cost),
      'reason': reason.trim(),
      if (lot != null) 'lot': lot['code'],
    };
    losses.insert(0, entry);
    send('stock', {
      'action': 'waste',
      'id': p['id'],
      'version': p['version'],
      'qty': qty,
      'reason': reason.trim(),
      if (lot != null) 'lotId': lot['id'],
    });
    change(
      p,
      -qty,
      "Merma · ${lot == null ? '' : "${lot['code']} · "}${entry['reason']}",
    );
    logAction(
      'Merma registrada',
      "${p['name']} · ${displayQty(p, qty, pieces: true)} · ${money(entry['total'])} · ${entry['reason']}",
    );
  }

  // Allocate tracked stock by nearest expiry first. Any balance is untracked.
  // Keep a trace on the sale, so a return cannot turn an expired lot into fresh stock.
  void _consume(RecordMap item, String reason, {DateTime? through}) {
    final product = find(item['id']);
    final day = today(through).millisecondsSinceEpoch;
    final candidates =
        lots
            .where(
              (l) =>
                  l['product'] == item['id'] &&
                  l['qty'] > 0 &&
                  l['expires'] >= day,
            )
            .toList()
          ..sort((a, b) => a['expires'].compareTo(b['expires']));
    int remaining = item['qty'];
    final portions = <RecordMap>[];
    for (final lot in candidates) {
      if (remaining == 0) break;
      final int take = lot['qty'] < remaining ? lot['qty'] : remaining;
      portions.add({'lot': lot['id'], 'qty': take, 'expires': lot['expires']});
      lot['qty'] -= take;
      remaining -= take;
    }
    if (portions.isNotEmpty) item['allocations'] = portions;
    change(product, -item['qty'] as int, reason);
  }

  void _restore(RecordMap original, int skip, int qty, String reason) {
    change(find(original['id']), qty, reason);
    for (final part in rows(original['allocations'] ?? [])) {
      if (skip >= part['qty']) {
        skip -= part['qty'] as int;
        continue;
      }
      final int allocated = part['qty'] - skip;
      final count = allocated < qty ? allocated : qty;
      lots.firstWhere((l) => l['id'] == part['lot'])['qty'] += count;
      qty -= count;
      if (qty == 0) break;
      skip = 0;
    }
  }

  void _advance(RecordMap order, int cents, String label) {
    advances.insert(0, {
      'at': DateTime.now().millisecondsSinceEpoch,
      'box': box,
      'layawayId': order['id'],
      'total': cents,
      'label': label,
    });
    logAction(label, "A${order['id']} · ${money(cents.abs())} en efectivo");
  }

  RecordMap reserve(int deposit, DateTime due) {
    requirePermission('sell');
    checkBasicTicket();
    if (discounts.isNotEmpty) {
      throw StateError('Quita los descuentos manuales para apartar.');
    }
    if (pos?.recoveryIssue case final issue?) throw StateError(issue);
    if (pos?.terminalDraft != null) {
      throw StateError('Consulta el cobro pendiente antes de apartar.');
    }
    if (pos != null) requireShift();
    checkLineCount(cart.length);
    final items = lines;
    final amount = total(items);
    if (!open ||
        items.isEmpty ||
        deposit <= 0 ||
        deposit >= amount ||
        today(due).isBefore(today())) {
      throw StateError('Revisa la caja, el anticipo y la fecha de entrega.');
    }
    for (final item in items) {
      if (item['total'] < 1 ||
          item['qty'] > available(find(item['id']), through: due)) {
        throw StateError(
          "No hay suficientes unidades de ${item['name']} vigentes para esa fecha.",
        );
      }
    }
    final order = <String, dynamic>{
      'id': nextId(_layaways.length + 1),
      'at': DateTime.now().millisecondsSinceEpoch,
      'due': today(due).millisecondsSinceEpoch,
      'status': 'Activo',
      'lines': items,
      'total': amount,
      'paid': deposit,
      if (wallet != null) 'wallet': {'token': wallet!['token']},
    };
    for (final item in items) {
      _consume(item, "Apartado A${order['id']}", through: due);
    }
    _layaways.insert(0, order);
    send('layaways', {
      'lines': posLines(items),
      'box': till,
      'deposit': deposit,
      'due': posDate(due),
      if (wallet != null) 'walletToken': wallet!['token'],
    }, local: order['id']);
    _advance(order, deposit, 'Anticipo');
    chooseWallet(null);
    cart.clear();
    return order;
  }

  bool expiredReservation(RecordMap order) => rows(order['lines']).any(
    (l) =>
        rows(l['allocations'] ?? [])
            .any((a) => a['expires'] < today().millisecondsSinceEpoch),
  );

  void _checkOrder(RecordMap order, {bool cancel = false}) {
    requirePermission('sell');
    if (!open || !layaways.contains(order) || order['status'] != 'Activo') {
      throw StateError('Caja cerrada o apartado ya procesado.');
    }
    if (pos != null) requireShift();
    if (!cancel && expiredReservation(order)) {
      throw StateError('Hay unidades vencidas. Cancela y registra la merma.');
    }
  }

  void addAdvance(RecordMap order, int amount) {
    _checkOrder(order);
    if (amount <= 0 || amount + order['paid'] >= order['total']) {
      throw StateError(
        'El abono debe ser menor al saldo. Para cubrirlo, elige Liquidar.',
      );
    }
    final int expectedPaid = order['paid'];
    order['paid'] = expectedPaid + amount;
    send('layaways', {
      'id': order['id'],
      'action': 'pay',
      'box': till,
      'amount': amount,
      'expectedPaid': expectedPaid,
    });
    _advance(order, amount, 'Abono');
  }

  void cancelLayaway(RecordMap order) {
    requirePermission('refunds');
    _checkOrder(order, cancel: true);
    for (final item in rows(order['lines'])) {
      _restore(item, 0, item['qty'], "Cancelación A${order['id']}");
    }
    order['status'] = 'Cancelado';
    send('layaways', {
      'id': order['id'],
      'action': 'cancel',
      'box': till,
      'expectedPaid': order['paid'],
    });
    _advance(order, -order['paid'] as int, 'Reembolso de apartado');
  }

  RecordMap completeLayaway(RecordMap order) {
    _checkOrder(order);
    final int amount = order['total'];
    final ticket = _post(
      rows(order['lines']),
      {'Efectivo': amount},
      amount,
      reservation: order,
    );
    _linkDelivery(ticket, order['wallet']);
    order['status'] = 'Liquidado';
    order['ticket'] = ticket['id'];
    send(
      'layaways',
      {
        'id': order['id'],
        'action': 'pay',
        'box': till,
        'amount': amount - ticket['deposit'],
        'expectedPaid': ticket['deposit'],
        'ref': reference(ticket),
      },
      local: ticket['id'],
      result: 'ticket',
    );
    order['paid'] = amount;
    logAction(
      'Apartado liquidado',
      "A${order['id']} · Ticket #${ticket['id']} · Saldo ${money(amount - ticket['deposit'])}",
    );
    return ticket;
  }
}
