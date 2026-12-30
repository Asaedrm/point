part of 'store.dart';

const posUrl = String.fromEnvironment('POINT_POS_URL');
const shopDomain = posUrl == PosApi.stagingOrigin
    ? 'staging.cobrario.com'
    : 'cobrario.com';

class PosFailure implements Exception {
  final int status;
  const PosFailure(this.status);
  @override
  String toString() => switch (status) {
    400 || 422 => 'Revisa los datos de la operación.',
    401 => 'Credenciales incorrectas o sesión vencida. Vuelve a ingresar.',
    403 => 'Tu cuenta no tiene permiso para esta acción.',
    404 => 'El registro solicitado no está disponible.',
    409 => 'Hay un conflicto con los datos del servidor.',
    429 => 'Demasiadas solicitudes. Reintenta en un momento.',
    _ => 'No se pudo conectar con Cobrario. Verifica la conexión.',
  };
}

// The service credential stays on the bridge. Only the native vault may retain a session.
class PosApi extends WalletApi {
  static const stagingOrigin = 'https://api.staging.cobrario.com';
  static const productionOrigin = 'https://api.cobrario.com';
  // Existing pilot builds use the production hostname until the DNS cutover.
  bool get isProduction =>
      origin.origin == productionOrigin &&
      const String.fromEnvironment('POINT_ENVIRONMENT') == 'production';
  bool get isStaging =>
      origin.origin == stagingOrigin ||
      (origin.origin == productionOrigin && !isProduction);
  String get storageOrigin =>
      isProduction ? 'production:${origin.origin}' : origin.origin;
  final Uri origin;
  final String? _session;
  final String? branch;
  final int? expires;
  // Keep the device credential only until the native vault accepts it.
  String? _pendingDevice;
  Digest? _deviceDigest;
  int? _deviceExpires;

  PosApi(String base, {this._session, this.branch, this.expires})
    : origin = Uri.parse(base) {
    if (origin.host.isEmpty ||
        origin.userInfo.isNotEmpty ||
        (origin.path.isNotEmpty && origin.path != '/') ||
        origin.hasQuery ||
        origin.hasFragment ||
        !(origin.scheme == 'https' ||
            origin.scheme == 'http' &&
                const [
                  '127.0.0.1',
                  'localhost',
                  '::1',
                ].contains(origin.host))) {
      throw const FormatException('Usa HTTPS o un servidor local.');
    }
  }

  PosApi select(String id) =>
      PosApi(origin.origin, session: _session, branch: id, expires: expires)
        .._deviceDigest = _deviceDigest
        .._deviceExpires = _deviceExpires;

  PosApi withSession(String session, int? expires) =>
      PosApi(origin.origin, session: session, expires: expires);

  Future<PosApi> login(
    RecordMap data, {
    bool register = false,
    bool remember = false,
  }) async {
    final enroll = remember && !register && data.containsKey('password');
    final reply = enroll
        ? await _send('login', data, remember: true)
        : await request(register ? 'register' : 'login', data);
    if (reply['twoFactorRequired'] == true) throw const PosFailure(428);
    final session = reply['session'];
    if (session is! String || session.isEmpty) throw const PosFailure(401);
    final api = withSession(session, reply['expires']);
    if (enroll && reply['deviceToken'] != null) {
      api._pendingDevice = reply['deviceToken'];
      api._deviceExpires = reply['deviceExpires'];
    }
    return api;
  }

  bool get expired =>
      expires != null && DateTime.now().millisecondsSinceEpoch >= expires!;
  bool get canRenew =>
      _deviceDigest != null &&
      _deviceExpires != null &&
      DateTime.now().millisecondsSinceEpoch < _deviceExpires!;

  Future<RecordMap> request(String path, [RecordMap? data]) =>
      _send(path, data);

  Future<RecordMap> _send(
    String path,
    RecordMap? data, {
    bool remember = false,
  }) async {
    if (path != 'logout' && expired) throw const PosFailure(401);
    final client = HttpClient()..connectionTimeout = const Duration(seconds: 4);
    Future<RecordMap> send() async {
      final url = origin.replace(
        path: '/api/pos/${path.split('?').first}',
        query: path.contains('?') ? path.split('?').last : null,
      );
      final req = await client.openUrl(data == null ? 'GET' : 'POST', url);
      req.followRedirects = false;
      req.headers.set('X-Point-Client', 'flutter');
      if (remember) req.headers.set('X-Point-Remember', '1');
      if (_session != null) req.headers.set('X-Point-Session', _session);
      if (branch != null) req.headers.set('X-Point-Branch', branch!);
      if (data != null) {
        req.headers.contentType = ContentType.json;
        req.add(utf8.encode(jsonEncode(data)));
      }
      final res = await req.close();
      if (res.statusCode < 200 || res.statusCode >= 300) {
        throw PosFailure(res.statusCode);
      }
      final result = jsonDecode(await res.transform(utf8.decoder).join());
      if (result == null && (path == 'resolve' || path == 'terminal/pending')) {
        return {};
      }
      if (result is! RecordMap ||
          (path == 'terminal/pending' && result.isEmpty)) {
        throw const PosFailure(502);
      }
      return result;
    }

    try {
      return await send().timeout(const Duration(seconds: 10));
    } on PosFailure {
      rethrow;
    } on FormatException {
      throw const PosFailure(502);
    } catch (_) {
      throw const PosFailure(503);
    } finally {
      client.close(force: true);
    }
  }

  @override
  Future<RecordMap?> post(String path, RecordMap body) async {
    if (path == 'info') {
      return {
        'url': switch (origin.origin) {
          stagingOrigin => 'https://wallet.staging.cobrario.com/',
          productionOrigin => 'https://wallet.cobrario.com/',
          _ => '${origin.origin}/',
        },
      };
    }
    if (path == 'resolve') {
      final reply = await request(path, {'value': body['value']});
      return reply['token'] == null ? null : reply;
    }
    if (path == 'balance' || path == 'publish') return request(path, body);
    if (path == 'redeem') {
      try {
        final reply = await request('gifts', {
          'requestId': body['id'],
          'token': body['token'],
        });
        return {'ok': true, 'points': reply['balance']};
      } on PosFailure catch (e) {
        if (e.status == 409) return {'ok': false, 'points': 0};
        rethrow;
      }
    }
    throw const PosFailure(403);
  }
}

String newOrderId() => _randomId();
String subscriptionRequestId() {
  final hex = newOrderId();
  final variant = ((int.parse(hex[16], radix: 16) & 3) | 8).toRadixString(16);
  return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-4${hex.substring(13, 16)}-$variant${hex.substring(17, 20)}-${hex.substring(20)}';
}

String posDate(DateTime date) => DateFormat('yyyy-MM-dd').format(date);
List<RecordMap> posLines(List<RecordMap> items, {bool price = true}) => [
  for (final l in items)
    {
      'id': l['id'],
      'qty': l['qty'],
      'unit': ?l['unit'],
      if (price) 'price': l['price'],
    },
];

bool validTerminalOrder(Object? id) =>
    id is String && RegExp(r'^ORD[A-Z0-9]{10,48}$').hasMatch(id);

// Accept only the fields needed to identify the original request. A partial
// response is not evidence of a rejection, approval or absence of a charge.
RecordMap terminalRecord(RecordMap data) {
  final attempt = data['attempt'], order = data['order'];
  if (attempt is! String ||
      !RegExp(r'^[0-9a-f]{32}$').hasMatch(attempt) ||
      data['created'] is! int ||
      data['created'] < 1 ||
      data['created'] > 8640000000000000 ||
      data['amount'] is! int ||
      data['amount'] <= 0 ||
      (order != null && !validTerminalOrder(order)) ||
      !(data['state'] == 'pending' ||
          data['state'] == 'approved' && order != null)) {
    throw const PosFailure(502);
  }
  final lines = posLines(rows(data['lines']));
  final ids = <int>{};
  var amount = 0;
  for (final line in lines) {
    if (line['id'] is! int ||
        !ids.add(line['id']) ||
        line['qty'] is! int ||
        line['qty'] <= 0 ||
        line['price'] is! int ||
        line['price'] <= 0) {
      throw const PosFailure(502);
    }
    amount += lineAmount(line, line['qty'], line['price']);
  }
  if (amount != data['amount']) throw const PosFailure(502);
  return {
    'attempt': attempt,
    'created': data['created'],
    'amount': amount,
    'lines': lines,
    'state': data['state'],
    'order': ?order,
  };
}

// Rust enriches lines with names, promotions and allocations. Compare only
// the request fields, in order, after resolving provisional product IDs.
bool _sameReceiptLines(dynamic expected, dynamic actual) {
  if (actual is! List ||
      expected is! List ||
      actual.length != expected.length ||
      actual.isEmpty) {
    return false;
  }
  for (final (index, item) in actual.indexed) {
    final sent = expected[index];
    if (item is! RecordMap ||
        item['id'] != sent['id'] ||
        item['qty'] != sent['qty'] ||
        item['unit'] != sent['unit'] ||
        sent['price'] != null && item['price'] != sent['price']) {
      return false;
    }
  }
  return true;
}

bool _matchesReceipt(String path, RecordMap sent, RecordMap reply) {
  if (path == 'sales') {
    final payments = Map<String, int>.from(sent['payments']);
    return reply['id'] is int &&
        reply['id'] > 0 &&
        reply['ref'] == sent['ref'] &&
        reply['box'] == sent['box'] &&
        reply['paymentRef'] == sent['paymentRef'] &&
        reply['orderId'] == sent['orderId'] &&
        reply['received'] == sent['received'] &&
        reply['total'] == payments.values.fold<int>(0, (a, b) => a + b) &&
        reply['payments'] is RecordMap &&
        mapEquals<String, dynamic>(reply['payments'], payments) &&
        _sameReceiptLines(sent['lines'], reply['lines']);
  }
  if (path == 'refunds') {
    final sale = reply['sale'], refund = reply['refund'];
    if (sale is! RecordMap ||
        sale['ref'] != sent['ref'] ||
        refund is! RecordMap ||
        refund['box'] != sent['box'] ||
        !_sameReceiptLines(sent['lines'], refund['lines'])) {
      return false;
    }
    final replacement = reply['replacement'];
    if (sent['replacement'] == null) {
      return replacement == null && refund['replacement'] == null;
    }
    return replacement is RecordMap &&
        replacement['id'] is int &&
        replacement['id'] > 0 &&
        replacement['id'] == refund['replacement'] &&
        replacement['ref'] == sent['replacementRef'] &&
        replacement['box'] == sent['box'] &&
        _sameReceiptLines(sent['replacement'], replacement['lines']);
  }
  return true;
}

// Local IDs are allocated once, across all document types in a branch.
// Only ID fields are translated. Prices, dates, quantities and QR references
// must remain byte-for-byte stable across a lost response and a restart.
class PosSync extends ChangeNotifier {
  final PosApi api;
  final SharedPreferences prefs;
  final RecordMap profile;
  final String key;
  late final Store store;
  PosSync._(this.api, this.prefs, this.profile, this.key);

  bool syncing = false, refreshing = false, stopped = false;
  String? error;
  int? failure;
  Future<bool> _writes = Future.value(true);
  Future<void>? _active;
  int _revision = 0;
  bool recoveredCart = false;
  String? recoveryIssue;
  bool storageFailed = false;
  final _saved = <String>{};
  RecordMap get _state => store.state;
  List<RecordMap> get queue => rows(_state['queue']);
  RecordMap? get terminalDraft => _state['terminalDraft'];
  int get pending =>
      queue.length +
      (store.pendingRedemption == null ? 0 : 1) +
      (terminalDraft == null ? 0 : 1);
  bool get canRetry => ![400, 401, 403, 404, 409, 422].contains(failure);
  int localId() => _state['serial'] = (_state['serial'] ?? 1000000000) + 1;

  static Future<Store> open(
    SharedPreferences prefs,
    PosApi api,
    RecordMap profile,
  ) async {
    final scope = profile['scope'];
    if (api.expired) throw const PosFailure(401);
    if (api.branch == null ||
        !rows(profile['branches']).any((b) => b['id'] == api.branch) ||
        !['cashier', 'manager', 'owner'].contains(scope['role']) ||
        (scope['role'] != 'owner' && scope['branch'] != api.branch)) {
      throw const PosFailure(403);
    }
    final identity = jsonEncode([
      api.storageOrigin,
      scope['tenant'],
      scope['user'],
      scope['role'],
      api.branch,
    ]);
    final key = 'point.pos.v1.${sha256.convert(utf8.encode(identity))}';
    final pos = PosSync._(api, prefs, profile, key);
    final raw = prefs.getString(key);
    final state = raw == null
        ? pos._snapshot(await api.request('snapshot'))
        : jsonDecode(raw) as RecordMap;
    // Roles and names are always taken from the newly authenticated account.
    state['operatorId'] = scope['user'];
    state['team'] = <RecordMap>[
      {
        'id': scope['user'],
        'active': true,
        'name': profile['name'],
        'role': switch (scope['role']) {
          'owner' => ownerRole,
          'manager' => managerRole,
          _ => cashierRole,
        },
      },
    ];
    pos.store = Store._remote(prefs, pos, state);
    pos._markSaved(pos.queue);
    if (raw != null) {
      if (pos.terminalDraft case final draft?) {
        state['terminalDraft'] = terminalRecord(draft);
      }
      // The draft and its local product IDs come from this exact snapshot.
      // Never replace it under the operator or replay a terminal request.
      final draft = state.remove('ticketDraft');
      if (draft != null) {
        for (final item in rows(draft)) {
          final int id = item['id'], qty = item['qty'];
          if (qty <= 0 || pos.store.cart.containsKey(id)) {
            throw const FormatException('Ticket local no válido');
          }
          pos.store.find(id);
          pos.store.cart[id] = qty;
        }
        pos.recoveredCart = pos.store.cart.isNotEmpty;
      }
      if (pos.terminalDraft != null) {
        await pos.sync();
      } else {
        await pos.refresh();
      }
      if ([401, 403].contains(pos.failure)) throw PosFailure(pos.failure!);
    }
    return pos.store;
  }

  void _markSaved(Iterable<RecordMap> list) {
    for (final entry in list) {
      _saved.add(entry['body']['requestId']);
    }
  }

  bool get locked => api.expired || stopped || failure == 401 || failure == 403;
  void requireActive() {
    if (locked) throw StateError('Sesión vencida. Vuelve a ingresar.');
  }

  void record(String path, RecordMap body, {int? local, String result = 'id'}) {
    requireActive();
    if (const [
      'products',
      'stock',
      'lots',
      'counts',
      'promotions',
      'tills',
      'purchases',
      'suppliers',
      'expenses',
      'reviews',
      'policies',
      'reward-rule',
      'settings',
    ].contains(path)) {
      store.requireManagement();
    }
    if (path == 'transfers' ||
        path == 'approvals' && body['action'] != 'request') {
      store.requireOwner();
    }
    _revision++;
    queue.add({
      'path': path,
      'body': {...body, 'requestId': _randomId()},
      if (local != null) ...{'local': local, 'result': result},
    });
  }

  // A single preference contains the optimistic view, ordered outbox, and
  // resolved ID bindings. Never POST a command until its write has succeeded.
  Future<bool> persist() {
    _cartChanged = false;
    if (store.cart.isEmpty) recoveredCart = false;
    final encoded = jsonEncode({
      ..._state,
      // An ordered list preserves scan order. Never persist phone inputs,
      // biometric credentials or a buyer's Wallet in a cart draft.
      if (store.cart.isNotEmpty)
        'ticketDraft': [
          for (final entry in store.cart.entries)
            {'id': entry.key, 'qty': entry.value},
        ],
    });
    final entries = queue.toList();
    return _writes = _writes.then((_) async {
      try {
        if (await prefs.setString(key, encoded)) {
          _markSaved(entries);
          if (storageFailed) {
            storageFailed = false;
            notifyListeners();
          }
          return true;
        }
      } catch (_) {
        // Leave the in-memory command pending and block its transmission.
      }
      // SharedPreferences updates its memory cache *before* the platform
      // write. A failed checkout must not reappear as a saved sale at login.
      storageFailed = true;
      try {
        await prefs.reload();
      } catch (_) {
        // The next successful write will replace the failed cache entry.
      }
      notifyListeners();
      return false;
    });
  }

  Future<bool> save() async {
    final ok = await persist();
    if (ok && canRetry && !stopped) unawaited(sync());
    return ok;
  }

  // The sale outbox translates provisional product IDs on the way out.
  // Point must see the same final IDs before it accepts the payment.
  List<RecordMap> get terminalLines =>
      rows(_resolve({'lines': posLines(store.lines)})['lines']);

  Future<RecordMap> terminalRequest([RecordMap? body]) async {
    requireActive();
    try {
      return await api.request(
        body == null ? 'terminal/pending' : 'terminal',
        body,
      );
    } on PosFailure catch (e) {
      if (e.status == 401) {
        _report(e);
        notifyListeners();
      }
      rethrow;
    }
  }

  Future<void> prepareTerminal() async {
    requireActive();
    if (recoveryIssue != null) throw StateError(recoveryIssue!);
    if (queue.isEmpty) return;
    if (!await persist()) {
      throw StateError('Libera espacio antes de enviar el cobro.');
    }
    if (canRetry) {
      await sync().timeout(const Duration(seconds: 15), onTimeout: () {});
    }
    requireActive();
    if (queue.isNotEmpty || storageFailed) {
      throw StateError(
        'Sincroniza los cambios de la caja antes de enviar el cobro.',
      );
    }
  }

  // Coalesce scans while a platform write is in flight. Checkout, pause and
  // logout always write the latest cart with the outbox in the same record.
  bool _savingCart = false, _cartChanged = false;
  Future<void> saveCart() async {
    if (stopped) return;
    _cartChanged = true;
    if (_savingCart) return;
    _savingCart = true;
    try {
      while (_cartChanged && !stopped) {
        await persist();
      }
    } finally {
      _savingCart = false;
    }
  }

  // This is a recovery record, never an outbox command. Only an explicit
  // operator action may contact the terminal.
  Future<void> rememberTerminal(
    RecordMap? draft, {
    bool starting = false,
  }) async {
    requireActive();
    final previous = terminalDraft;
    if (starting && previous != null) {
      throw StateError(
        'Abre Cobrar de nuevo para revisar el intento anterior.',
      );
    }
    if (draft == null) {
      _state.remove('terminalDraft');
    } else {
      _state['terminalDraft'] = draft;
    }
    if (!await persist()) {
      if (starting) _state.remove('terminalDraft');
      if (previous != null) _state['terminalDraft'] = previous;
      throw StateError(
        'No se pudo guardar el estado de la terminal. Libera espacio y vuelve a consultar.',
      );
    }
    notifyListeners();
  }

  RecordMap _resolve(RecordMap body) {
    final ids = _state['bindings'];
    dynamic translated(int id) => ids[id.toString()] ?? id;
    return {
      for (final e in body.entries)
        e.key: switch (e.key) {
          'walletToken'
              when e.value is String && e.value.startsWith('paused:') =>
            _state['resumed'][e.value],
          'hidden' || 'visible' => [for (final id in e.value) translated(id)],
          'id' when e.value is String => e.value,
          'id' ||
          'productId' ||
          'lotId' ||
          'supplierId' ||
          'gift' ||
          'ticket' => translated(e.value),
          'lines' || 'replacement' => [
            for (final line in rows(e.value))
              {...line, 'id': translated(line['id'])},
          ],
          _ => e.value,
        },
    };
  }

  Future<void> sync() {
    if (stopped) return Future.value();
    return _active ??= _send().whenComplete(() => _active = null);
  }

  // The order endpoints use an external ID and idempotent state transitions.
  Future<RecordMap> _post(String path, RecordMap body) {
    if (const ['orders', 'orders/reprice', 'order-status'].contains(path)) {
      body.remove('requestId');
    }
    return api.request(path, body);
  }

  Future<void> _send() async {
    syncing = true;
    notifyListeners();
    try {
      while (!stopped && queue.isNotEmpty) {
        if (!await _writes || stopped || queue.isEmpty) return;
        final entry = queue.first;
        final body = entry['body'];
        if (!_saved.contains(body['requestId'])) return;
        final request = _resolve(body);
        final result = await _post(entry['path'], request);
        if (!_matchesReceipt(entry['path'], request, result)) {
          // Keep the original requestId and all dependent operations queued.
          failure = 502;
          error = entry['path'] == 'sales'
              ? 'El ticket recibido no coincide. Sincroniza sin volver a cobrar.'
              : 'Falta confirmar la devolución. Sincroniza sin repetir el movimiento.';
          return;
        }
        // A concurrent checkout may still roll back on a storage error.
        // Do not checkpoint that provisional sale with this earlier receipt.
        // A lost acknowledgement can safely replay the original request ID.
        while (true) {
          final writes = _writes;
          if (!await writes) return;
          if (writes == _writes) break;
        }
        if (entry['path'] == 'paused' &&
            body['action'] == 'resume' &&
            result['walletToken'] != null) {
          (_state['resumed'] ??= <String, dynamic>{})['paused:${body['id']}'] =
              result['walletToken'];
        }
        if (entry['local'] != null) {
          final id = switch (entry['result']) {
            'replacement' => result['replacement']?['id'],
            _ => result[entry['result']],
          };
          if (id is! int) throw const PosFailure(502);
          _state['bindings'][entry['local'].toString()] = id;
        }
        queue.removeAt(0);
        _saved.remove(body['requestId']);
        _state['dirty'] = true;
        failure = null;
        error = null;
        if (!await persist()) return;
        notifyListeners();
      }
    } catch (e) {
      _report(e);
    } finally {
      syncing = false;
      notifyListeners();
    }
  }

  void _report(Object e) {
    failure = e is PosFailure ? e.status : 503;
    error = PosFailure(failure!).toString();
  }

  Future<void> refresh() async {
    if (stopped || refreshing) return;
    refreshing = true;
    notifyListeners();
    try {
      if (!await persist()) return;
      await sync();
      if (queue.isNotEmpty || stopped) return;
      if (store.pendingRedemption != null) {
        await store.redeemReward();
      }
      if (terminalDraft != null) return;
      final recovering = recoveredCart && store.cart.isNotEmpty;
      if (store.cart.isNotEmpty && !recovering || store.wallet != null) {
        error = 'Termina o pausa la venta para actualizar los datos.';
        return;
      }
      final draft = recovering ? terminalLines : null;
      final cursor = _state['cursor'];
      final revision = _revision;
      final data = await api.request(
        _state['dirty'] == true ||
                cursor == null ||
                store.shop['lanActive'] == true
            ? 'snapshot'
            : 'snapshot?after=$cursor',
      );
      // An intervening write may already have left the outbox by now.
      if (revision != _revision ||
          queue.isNotEmpty ||
          stopped ||
          terminalDraft != null ||
          (draft == null
              ? store.cart.isNotEmpty
              : jsonEncode(draft) != jsonEncode(terminalLines)) ||
          store.wallet != null) {
        return;
      }
      if (data['branch'] != null) {
        final selected = store.till;
        final updated = _snapshot(data);
        final index = (updated['shops'][0]['tills'] as List).indexOf(selected);
        if (draft != null) {
          // Refresh prices and stock, translating provisional IDs once.
          // Do not silently drop a missing line or switch tills.
          final shop = updated['shops'][0];
          final products = {for (final p in rows(shop['items'])) p['id']: p};
          if (index < 0 ||
              shop['lanActive'] == true ||
              draft.any(
                (l) =>
                    !products.containsKey(l['id']) ||
                    products[l['id']]!['unit'] != l['unit'],
              )) {
            recoveryIssue = 'La caja o un producto ya no está disponible. Vacía el ticket recuperado y actualiza la caja antes de vender.';
            error = recoveryIssue;
            return;
          }
          store.cart
            ..clear()
            ..addAll({for (final l in draft) l['id'] as int: l['qty'] as int});
        }
        if (index >= 0) updated['box'] = index;
        _state
          ..clear()
          ..addAll(updated);
        if (!await persist()) return;
      }
      error = null;
      failure = null;
      recoveryIssue = null;
    } catch (e) {
      _report(e);
    } finally {
      refreshing = false;
      notifyListeners();
    }
  }

  bool get rejected =>
      [400, 404, 409, 422].contains(failure) &&
      terminalDraft == null &&
      !syncing &&
      !refreshing &&
      queue.isNotEmpty;
  Future<void> discardRejected() async {
    if (!rejected || store.cart.isNotEmpty || store.pendingRedemption != null) {
      return;
    }
    refreshing = true;
    notifyListeners();
    final revision = jsonEncode(queue);
    try {
      final replacement = _snapshot(await api.request('snapshot'));
      if (stopped ||
          terminalDraft != null ||
          revision != jsonEncode(queue) ||
          store.cart.isNotEmpty) {
        return;
      }
      if (!await prefs.setString(key, jsonEncode(replacement))) {
        throw StateError('Sin almacenamiento');
      }
      _state
        ..clear()
        ..addAll(replacement);
      _saved.clear();
      failure = null;
      error = null;
    } catch (e) {
      _report(e);
    } finally {
      refreshing = false;
      notifyListeners();
    }
  }

  Future<void> stop() async {
    stopped = true;
    await _active;
    await _writes;
    if (pending == 0 && store.cart.isEmpty) {
      await prefs.remove(key);
    } else if (storageFailed || store.cart.isNotEmpty) {
      await persist();
    }
  }
}
