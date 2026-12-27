part of 'store.dart';

const posUrl = String.fromEnvironment('POINT_POS_URL');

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
  static const stagingOrigin = 'https://api.cobrario.com';
  bool get isStaging => origin.origin == stagingOrigin;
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
      if (result is! RecordMap) throw const PosFailure(502);
      return result;
    }

    try {
      return await send().timeout(const Duration(seconds: 10));
    } on PosFailure {
      rethrow;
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
        'url': isStaging ? 'https://wallet.cobrario.com/' : '${origin.origin}/',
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
    {'id': l['id'], 'qty': l['qty'], if (price) 'price': l['price']},
];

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
  final _saved = <String>{};
  RecordMap get _state => store.state;
  List<RecordMap> get queue => rows(_state['queue']);
  int get pending => queue.length + (store.pendingRedemption == null ? 0 : 1);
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
      api.origin.origin,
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
      await pos.refresh();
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
    queue.add({
      'path': path,
      'body': {...body, 'requestId': _randomId()},
      if (local != null) ...{'local': local, 'result': result},
    });
  }

  // A single preference contains the optimistic view, ordered outbox, and
  // resolved ID bindings. Never POST a command until its write has succeeded.
  Future<bool> persist() {
    final encoded = jsonEncode(_state);
    final entries = queue.toList();
    return _writes = _writes.then((_) async {
      try {
        if (await prefs.setString(key, encoded)) {
          _markSaved(entries);
          return true;
        }
      } catch (_) {
        // Leave the in-memory command pending and block its transmission.
      }
      error = 'No se pudo guardar en el dispositivo.';
      notifyListeners();
      return false;
    });
  }

  Future<bool> save() async {
    final ok = await persist();
    if (ok && canRetry && !stopped) unawaited(sync());
    return ok;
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
        if (!await _writes || queue.isEmpty) return;
        final entry = queue.first;
        final body = entry['body'];
        if (!_saved.contains(body['requestId'])) return;
        final result = await _post(entry['path'], _resolve(body));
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
      if (store.cart.isNotEmpty || store.wallet != null) {
        error = 'Termina o pausa la venta para actualizar los datos.';
        return;
      }
      final cursor = _state['cursor'];
      final data = await api.request(
        _state['dirty'] == true ||
                cursor == null ||
                store.shop['lanActive'] == true
            ? 'snapshot'
            : 'snapshot?after=$cursor',
      );
      if (queue.isNotEmpty ||
          stopped ||
          store.cart.isNotEmpty ||
          store.wallet != null) {
        return;
      }
      if (data['branch'] != null) {
        final selected = store.till;
        final updated = _snapshot(data);
        final index = (updated['shops'][0]['tills'] as List).indexOf(selected);
        if (index >= 0) updated['box'] = index;
        _state
          ..clear()
          ..addAll(updated);
        if (!await persist()) return;
      }
      error = null;
      failure = null;
    } catch (e) {
      _report(e);
    } finally {
      refreshing = false;
      notifyListeners();
    }
  }

  bool get rejected =>
      [400, 404, 409, 422].contains(failure) &&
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
      if (stopped || revision != jsonEncode(queue) || store.cart.isNotEmpty) {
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
    if (pending == 0) await prefs.remove(key);
  }
}
