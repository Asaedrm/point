part of 'store.dart';

RecordMap retailOf(RecordMap product) =>
    product['retail'] is RecordMap ? product['retail'] : <String, dynamic>{};
int depositFor(RecordMap product) => retailOf(product)['deposit'] ?? 0;
List<RecordMap> productPacks(RecordMap product) =>
    rows(retailOf(product)['packs'] ?? []);
bool activeWholesale(RecordMap product, int qty) {
  final r = retailOf(product);
  return (r['wholesaleQty'] ?? 0) > 0 &&
      qty >= r['wholesaleQty'] &&
      (r['wholesalePrice'] ?? 0) > 0;
}

bool isRetailLine(RecordMap l) => l['retail'] == true || l['pack'] != null;
bool retailTicket(RecordMap sale) =>
    sale['containers'] != null || rows(sale['lines'] ?? []).any(isRetailLine);
int packedUnits(RecordMap pack) => pack['count'] * pack['size'];
String packLabel(RecordMap item) {
  final p = item['pack'];
  final loose = item['qty'] - packedUnits(p);
  return "${p['count']} × ${p['name']} (${p['size']}) · ${money(p['price'])} c/u${loose > 0 ? ' + $loose sueltas' : ''}";
}

bool marginOK(int price, int cost, int minimum) =>
    minimum == 0 || 100 * (price - cost) >= minimum * price;
String? priceFloor(RecordMap p, int unitPrice, {int size = 1}) {
  final min = retailOf(p)['minMargin'] ?? 0;
  if (p['cost'] == null || marginOK(unitPrice, p['cost'] * size, min)) {
    return null;
  }
  return "${p['name']} no alcanza el margen mínimo del $min %.";
}

extension RetailCart on Store {
  bool get hasRetail => pos != null && shop['retail'] == true;
  bool get canConfigureRetail => hasRetail && can('prices') && can('finance');
  bool get hasContainers =>
      hasRetail && cart.keys.any((id) => depositFor(find(id)) > 0);
  bool get usesRetail =>
      hasRetail &&
      cart.entries.any(
        (e) =>
            packs.containsKey(e.key) ||
            depositFor(find(e.key)) > 0 ||
            activeWholesale(find(e.key), e.value),
      );
  void checkBasicTicket() {
    if (delegatedBuyer) {
      throw StateError('La compra autorizada requiere efectivo e internet.');
    }
    if (usesRetail) {
      throw StateError(
        'Las presentaciones, el mayoreo y los envases se cobran desde el ticket con internet.',
      );
    }
  }

  ({RecordMap product, RecordMap pack})? findPack(String code) {
    final key = code.trim();
    if (key.isEmpty) return null;
    final alias = _barcodeAlias(key);
    for (final p in products) {
      for (final pack in productPacks(p)) {
        if (pack['code'] == key || alias != null && pack['code'] == alias) {
          return (product: p, pack: pack);
        }
      }
    }
    return null;
  }

  int loose(int id) =>
      (cart[id] ?? 0) - (packs[id] == null ? 0 : packedUnits(packs[id]!));
  void choosePack(RecordMap product, RecordMap pack, int count, {int? pieces}) {
    requirePermission('sell');
    final int id = product['id'];
    final exact = productPacks(product)
        .where(
          (p) =>
              p['code'] == pack['code'] &&
              p['price'] == pack['price'] &&
              p['size'] == pack['size'],
        )
        .firstOrNull;
    if (!hasRetail ||
        measured(product) ||
        exact == null ||
        !products.contains(product) ||
        count < 0 ||
        discounts.containsKey(id) ||
        pos?.terminalDraft != null) {
      throw StateError('Revisa la presentación y quita el descuento manual.');
    }
    final single = pieces ?? loose(id);
    final int qty = single + count * (pack['size'] as int);
    if (single < 0 || qty > available(product) || qty < 1 || qty > 999999) {
      throw StateError('Revisa las cantidades y las existencias.');
    }
    if (!cart.containsKey(id)) checkLineCount(cart.length + 1);
    if (count == 0) {
      packs.remove(id);
    } else {
      packs[id] = {...exact, 'count': count};
    }
    cart[id] = qty;
  }

  void addPack(RecordMap p, RecordMap pack) {
    final current = packs[p['id']];
    if (current != null && current['code'] != pack['code']) {
      throw StateError(
        'Solo una presentación por producto. Modifica la del ticket.',
      );
    }
    choosePack(p, pack, (current?['count'] ?? 0) + 1);
  }

  void trimPacks(int id, int left) {
    final current = packs[id];
    if (current == null || packedUnits(current) <= left) return;
    final count = left ~/ current['size'];
    if (count == 0) {
      packs.remove(id);
    } else {
      packs[id] = {...current, 'count': count};
    }
  }

  RecordMap retailLine(RecordMap p, int qty, RecordMap item) {
    if (!hasRetail) return item;
    final pack = packs[p['id']];
    final bulk = activeWholesale(p, qty);
    final wholesale = retailOf(p)['wholesalePrice'] ?? 0;
    final special = bulk && wholesale < item['price'];
    if (pack == null && !bulk && depositFor(p) == 0) return item;
    final result = <String, dynamic>{
      ...item,
      'retail': true,
      'pack': ?pack,
      if (special) ...{
        'price': wholesale,
        'regularPrice': p['price'],
        'promotion': 'Mayoreo',
      },
    };
    result['total'] = lineAmount(result, qty, result['price']);
    return result;
  }

  void verifyRetail() {
    for (final item in lines) {
      final p = find(item['id']);
      if (item['qty'] > available(p)) {
        throw StateError("Revisa las existencias de ${p['name']}.");
      }
      final pack = item['pack'];
      if (pack != null) {
        if (item['manualDiscount'] != null ||
            packedUnits(pack) > item['qty'] ||
            !productPacks(p).any(
              (e) =>
                  e['code'] == pack['code'] &&
                  e['price'] == pack['price'] &&
                  e['size'] == pack['size'],
            )) {
          throw StateError(
            'Cambió la presentación. Retira el producto y vuelve a escanearlo.',
          );
        }
        if (priceFloor(p, pack['price'], size: pack['size'])
            case final issue?) {
          throw StateError(issue);
        }
      }
      if (pack == null || packedUnits(pack) < item['qty']) {
        if (priceFloor(p, item['price']) case final issue?) {
          throw StateError(issue);
        }
      }
    }
  }
}

extension StockRequests on PosSync {
  Future<RecordMap> stockList(String area, [RecordMap query = const {}]) async {
    requireActive();
    if (!store.hasRetail || !['retail', 'supply'].contains(area)) {
      throw StateError('Actualiza esta sucursal con internet.');
    }
    store.requirePermission(area == 'supply' ? 'finance' : 'sell');
    return _creditRequest('$area-list', query);
  }

  Future<RecordMap> stockChange(String area, RecordMap payload) async {
    _counterCheck();
    if (!store.hasRetail) throw StateError('Se necesita una caja actualizada.');
    final action = payload['action'];
    if (area == 'retail' && action == 'configure') {
      store.requirePermission('prices');
      store.requirePermission('finance');
    } else if (area == 'retail' && action == 'return') {
      store.requirePermission('sell');
      if (payload['paid'] > 0) store.requirePermission('refunds');
    } else if (area == 'supply' &&
        ['create', 'receive', 'pay', 'cancel'].contains(action)) {
      store.requirePermission('finance');
      if (action == 'receive' || action == 'create') {
        store.requirePermission('inventory');
      }
      if (payload['method'] == 'Caja') store.requirePermission('tills');
    } else {
      throw StateError('Acción de inventario desconocida.');
    }
    final body = <String, dynamic>{
      ...payload,
      'requestId': newOrderId(),
      if (payload['method'] == 'Caja' || action == 'return') ...{
        'box': store.till,
        'shiftId': store.requireShift(),
      },
    };
    checkPosBody(body);
    final draft = <String, dynamic>{'area': area, 'body': body};
    _creditBusy = true;
    try {
      _state['continuityDraft'] = draft;
      if (!await persist()) {
        _state.remove('continuityDraft');
        throw StateError('Libera espacio antes de continuar.');
      }
      return await _confirmStock(draft, first: true);
    } finally {
      _creditBusy = false;
      _creditChanged();
    }
  }

  Future<RecordMap> _confirmStock(
    RecordMap draft, {
    bool first = false,
    Future<bool> Function()? authorize,
  }) async {
    final RecordMap body = draft['body'];
    final String area = draft['area'];
    final action = body['action'];
    if (!['retail', 'supply'].contains(area)) {
      throw StateError('Movimiento no reconocido.');
    }
    RecordMap? reply;
    if (!first) {
      final check = await _creditRequest('$area-list', {
        'attempt': body['requestId'],
      });
      if (check['found'] == true && check['result'] is RecordMap) {
        reply = check['result'];
      } else if (check['found'] != false) {
        throw const PosFailure(502);
      } else if (store.sharedRegister &&
          (body['method'] == 'Caja' ||
              action == 'return' && (body['paid'] ?? 0) > 0) &&
          await authorize?.call() != true) {
        throw StateError(
          'Confirma tu identidad para registrar la salida de caja.',
        );
      }
    }
    try {
      reply ??= await _creditRequest(area, body);
    } on PosFailure catch (e) {
      if ([400, 403, 404, 409, 413, 422].contains(e.status)) {
        await _clearContinuity(draft);
      }
      rethrow;
    }
    if (reply['action'] != action ||
        reply['id'] is! int ||
        action != 'create' && action != 'return' && reply['id'] != body['id'] ||
        area == 'supply' && reply['order']?['id'] != reply['id'] ||
        action == 'return' &&
            (reply['ref'] != body['ref'] ||
                reply['paid'] != body['paid'] ||
                reply['pending'] != body['pending'] ||
                reply['refund'] is! int ||
                reply['refund'] < 0 ||
                reply['at'] is! int ||
                reply['ticket'] is! int ||
                reply['product'] != null && reply['product'] != body['id'])) {
      throw const PosFailure(502);
    }
    final fresh = _withLocalCredit(_snapshot(await api.request('snapshot')));
    requireActive();
    final index = (fresh['shops'][0]['tills'] as List).indexOf(store.till);
    if (index >= 0) fresh['box'] = index;
    final previous = Map<String, dynamic>.of(_state);
    _state
      ..clear()
      ..addAll(fresh);
    if (!await persist()) {
      _state
        ..clear()
        ..addAll(previous);
      throw StateError('Libera espacio para confirmar el movimiento.');
    }
    return reply;
  }

  Future<RecordMap> retailCash(
    int received, {
    List<RecordMap>? containers,
  }) async {
    _counterCheck(allowCart: true);
    store.requirePermission('sell');
    if (!store.usesRetail || store.hasContainers != (containers != null)) {
      throw StateError('Revisa las presentaciones y los envases.');
    }
    if (store.wallet != null &&
        (store.packs.isNotEmpty || store.hasContainers)) {
      throw StateError('Retira la Wallet de este ticket.');
    }
    store.verifyRetail();
    final amount = total(store.lines);
    final deposit = containerTotal(containers ?? []);
    if (received < amount + deposit) {
      throw StateError('Falta efectivo para cubrir los envases.');
    }
    return _commitCounter('sales', {
      'ref': 'PT1${newOrderId().toUpperCase()}',
      'lines': terminalLines,
      'payments': {'Efectivo': amount},
      'received': received - deposit,
      'containers': ?containers,
      if (store.wallet != null)
        'walletToken': _resolve({
          'walletToken': store.wallet!['token'],
        })['walletToken'],
    });
  }
}

bool _sameDeposits(RecordMap body, RecordMap reply) {
  if (body['containers'] == null) return true;
  final requested = rows(body['containers']);
  if (reply['depositTotal'] != containerTotal(requested) ||
      reply['containers'] is! List ||
      reply['containers'].length != requested.length) {
    return false;
  }
  final byId = {for (final row in rows(reply['containers'])) row['id']: row};
  return requested.every((row) {
    final actual = byId[row['id']];
    return actual != null &&
        actual['returned'] == row['returned'] &&
        actual['paid'] == row['paid'] &&
        actual['deposit'] == row['deposit'];
  });
}

int containerTotal(Iterable<RecordMap> containers) => containers.fold<int>(
  0,
  (sum, e) => sum + (e['paid'] as int) * (e['deposit'] as int),
);
