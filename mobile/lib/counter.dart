part of 'store.dart';

const cashValues = [
  100000,
  50000,
  20000,
  10000,
  5000,
  2000,
  1000,
  500,
  200,
  100,
  50,
  20,
  10,
  5,
];
int countedCash(Map<String, int> pieces) {
  var total = 0;
  for (final e in pieces.entries) {
    final value = int.tryParse(e.key);
    if (value == null ||
        !cashValues.contains(value) ||
        value.toString() != e.key ||
        e.value < 0 ||
        e.value > 999999) {
      throw StateError('Revisa la cantidad de billetes y monedas.');
    }
    total += value * e.value;
  }
  if (total > 99999999999) throw StateError('El importe es demasiado alto.');
  return total;
}

extension CounterMode on Store {
  bool get hasCounter => pos != null && shop['shared'] is bool;
  bool get sharedRegister => hasCounter && shop['shared'] == true;
  bool get quickDesk =>
      hasCounter &&
      can('sell') &&
      (prefs.getBool('${pos!.key}.quick') ??
          (sharedRegister &&
              pos!.profile['scope']['role'] == 'cashier' &&
              !can('prices') &&
              !can('inventory') &&
              !can('finance')));
  bool get canImport => can('prices') && can('inventory');
  Future<void> setQuickDesk(bool enabled) async {
    if (pos != null) await prefs.setBool('${pos!.key}.quick', enabled);
  }
}

extension CounterCommands on PosSync {
  Future<void> revalidate(String password, {bool unlock = false}) async {
    if (locked || counterLocked && !unlock) throw const PosFailure(401);
    if (password.isEmpty) throw StateError('Escribe tu contraseña.');
    final result = await api.request('revalidate', {
      'password': password,
      if (unlock) 'unlock': true,
    });
    if (locked || result['ok'] != true) throw const PosFailure(403);
  }

  Future<bool> reserveDrawer(RecordMap sale, String box, String shift) async {
    try {
      requireActive();
      if (shift.isEmpty ||
          store.requireShift() != shift ||
          store.till != box ||
          store.shop['lanActive'] == true) {
        return false;
      }
      await sync();
      requireActive();
      if (queue.isNotEmpty ||
          store.till != box ||
          store.requireShift() != shift) {
        return false;
      }
      final id =
          (_state['bindings'] as Map?)?[sale['id'].toString()] ?? sale['id'];
      final result = await api.request('drawer', {
        'ticket': id,
        'box': box,
        'shiftId': shift,
      });
      return !locked && !counterLocked && result['reserved'] == true;
    } catch (_) {
      // The server may have consumed the single-use reservation.
      return false;
    }
  }

  void _counterCheck({
    bool allowCart = false,
    bool recovery = false,
    bool terminal = false,
  }) {
    requireActive();
    if (store.shop['lanActive'] == true || LanRegister.unresolved(this)) {
      throw StateError('Termina el turno de la PC antes de continuar.');
    }
    if (!allowCart && (store.cart.isNotEmpty || store.wallet != null)) {
      throw StateError(
        'Termina o pausa el ticket y quita la Wallet antes de continuar.',
      );
    }
    if (_creditBusy ||
        refreshing ||
        syncing ||
        queue.isNotEmpty ||
        creditDraft != null ||
        !terminal && terminalDraft != null ||
        store.pendingRedemption != null ||
        !recovery &&
            (counterDraft != null ||
                continuityDraft != null ||
                storageFailed)) {
      throw StateError(
        'Sincroniza la caja y confirma los pendientes antes de continuar.',
      );
    }
  }

  Future<RecordMap> counterList([List<RecordMap>? items]) async {
    requireActive();
    if (items != null) {
      store.requirePermission('prices');
      store.requirePermission('inventory');
      checkPosBody({'rows': items});
    }
    return _creditRequest('counter-list', {'rows': ?items});
  }

  Future<RecordMap> counterChange(RecordMap payload) async {
    final action = payload['action'];
    switch (action) {
      case 'request':
        store.requirePermission('sell');
      case 'shared':
        store.requireOwner();
      case 'dismiss':
        store.requirePermission('prices');
      case 'import' || 'undo':
        store.requirePermission('inventory');
        store.requirePermission('prices');
      default:
        throw StateError('Acción desconocida.');
    }
    final light = action == 'request' || action == 'dismiss';
    if (light) {
      requireActive();
      if (store.shop['lanActive'] == true || LanRegister.unresolved(this)) {
        throw StateError('Revisa la caja local.');
      }
    } else {
      _counterCheck();
    }
    final request = {...payload, 'requestId': newOrderId()};
    checkPosBody(request);
    if (!light) _creditBusy = true;
    try {
      RecordMap result;
      try {
        result = await _creditRequest('counter', request);
      } on PosFailure catch (e) {
        if (e.status < 500) rethrow;
        final status = await _creditRequest('counter-list', {
          'attempt': request['requestId'],
        });
        if (status['found'] == true && status['result'] is RecordMap) {
          result = status['result'];
        } else if (status['found'] == false) {
          result = await _creditRequest('counter', request);
        } else {
          throw const PosFailure(502);
        }
      }
      if (action == 'shared') {
        store.shop['shared'] = payload['enabled'];
        await persist();
        _creditChanged();
      } else if (action == 'import' || action == 'undo') {
        if (result['count'] is! int ||
            result['id'] is! int ||
            action == 'undo' && result['id'] != payload['id']) {
          throw const PosFailure(502);
        }
        _state['dirty'] = true;
      }
      return result;
    } finally {
      if (!light) {
        _creditBusy = false;
        await refresh();
      }
    }
  }

  Future<RecordMap> cashList({
    String? box,
    String? from,
    String? to,
    Object? actor,
    String? age,
    PosApi? branch,
  }) async {
    requireActive();
    if (!store.isOwner && (actor != null || age != null || branch != null)) {
      throw const PosFailure(403);
    }
    final result = await (branch ?? api).request('cash-list', {
      'box': ?box,
      'from': ?from,
      'to': ?to,
      'actor': ?actor,
      'age': ?age,
    });
    requireActive();
    if (result['movements'] is! List ||
        result['cuts'] is! List ||
        result['today'] is! String) {
      throw const PosFailure(502);
    }
    return result;
  }

  Future<RecordMap> cashAction(
    String action, {
    int? amount,
    String? concept,
    String? category,
    Map<String, int>? pieces,
    int? firstId,
  }) async {
    _counterCheck();
    store.requirePermission('tills');
    if (action == 'expense') store.requirePermission('finance');
    if (action == 'count') {
      if (pieces == null) throw StateError('Falta el conteo.');
      countedCash(pieces);
    } else if (!['in', 'out', 'expense'].contains(action) ||
        amount == null ||
        amount < 1 ||
        amount > 99999999999 ||
        concept == null ||
        concept.trim().isEmpty ||
        concept.trim().length > 100) {
      throw StateError('Revisa el importe y el concepto.');
    }
    return _commitCounter('cash', {
      'action': action,
      'pieces': ?pieces,
      'firstId': ?firstId,
      'amount': ?amount,
      'concept': ?concept?.trim(),
      'category': ?category,
    });
  }

  Future<RecordMap> chargeDiscount(
    Map<String, int> payments,
    int received, {
    String? paymentRef,
  }) async {
    _counterCheck(allowCart: true, terminal: paymentRef != null);
    store.requirePermission('sell');
    store.requirePermission('discounts');
    if (!store.sharedRegister ||
        store.discounts.isEmpty ||
        store.cart.isEmpty ||
        total(store.lines) != payments.values.fold<int>(0, (a, b) => a + b)) {
      throw StateError('Revisa el ticket con descuento.');
    }
    if (terminalDraft != null &&
        (terminalDraft!['order'] == null ||
            paymentRef != "MP-${terminalDraft!['order']}" ||
            terminalDraft!['amount'] != total(store.lines) ||
            jsonEncode(terminalDraft!['lines']) != jsonEncode(terminalLines))) {
      throw StateError('Revisa la venta pendiente en la terminal.');
    }
    store.checkCheckout(payments, received, paymentRef: paymentRef);
    return _commitCounter('sales', {
      'ref': 'PT1${newOrderId().toUpperCase()}',
      'lines': terminalLines,
      'received': received,
      'payments': payments,
      'paymentRef': ?paymentRef,
      if (store.wallet != null)
        'walletToken': _resolve({
          'walletToken': store.wallet!['token'],
        })['walletToken'],
    });
  }

  Future<RecordMap> _commitCounter(String path, RecordMap data) async {
    final body = <String, dynamic>{
      ...data,
      'requestId': newOrderId(),
      'box': store.till,
      'shiftId': store.requireShift(),
    };
    checkPosBody(body);
    final delegated = path == 'sales' && store.delegatedBuyer;
    final draft = <String, dynamic>{
      'path': path,
      'body': body,
      if (delegated) 'delegated': true,
    };
    _state['counterDraft'] = delegated
        ? {...draft, 'body': {...body}..remove('walletToken')}
        : draft;
    _creditBusy = true;
    try {
      if (!await persist()) {
        _state.remove('counterDraft');
        throw StateError('Libera espacio para guardar el movimiento.');
      }
      return await _confirmCounter(draft);
    } finally {
      _creditBusy = false;
      _creditChanged();
    }
  }

  Future<RecordMap> recoverCounter({Future<bool> Function()? authorize}) async {
    final draft = counterDraft;
    if (draft == null) throw StateError('Sin movimientos pendientes.');
    _counterCheck(
      recovery: true,
      allowCart: draft['path'] == 'sales',
      terminal: draft['path'] == 'sales',
    );
    _creditBusy = true;
    try {
      return await _confirmCounter(draft, retry: true, authorize: authorize);
    } finally {
      _creditBusy = false;
      _creditChanged();
    }
  }

  Future<RecordMap> _confirmCounter(
    RecordMap draft, {
    bool retry = false,
    Future<bool> Function()? authorize,
  }) async {
    final String path = draft['path'];
    final RecordMap body = draft['body'];
    final sale = path == 'sales', count = body['action'] == 'count';
    if (!sale && path != 'cash') throw const PosFailure(409);
    RecordMap? reply;
    if (retry) {
      final status = await _creditRequest(
        body['external'] != null
            ? 'continuity-list'
            : sale && (retailTicket(body) || draft['delegated'] == true)
            ? 'retail-list'
            : sale
            ? 'counter-list'
            : 'cash-list',
        {'attempt': body['requestId']},
      );
      if (status['found'] == true && status['result'] is RecordMap) {
        reply = status['result'];
      } else if (status['found'] != false) {
        throw const PosFailure(502);
      } else if (draft['delegated'] == true) {
        _state.remove('counterDraft');
        if (!await persist()) _state['counterDraft'] = draft;
        store.chooseWallet(null);
        throw StateError(
          'No se registró la venta. Comprueba el ticket y pide un QR nuevo.',
        );
      } else if (store.sharedRegister &&
          (sale &&
                  rows(body['lines']).any((l) => l['manualDiscount'] != null) ||
              ['out', 'expense'].contains(body['action'])) &&
          await authorize?.call() != true) {
        throw StateError(
          'Hace falta tu confirmación para volver a enviar el movimiento.',
        );
      }
    }
    try {
      reply ??= await _creditRequest(path, body);
    } on PosFailure catch (e) {
      if ([400, 403, 404, 409, 413, 422].contains(e.status)) {
        final safe = _state.remove('counterDraft');
        if (!await persist()) _state['counterDraft'] = safe;
        if (draft['delegated'] == true) {
          store.chooseWallet(null);
          throw StateError(
            'Venta sin confirmar. Revisa el cupo, el turno y los productos. Pide otro QR.',
          );
        }
      }
      rethrow;
    }
    final valid = sale
        ? _matchesReceipt(path, body, reply) &&
              (draft['delegated'] != true || reply['walletLinked'] == true) &&
              _sameDeposits(body, reply) &&
              (body['external'] == null ||
                  reply['external']?['verified'] == true &&
                      reply['external']?['method'] ==
                          (body['payments'] as Map).keys.single &&
                      (reply['external']?['reference'] as String?)
                              ?.toUpperCase() ==
                          (body['external']['reference'] as String)
                              .toUpperCase())
        : count
        ? reply['id'] is int &&
              (reply['recount'] == true ||
                  reply['open'] == false &&
                      reply['shiftId'] == body['shiftId'] &&
                      reply['name'] == body['box'] &&
                      reply['count'] ==
                          countedCash(Map<String, int>.from(body['pieces'])))
        : reply['kind'] == body['action'] &&
              reply['box'] == body['box'] &&
              reply['amount'] == body['amount'] &&
              reply['shiftId'] == body['shiftId'] &&
              reply['id'] is int;
    if (!valid) throw const PosFailure(502);
    final previous = Map<String, dynamic>.of(_state);
    final cart = {...store.cart}, discounts = {...store.discounts};
    if (sale || count && reply['recount'] != true) {
      final fresh = _withLocalCredit(_snapshot(await api.request('snapshot')));
      requireActive();
      final index = (fresh['shops'][0]['tills'] as List).indexOf(store.till);
      if (index >= 0) fresh['box'] = index;
      _state
        ..clear()
        ..addAll(fresh);
      store.cart.clear();
      store.discounts.clear();
    } else {
      _state.remove('counterDraft');
      _state['dirty'] = true;
    }
    if (!await persist()) {
      _state
        ..clear()
        ..addAll(previous);
      store.cart.addAll(cart);
      store.discounts.addAll(discounts);
      throw StateError('Libera espacio para recuperar el comprobante.');
    }
    if (sale) {
      store.packs.clear();
      store.chooseWallet(null);
      return store.lookupReceipt(body['ref']) ?? {...reply, 'box': store.box};
    }
    return reply;
  }
}
