part of 'store.dart';

bool isCreditSale(RecordMap sale) =>
    sale['method'] == 'Fiado' || sale['credit'] is RecordMap;

int outstanding(RecordMap sale) => sale['credit']?['outstanding'] ?? 0;
int waived(RecordMap sale) => sale['credit']?['waived'] ?? 0;
String creditDate(String day) =>
    DateFormat('dd/MM/yyyy').format(DateTime.parse(day));

String? creditBlock(RecordMap account, int charge) {
  if (account['blocked'] == true) return 'El propietario bloqueó esta cuenta.';
  if (account['overdue'] > 0) {
    return 'Hay un saldo vencido. Registra un abono antes de volver a fiar.';
  }
  if (charge <= 0) return 'Deja un saldo pendiente o cobra en efectivo.';
  if (charge + account['balance'] + (account['reserved'] ?? 0) >
      account['limit']) {
    return 'Se supera el límite de fiado. Revisa el efectivo inicial.';
  }
  return null;
}

// Identity, account statements and Wallet invitations never enter the snapshot
// or the regular offline queue. Only explicit confirmation can send a write.
extension CreditLedger on PosSync {
  void _checkCredit({bool recovery = false}) {
    requireActive();
    store.requirePermission('credit');
    if (store.shop['lanActive'] == true || LanRegister.unresolved(this)) {
      throw StateError(
        'Cierra y sincroniza el turno de la PC antes de usar fiado.',
      );
    }
    if (_creditBusy ||
        continuityDraft != null ||
        counterDraft != null ||
        refreshing ||
        syncing ||
        queue.isNotEmpty ||
        terminalDraft != null ||
        store.pendingRedemption != null ||
        (!recovery && (creditDraft != null || storageFailed))) {
      throw StateError(
        'Sincroniza la caja y confirma los pendientes antes de usar fiado.',
      );
    }
  }

  Future<RecordMap> _creditRequest(String path, RecordMap body) async {
    try {
      final result = await api.request(path, body);
      requireActive();
      return result;
    } on PosFailure catch (e) {
      if (e.status == 401) {
        _report(e);
        _creditChanged();
      }
      rethrow;
    }
  }

  Future<RecordMap> creditAccounts([int? id, int? before]) async {
    _checkCredit();
    final reply = await _creditRequest('credit-list', {
      'id': ?id,
      'before': ?before,
    });
    if (id == null) {
      if (reply['enabled'] is! bool ||
          reply['accounts'] is! List ||
          reply['today'] is! String ||
          DateTime.tryParse(reply['today']) == null) {
        throw const PosFailure(502);
      }
    } else if (reply['account']?['id'] != id ||
        reply['debts'] is! List ||
        reply['events'] is! List) {
      throw const PosFailure(502);
    }
    return reply;
  }

  Future<RecordMap> manageCredit(RecordMap body) async {
    _checkCredit();
    store.requireOwner();
    final action = body['action'];
    if (!const {
      'enable',
      'create',
      'update',
      'invite',
      'unlink',
      'adjust',
      'reschedule',
    }.contains(action)) {
      throw StateError('Acción no permitida.');
    }
    if (['adjust', 'reschedule'].contains(action) && store.cart.isNotEmpty) {
      throw StateError('Termina o pausa la venta antes de ajustar el saldo.');
    }
    // Retry the same write, never generate a new reference after a timeout.
    final request = {...body, 'requestId': newOrderId()};
    _creditBusy = true;
    try {
      RecordMap reply;
      try {
        reply = await _creditRequest('credit', request);
      } on PosFailure catch (e) {
        if (e.status < 500) rethrow;
        reply = await _creditRequest('credit', request);
      }
      if (action == 'invite') {
        if (!RegExp(r'^[a-fA-F0-9]{12}$').hasMatch(reply['code'] ?? '') ||
            reply['expires'] is! int) {
          throw const PosFailure(502);
        }
      } else if (action == 'enable') {
        if (reply['enabled'] != body['enabled']) throw const PosFailure(502);
      } else if (reply['account']?['id'] is! int ||
          action != 'create' && reply['account']['id'] != body['id']) {
        throw const PosFailure(502);
      }
      return reply;
    } finally {
      _creditBusy = false;
      if (['adjust', 'reschedule'].contains(action)) await refresh();
    }
  }

  Future<RecordMap> sellOnCredit(RecordMap account, String due, int cash) {
    _checkCredit();
    store.requirePermission('sell');
    if (store.wallet != null) {
      throw StateError(
        'Quita la Wallet del ticket. El fiado usa la cuenta vinculada por el propietario.',
      );
    }
    if (recoveryIssue != null) throw StateError(recoveryIssue!);
    if (store.hasContainers) throw StateError('Cobra los envases en efectivo.');
    if (store.hasRetail) store.verifyRetail();
    final amount = total(store.lines);
    if (store.cart.isEmpty ||
        cash < 0 ||
        cash >= amount ||
        store.lines.any(
          (l) => l['qty'] > store.available(store.find(l['id'])),
        )) {
      throw StateError('Revisa las existencias y el efectivo inicial.');
    }
    final issue = creditBlock(account, amount - cash);
    if (issue != null) throw StateError(issue);
    return _commitCredit('sales', {
      'ref': 'PT1${newOrderId().toUpperCase()}',
      'credit': {
        'id': account['id'],
        'version': account['version'],
        'due': due,
      },
      'lines': terminalLines,
      'payments': {'Efectivo': cash},
      'received': cash,
    }, amount);
  }

  Future<RecordMap> payCredit(RecordMap account, int amount, {int? ticket}) {
    _checkCredit();
    store.requirePermission('sell');
    if (amount < 1 || amount > account['balance']) {
      throw StateError('Revisa el importe del abono.');
    }
    return _commitCredit('credit', {
      'action': 'pay',
      'id': account['id'],
      'version': account['version'],
      'amount': amount,
      'ticket': ?ticket,
    }, amount);
  }

  Future<RecordMap> reverseCredit(
    RecordMap account,
    RecordMap entry,
    String reason,
  ) {
    _checkCredit();
    store.requireOwner();
    if (entry['kind'] != 'Abono' ||
        entry['amount'] >= 0 ||
        !reversalReasons.contains(reason)) {
      throw StateError('Revisa el último abono.');
    }
    return _commitCredit('credit', {
      'action': 'reverse',
      'id': account['id'],
      'version': account['version'],
      'event': entry['id'],
      'note': reason,
    }, -entry['amount']);
  }

  Future<RecordMap> returnCredit(RecordMap ticket, Map<int, int> selected) {
    _checkCredit();
    store.requirePermission('sell');
    if (!isCreditSale(ticket) ||
        !store.canRefund(ticket) ||
        !store.history.contains(ticket) ||
        selected.isEmpty) {
      throw StateError('Revisa el ticket y la autorización de devolución.');
    }
    final lines = <RecordMap>[];
    var amount = 0;
    for (final l in rows(ticket['lines'])) {
      final qty = selected[l['id']];
      if (qty == null) continue;
      final left = store.remaining(ticket, l);
      if (qty <= 0 || qty > left) throw StateError('Cantidad no disponible.');
      final value = refundAmount(l, left, qty);
      if (value < 1) throw StateError('Revisa la cantidad.');
      amount += value;
      lines.add({...l, 'qty': qty});
    }
    if (selected.length != lines.length) {
      throw StateError('Revisa los productos del ticket.');
    }
    return _commitCredit(
      'refunds',
      {
        'ref': store.reference(ticket),
        'lines': posLines(lines, price: false),
        'expectedCredited': store.credited(ticket),
        'expectedOutstanding': outstanding(ticket),
      },
      amount,
      waiver: waived(ticket),
    );
  }

  Future<RecordMap> _commitCredit(
    String path,
    RecordMap data,
    int amount, {
    int waiver = 0,
  }) async {
    if (path != 'sales' && (store.cart.isNotEmpty || store.wallet != null)) {
      throw StateError('Termina o pausa el ticket antes de continuar.');
    }
    final body = {
      ...data,
      'requestId': newOrderId(),
      'box': store.till,
      'shiftId': store.requireShift(),
    };
    checkPosBody(body);
    final draft = <String, dynamic>{
      'path': path,
      'body': body,
      'amount': amount,
      if (waiver > 0) 'waiver': waiver,
    };
    _state['creditDraft'] = draft;
    _creditBusy = true;
    try {
      if (!await persist()) {
        _state.remove('creditDraft');
        throw StateError(
          'Libera espacio en el dispositivo antes de continuar.',
        );
      }
      return await _confirmCredit(draft, retry: false);
    } finally {
      _creditBusy = false;
      _creditChanged();
    }
  }

  Future<RecordMap> recoverCredit({Future<bool> Function()? authorize}) async {
    final draft = creditDraft;
    if (draft == null) throw StateError('Sin movimientos pendientes.');
    _checkCredit(recovery: true);
    store.requirePermission('sell');
    _creditBusy = true;
    try {
      return await _confirmCredit(draft, retry: true, authorize: authorize);
    } finally {
      _creditBusy = false;
      _creditChanged();
    }
  }

  Future<RecordMap> _confirmCredit(
    RecordMap draft, {
    required bool retry,
    Future<bool> Function()? authorize,
  }) async {
    final String path = draft['path'];
    final RecordMap body = draft['body'];
    final int amount = draft['amount'];
    if (!(path == 'sales' && body['credit'] is RecordMap ||
        path == 'credit' && const {'pay', 'reverse'}.contains(body['action']) ||
        path == 'refunds' && body['expectedOutstanding'] is int)) {
      throw const PosFailure(409);
    }
    RecordMap? result;
    if (retry) {
      final lookup = await _creditRequest('credit-list', {
        'attempt': body['requestId'],
      });
      if (lookup['found'] == true && lookup['result'] is RecordMap) {
        result = lookup['result'];
      } else if (lookup['found'] != false) {
        throw const PosFailure(502);
      } else if (store.sharedRegister &&
          (path == 'sales' || body['action'] == 'reverse') &&
          await authorize?.call() != true) {
        throw StateError(
          'Confirma tu identidad antes de volver a enviar el movimiento.',
        );
      }
    }
    try {
      result ??= await _creditRequest(path, body);
    } on PosFailure catch (e) {
      // A definitive rejection leaves the ticket intact. For any uncertain
      // outcome preserve the exact reference, lines and original shift.
      if ([400, 403, 404, 409, 413, 422].contains(e.status)) {
        _state.remove('creditDraft');
        if (!await persist()) _state['creditDraft'] = draft;
      }
      rethrow;
    }
    if (!_creditMatches(path, body, amount, draft['waiver'] ?? 0, result)) {
      throw const PosFailure(502);
    }
    // A verified snapshot is the only source of final stock and cash. Keep
    // the journal recoverable even when this second request fails.
    final fresh = _withLocalCredit(_snapshot(await api.request('snapshot')));
    requireActive();
    final index = (fresh['shops'][0]['tills'] as List).indexOf(store.till);
    if (index >= 0) fresh['box'] = index;
    final previous = Map<String, dynamic>.of(_state);
    final cart = Map<int, int>.of(store.cart);
    final discounts = Map<int, int>.of(store.discounts);
    _state
      ..clear()
      ..addAll(fresh);
    store.cart.clear();
    store.discounts.clear();
    if (!await persist()) {
      _state
        ..clear()
        ..addAll(previous);
      store.cart.addAll(cart);
      store.discounts.addAll(discounts);
      throw StateError('Libera espacio para recuperar la confirmación.');
    }
    store.packs.clear();
    failure = null;
    error = null;
    recoveryIssue = null;
    if (path == 'sales') {
      return store.lookupReceipt(body['ref']) ??
          {...result, 'box': index >= 0 ? index : store.box};
    }
    return result;
  }

  bool _creditMatches(
    String path,
    RecordMap body,
    int amount,
    int waiver,
    RecordMap reply,
  ) {
    if (path == 'sales') {
      final credit = reply['credit'];
      return reply['method'] == 'Fiado' &&
          reply['id'] is int &&
          reply['id'] > 0 &&
          reply['total'] == amount &&
          reply['received'] == body['received'] &&
          reply['ref'] == body['ref'] &&
          reply['box'] == body['box'] &&
          credit is RecordMap &&
          credit['id'] == body['credit']['id'] &&
          credit['due'] == body['credit']['due'] &&
          credit['original'] == amount - body['received'] &&
          credit['outstanding'] == credit['original'] &&
          (reply['payments']?['Efectivo'] ?? 0) == body['received'] &&
          _sameReceiptLines(body['lines'], reply['lines']);
    }
    if (path == 'refunds') {
      final reduction = amount.clamp(0, body['expectedOutstanding']);
      final cancelled = (amount - reduction).clamp(0, waiver);
      return _matchesReceipt(path, body, reply) &&
          reply['refund']['total'] == amount &&
          (reply['refund']['creditReduction'] ?? 0) == reduction + cancelled &&
          (reply['refund']['waivedReduction'] ?? 0) == cancelled &&
          (reply['refund']['payments']?['Efectivo'] ?? 0) ==
              (amount - reduction - waiver).clamp(0, amount);
    }
    if (reply['account']?['id'] != body['id'] || reply['events'] is! List) {
      return false;
    }
    final events = rows(reply['events']);
    if (body['action'] == 'reverse') {
      return events.length == 1 &&
          events.first['kind'] == 'Reverso' &&
          events.first['amount'] == amount &&
          events.first['box'] == body['box'];
    }
    return events.isNotEmpty &&
        events.every(
          (event) =>
              event['kind'] == 'Abono' &&
              event['box'] == body['box'] &&
              event['amount'] is int &&
              event['amount'] < 0 &&
              (body['ticket'] == null || event['ticket'] == body['ticket']),
        ) &&
        events.fold<int>(0, (sum, event) => sum - (event['amount'] as int)) ==
            amount;
  }
}

const reversalReasons = [
  'Importe incorrecto',
  'Cuenta equivocada',
  'Registro duplicado',
];
