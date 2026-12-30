part of 'store.dart';

bool isExternalSale(RecordMap sale) => sale['external'] is Map;
String externalMethod(String method) => method == 'Transferencia'
    ? 'Transferencia verificada en banco'
    : 'Terminal externa';
bool validReference(String raw) =>
    RegExp(r'^[A-Za-z0-9._/-]{3,80}$').hasMatch(raw);
String provisionalFolio(RecordMap credit) =>
    "R${credit['reservation']}-${credit['seq']}";
bool _prepared(RecordMap item) =>
    item['path'] == 'sales' && item['body']?['credit']?['reservation'] is int;
int provisionalAmount(RecordMap body) =>
    rows(body['lines'])
        .fold(0, (n, item) => n + lineAmount(item, item['qty'], item['price']));

bool _preparedReceipt(RecordMap sent, RecordMap reply) {
  final credit = sent['credit'];
  final amount = provisionalAmount(sent);
  return reply['method'] == 'Fiado' &&
      reply['id'] is int &&
      reply['id'] > 0 &&
      reply['ref'] == sent['ref'] &&
      reply['box'] == sent['box'] &&
      reply['received'] == 0 &&
      reply['total'] == amount &&
      reply['credit']?['id'] == credit['id'] &&
      reply['credit']?['due'] == credit['due'] &&
      reply['credit']?['original'] == amount &&
      reply['credit']?['provisional'] == provisionalFolio(credit) &&
      _sameReceiptLines(sent['lines'], reply['lines']);
}

extension ContinuityAccess on Store {
  bool get continuity => pos != null && shop['continuity'] == true;
}

extension Continuity on PosSync {
  RecordMap? get continuityDraft => _state['continuityDraft'];
  List<RecordMap> get preparedCredit => rows(_state['preparedCredit'] ?? []);
  List<RecordMap> get provisionalSales => queue.where(_prepared).toList();
  String get _deviceKey => '$key.credit.device';
  String? get _device => prefs.getString(_deviceKey);
  Future<String> _ensureDevice() async {
    final previous = _device;
    if (previous != null) return previous;
    if (preparedCredit.isNotEmpty || provisionalSales.isNotEmpty) {
      throw StateError(
        'Falta la clave de este equipo. No vuelvas a fiar hasta conciliar.',
      );
    }
    final secret = '${newOrderId()}${newOrderId()}';
    if (!await prefs.setString(_deviceKey, secret)) {
      await prefs.reload();
      throw StateError('Libera espacio antes de reservar.');
    }
    return secret;
  }

  RecordMap _withLocalCredit(RecordMap snapshot) {
    if (preparedCredit.isNotEmpty) snapshot['preparedCredit'] = preparedCredit;
    return snapshot;
  }

  Future<RecordMap> externalSale(
    String method,
    String reference, {
    required bool verified,
  }) async {
    _counterCheck(allowCart: true);
    store.requirePermission('sell');
    if (store.delegatedBuyer) throw StateError('Compra autorizada solo en efectivo.');
    if (store.hasContainers || store.packs.isNotEmpty && store.wallet != null) {
      throw StateError(
        'Separa los envases y quita la Wallet para cobrar presentaciones.',
      );
    }
    if (store.hasRetail) store.verifyRetail();
    final amount = total(store.lines);
    final ref = reference.trim();
    if (!store.continuity ||
        !['Tarjeta', 'Transferencia'].contains(method) ||
        !verified ||
        !validReference(ref) ||
        store.cart.isEmpty ||
        amount <= 0 ||
        recoveryIssue != null ||
        store.lines.any(
          (l) => l['qty'] > store.available(store.find(l['id'])),
        )) {
      throw StateError(
        'Revisa la referencia, la verificación y los productos del ticket.',
      );
    }
    if (store.discounts.isNotEmpty) store.requirePermission('discounts');
    final wallet = store.wallet == null
        ? null
        : _resolve({'walletToken': store.wallet!['token']})['walletToken'];
    if (store.wallet != null && wallet == null) {
      throw StateError('Vuelve a vincular la Wallet antes de cobrar.');
    }
    return _commitCounter('sales', {
      'ref': 'PT1${newOrderId().toUpperCase()}',
      'lines': terminalLines,
      'payments': {method: amount},
      'received': amount,
      'external': {'reference': ref, 'verified': true},
      'walletToken': ?wallet,
    });
  }

  Future<RecordMap> continuityList({List<RecordMap>? statement}) async {
    requireActive();
    if (statement != null) store.requirePermission('finance');
    final body = <String, dynamic>{
      if (statement != null) 'rows': statement else 'device': ?_device,
    };
    checkPosBody(body);
    final answer = await _creditRequest('continuity-list', body);
    if (statement != null) {
      if (answer['errors'] is! List || answer['valid'] is! bool) {
        throw const PosFailure(502);
      }
      return answer;
    }
    if (answer['external'] is! List ||
        answer['reservations'] is! List ||
        answer['now'] is! int) {
      throw const PosFailure(502);
    }
    return answer;
  }

  Future<List<RecordMap>> refreshPrepared() async {
    _counterCheck(allowCart: true);
    store.requireOwner();
    final started = DateTime.now().millisecondsSinceEpoch;
    final answer = await continuityList();
    _counterCheck(allowCart: true);
    final mine = rows(answer['reservations']).where((r) => r['mine'] == true);
    final previous = preparedCredit;
    _state['preparedCredit'] = [
      for (final r in mine) _saveReservation(r, answer['now'], started),
    ];
    if (!await persist()) {
      _state['preparedCredit'] = previous;
      throw StateError('No se guardaron los cupos.');
    }
    _creditChanged();
    return rows(answer['reservations'])
        .where((r) => r['mine'] != true)
        .toList();
  }

  // Persist the device key separately from all business documents. No
  // customer name, event history, invitation or contact enters this cache.
  RecordMap _saveReservation(RecordMap r, int server, int clock) {
    if (r['id'] is! int ||
        r['account'] is! int ||
        r['expires'] is! int ||
        r['remaining'] is! int ||
        r['next'] is! int ||
        r['due'] is! String ||
        r['shiftId'] is! String ||
        r['box'] is! String) {
      throw const PosFailure(502);
    }
    return {
      for (final field in [
        'id',
        'account',
        'expires',
        'remaining',
        'amount',
        'next',
        'due',
        'box',
        'shiftId',
      ])
        field: r[field],
      'server': server,
      'clock': clock,
      'last': clock,
    };
  }

  Future<RecordMap> continuityChange(RecordMap data) async {
    _counterCheck(allowCart: true);
    final action = data['action'];
    if (action == 'match') {
      store.requirePermission('finance');
    } else {
      store.requireOwner();
      if (!const [
        'reserve',
        'release',
        'consent',
        'dispute',
        'resolve',
        'remind',
      ].contains(action)) {
        throw StateError('Acción desconocida.');
      }
    }
    if (!store.continuity || continuityDraft != null) {
      throw StateError('Revisa los pendientes de la caja.');
    }
    final request = <String, dynamic>{
      ...data,
      'requestId': newOrderId(),
      if (action == 'reserve') ...{
        'box': store.till,
        'shiftId': store.requireShift(),
      },
    };
    checkPosBody(request);
    _creditBusy = true;
    try {
      if (action == 'reserve') await _ensureDevice();
      final draft = <String, dynamic>{
        'started': DateTime.now().millisecondsSinceEpoch,
        'body': {
          for (final field in request.entries)
            if (!['message', 'question', 'answer'].contains(field.key))
              field.key: field.value,
        },
      };
      _state['continuityDraft'] = draft;
      if (!await persist()) {
        _state.remove('continuityDraft');
        throw StateError('Libera espacio antes de continuar.');
      }
      return await _finishContinuity(draft, input: request);
    } finally {
      _creditBusy = false;
      _creditChanged();
    }
  }

  Future<RecordMap> recoverContinuity({
    Future<bool> Function()? authorize,
  }) async {
    final draft = continuityDraft;
    if (draft == null) throw StateError('No hay movimientos pendientes.');
    _counterCheck(recovery: true, allowCart: true);
    _creditBusy = true;
    try {
      if (draft['area'] != null) {
        return await _confirmStock(draft, authorize: authorize);
      }
      return await _finishContinuity(draft, authorize: authorize);
    } finally {
      _creditBusy = false;
      _creditChanged();
    }
  }

  Future<void> _clearContinuity(RecordMap draft) async {
    _state.remove('continuityDraft');
    if (!await persist()) {
      _state['continuityDraft'] = draft;
      throw StateError('Libera espacio para confirmar el resultado.');
    }
  }

  Future<RecordMap> _finishContinuity(
    RecordMap draft, {
    RecordMap? input,
    Future<bool> Function()? authorize,
  }) async {
    final RecordMap body = input ?? draft['body'];
    final action = body['action'];
    RecordMap? result;
    if (input == null) {
      final lookup = await _creditRequest('continuity-list', {
        'attempt': body['requestId'],
      });
      if (lookup['found'] == true && lookup['result'] is RecordMap) {
        result = lookup['result'];
      } else if (lookup['found'] != false) {
        throw const PosFailure(502);
      } else if (['remind', 'dispute', 'resolve'].contains(action)) {
        // Never recreate private text on disk or automatically share it.
        await _clearContinuity(draft);
        throw StateError(
          'No se registró el mensaje. Revísalo de nuevo desde Fiado.',
        );
      } else if (action == 'reserve' &&
          store.sharedRegister &&
          await authorize?.call() != true) {
        throw StateError('Confirma tu identidad para reservar.');
      }
    }
    if (result == null) {
      final device = ['reserve', 'release'].contains(action) ? _device : null;
      if (['reserve', 'release'].contains(action) && device == null) {
        throw StateError('Falta la clave de esta caja.');
      }
      try {
        result = await _creditRequest('continuity', {
          ...body,
          'device': ?device,
        });
      } on PosFailure catch (e) {
        if ([400, 403, 404, 409, 413, 422].contains(e.status)) {
          await _clearContinuity(draft);
        }
        rethrow;
      }
    }
    if (result['action'] != action || result['id'] is! int) {
      throw const PosFailure(502);
    }
    if (action == 'match') {
      final entries = rows(body['rows']);
      if (result['count'] != entries.length ||
          result['total'] !=
              entries.fold<int>(0, (n, r) => n + (r['amount'] as int))) {
        throw const PosFailure(502);
      }
      _state['dirty'] = true;
    }
    if (action == 'reserve') {
      final RecordMap reserve = result['reservation'];
      if (reserve['account'] != body['account'] ||
          reserve['amount'] != body['amount'] ||
          reserve['id'] != result['id'] ||
          reserve['box'] != body['box'] ||
          reserve['shiftId'] != body['shiftId'] ||
          reserve['due'] != body['due']) {
        throw const PosFailure(502);
      }
      final local = _saveReservation(reserve, result['now'], draft['started']);
      _state['preparedCredit'] = [
        ...preparedCredit.where((r) => r['id'] != local['id']),
        local,
      ];
    } else if (action == 'release') {
      if (result['id'] != body['id']) throw const PosFailure(502);
      _state['preparedCredit'] = preparedCredit
          .where((r) => r['id'] != body['id'])
          .toList();
    }
    await _clearContinuity(draft);
    return result;
  }

  String? unavailableCredit(RecordMap cap, int amount, {int? clock}) {
    final local = clock ?? DateTime.now().millisecondsSinceEpoch;
    if (!canRetry && provisionalSales.isNotEmpty) {
      return 'Hay folios pendientes de corregir. Revisa el precio y las existencias antes de reintentar.';
    }
    if (_device == null) return 'Falta la clave de la reserva.';
    if (local < cap['clock'] || local < cap['last']) {
      return 'Cambió la hora del equipo. Actualiza con internet.';
    }
    if (cap['server'] + local - cap['clock'] >= cap['expires']) {
      return 'Cupo vencido. Sincroniza y libera el saldo reservado.';
    }
    if (cap['remaining'] < amount || cap['remaining'] <= 0) {
      return 'El cupo restante no cubre la compra.';
    }
    if (!store.open ||
        store.till != cap['box'] ||
        store.requireShift() != cap['shiftId']) {
      return 'Cupo de otra caja o turno.';
    }
    return null;
  }

  Future<RecordMap> spendPrepared(int id) async {
    requireActive();
    store.checkBasicTicket();
    store.requireOwner();
    store.requirePermission('credit');
    store.requirePermission('sell');
    if (!store.continuity ||
        store.shop['lanActive'] == true ||
        LanRegister.unresolved(this) ||
        _creditBusy ||
        syncing ||
        refreshing ||
        storageFailed ||
        held.isNotEmpty ||
        terminalDraft != null ||
        creditDraft != null ||
        counterDraft != null ||
        continuityDraft != null ||
        store.pendingRedemption != null ||
        recoveryIssue != null ||
        store.discounts.isNotEmpty ||
        store.wallet != null) {
      throw StateError(
        'Revisa los pendientes. La venta con cupo requiere un ticket sin descuentos ni Wallet.',
      );
    }
    final items = store.lines;
    final amount = total(items);
    if (items.isEmpty ||
        amount <= 0 ||
        items.any(
          (l) =>
              l['qty'] <= 0 ||
              l['total'] <= 0 ||
              l['qty'] > store.available(store.find(l['id'])),
        )) {
      throw StateError('Revisa las cantidades y las existencias.');
    }
    final cap = preparedCredit.where((r) => r['id'] == id).firstOrNull;
    if (cap == null) throw StateError('Cupo no disponible en este equipo.');
    final clock = DateTime.now().millisecondsSinceEpoch;
    final issue = unavailableCredit(cap, amount, clock: clock);
    if (issue != null) throw StateError(issue);
    final credit = <String, dynamic>{
      'id': cap['account'],
      'due': cap['due'],
      'reservation': id,
      'seq': cap['next'],
      'createdAt': cap['server'] + clock - cap['clock'],
    };
    final body = <String, dynamic>{
      'box': store.till,
      'ref': 'PT1${newOrderId().toUpperCase()}',
      'credit': credit,
      'lines': posLines(items),
      'payments': {'Efectivo': 0},
      'received': 0,
    };
    checkPosBody({
      ...body,
      'credit': {...credit, 'device': _device},
      'shiftId': store.requireShift(),
      'requestId': '0' * 32,
    });
    final backup = jsonEncode(_state);
    final cart = {...store.cart};
    final folio = provisionalFolio(credit);
    try {
      record('sales', body);
      _creditBusy = true;
      for (final line in items) {
        store._consume(line, 'Fiado provisional $folio');
      }
      cap['remaining'] -= amount;
      cap['next']++;
      cap['last'] = clock;
      store.cart.clear();
      if (!await persist()) {
        throw StateError(
          'No se pudo guardar. Conserva la mercancía y libera espacio.',
        );
      }
      return {
        'provisional': folio,
        'total': amount,
        'lines': items,
        'account': cap['account'],
        'due': cap['due'],
      };
    } catch (_) {
      _state
        ..clear()
        ..addAll(jsonDecode(backup) as RecordMap);
      store.cart
        ..clear()
        ..addAll(cart);
      rethrow;
    } finally {
      _creditBusy = false;
      _creditChanged();
    }
  }

  Future<RecordMap> _postPrepared(RecordMap body) async {
    final check = await api.request('continuity-list', {
      'attempt': body['requestId'],
    });
    if (check['found'] == true && check['result'] is RecordMap) {
      return check['result'];
    }
    if (check['found'] != false || _device == null) throw const PosFailure(502);
    return api.request('sales', {
      ...body,
      'credit': {...body['credit'], 'device': _device},
    });
  }
}
