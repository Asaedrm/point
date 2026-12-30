part of 'store.dart';

const posUrl = String.fromEnvironment('POINT_POS_URL');
const shopDomain = posUrl == PosApi.stagingOrigin
    ? 'staging.cobrario.com'
    : 'cobrario.com';

const maxTicketLines = 500;
const maxPosBodyBytes = 256 * 1024;

bool _tooLarge(RecordMap body) =>
    ['lines', 'replacement'].any(
      (key) => body[key] is List && (body[key] as List).length > maxTicketLines,
    ) ||
    utf8.encode(jsonEncode(body)).length > maxPosBodyBytes;

void checkPosBody(RecordMap body) {
  if (_tooLarge(body)) {
    throw StateError(
      'La operación supera el límite de 500 productos o 256 KiB. Divide el ticket antes de cobrar.',
    );
  }
}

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
    412 => 'Esta versión de Cobrario corresponde a otro entorno. Verifica la instalación antes de continuar.',
    413 => 'El ticket supera los límites de la caja.',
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
  String? get environment => isProduction
      ? 'production'
      : isStaging
      ? 'staging'
      : null;
  bool _verified = false;

  bool acceptsEnvironment(RecordMap status) =>
      status['service'] == 'point-api' &&
      status['ready'] == true &&
      status['environment'] == environment;

  // Check the public service before transmitting credentials, biometric
  // renewals or an existing outbox to a hostname shared with the pilot.
  Future<void> _verifyEnvironment(HttpClient client) async {
    if (_verified || environment == null) return;
    final request = await client.getUrl(origin.replace(path: '/readyz'));
    request.followRedirects = false;
    final res = await request.close();
    if (res.statusCode != 200) throw const PosFailure(503);
    final status = jsonDecode(await res.transform(utf8.decoder).join());
    if (status is! RecordMap || !acceptsEnvironment(status)) {
      throw const PosFailure(412);
    }
    _verified = true;
  }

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
        .._verified = _verified
        .._deviceDigest = _deviceDigest
        .._deviceExpires = _deviceExpires;

  PosApi withSession(String session, int? expires) =>
      PosApi(origin.origin, session: session, expires: expires)
        .._verified = _verified;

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
      await _verifyEnvironment(client);
      final url = origin.replace(
        path: '/api/pos/${path.split('?').first}',
        query: path.contains('?') ? path.split('?').last : null,
      );
      final req = await client.openUrl(data == null ? 'GET' : 'POST', url);
      req.followRedirects = false;
      req.headers.set('X-Point-Client', 'flutter');
      if (environment != null) {
        req.headers.set('X-Point-Environment', environment!);
      }
      if (remember) req.headers.set('X-Point-Remember', '1');
      if (_session != null) req.headers.set('X-Point-Session', _session);
      if (branch != null) req.headers.set('X-Point-Branch', branch!);
      if (data != null) {
        req.headers.contentType = ContentType.json;
        final bytes = utf8.encode(jsonEncode(data));
        if (bytes.length > maxPosBodyBytes) throw const PosFailure(413);
        req.add(bytes);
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
        // An old pending request may already be committed. Replay its exact
        // body to retrieve the receipt without accepting a new rule for it.
        final bound = body['productId'] != null;
        final reply = await request('gifts', {
          'requestId': body['id'],
          'token': body['token'],
          if (bound) ...{
            'productId': body['productId'],
            'points': body['points'],
            'ruleVersion': body['ruleVersion'],
          },
        });
        if (reply['redemption'] is! String ||
            reply['product'] is! String ||
            reply['productId'] is! int ||
            reply['points'] is! int ||
            reply['at'] is! int ||
            reply['balance'] is! int ||
            bound &&
                (reply['productId'] != body['productId'] ||
                    reply['points'] != body['points'] ||
                    reply['ruleVersion'] != body['ruleVersion'])) {
          throw const PosFailure(502);
        }
        return {'ok': true, 'points': reply['balance'], 'receipt': reply};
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
      if (price) 'manualDiscount': ?l['manualDiscount'],
      if (price && l['retail'] == true) 'retail': true,
      if (price && l['pack'] != null)
        'pack': <String, dynamic>{
          for (final field in ['code', 'count', 'size', 'price'])
            field: l['pack'][field],
        },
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
  if (data.containsKey('card') &&
      (data['card'] is! int ||
          data['card'] <= 0 ||
          data['card'] > amount ||
          data['shiftId'] is! String ||
          data['box'] is! String ||
          data['shiftId'].isEmpty ||
          data['box'].isEmpty)) {
    throw const PosFailure(502);
  }
  return {
    'attempt': attempt,
    'created': data['created'],
    'amount': amount,
    if (data.containsKey('card')) ...{
      'card': data['card'],
      'box': data['box'],
      'shiftId': data['shiftId'],
    },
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
        sent['retail'] == true && item['retail'] != true ||
        sent['pack'] != null &&
            [
              'code',
              'count',
              'size',
              'price',
            ].any((k) => item['pack']?[k] != sent['pack'][k]) ||
        sent['price'] != null &&
            (item['price'] != sent['price'] ||
                item['manualDiscount'] != sent['manualDiscount'])) {
      return false;
    }
  }
  return true;
}

bool _matchesReceipt(String path, RecordMap sent, RecordMap reply) {
  if (path == 'tills' && sent['shiftId'] != null) {
    final opening = sent['action'] == 'open';
    return reply['shiftId'] == sent['shiftId'] &&
        reply['name'] == sent['box'] &&
        reply['open'] == opening &&
        reply[opening ? 'float' : 'count'] == sent['amount'];
  }
  if (path == 'sales') {
    if (sent['credit']?['reservation'] != null) {
      return _preparedReceipt(sent, reply);
    }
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
  late final Set<String> permissions = Set.unmodifiable(
    staffPermissions(profile['scope']['role'], profile['scope']['permissions']),
  );
  late final Store store;
  PosSync._(this.api, this.prefs, this.profile, this.key);

  bool syncing = false, refreshing = false, stopped = false;
  bool _creditBusy = false;
  bool counterLocked = false;
  void _creditChanged() => notifyListeners();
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
  Iterable<RecordMap> get _ready =>
      queue.where((entry) => entry['review'] == null);
  Iterable<RecordMap> get held =>
      queue.where((entry) => entry['review'] != null);
  bool get hasReady => _ready.isNotEmpty;
  RecordMap? staleReview;
  String? get reviewMessage {
    if (staleReview != null) {
      return 'Los importes cambiaron. Consulta el día de nuevo en Conciliación de pagos.';
    }
    if (held.isEmpty) return null;
    return switch (held.first['review']) {
      'permission' => 'El propietario debe revisar los permisos. Se conserva la operación original para reintentar al recuperar el acceso.',
      'shift' => 'Turno anterior. Concilia el cobro y el cierre con el propietario antes de registrar cambios.',
      _ => 'Ticket demasiado grande. Revisa el importe y concílialo con el propietario antes de registrar cambios.',
    };
  }

  String get cardMode {
    final mode = profile['card'];
    if (mode == 'sandbox' || mode == 'demo') return mode;
    final branches = profile['cardBranches'];
    return branches is List &&
            branches.contains(api.branch ?? profile['scope']?['branch'])
        ? 'live'
        : 'disabled';
  }

  RecordMap? get terminalDraft => _state['terminalDraft'];
  RecordMap? get creditDraft => _state['creditDraft'];
  RecordMap? get counterDraft => _state['counterDraft'];
  int get pending =>
      queue.length +
      (continuityDraft == null ? 0 : 1) +
      (counterDraft == null ? 0 : 1) +
      (creditDraft == null ? 0 : 1) +
      (store.pendingRedemption == null ? 0 : 1) +
      (terminalDraft == null ? 0 : 1);
  bool get canRetry => ![400, 401, 403, 404, 409, 422].contains(failure);
  int localId() => _state['serial'] = (_state['serial'] ?? 1000000000) + 1;
  int providerTicket(int local) =>
      _state['bindings'][local.toString()] ?? local;

  static Future<Store> open(
    SharedPreferences prefs,
    PosApi api,
    RecordMap profile,
  ) async {
    final scope = profile['scope'];
    if (api.expired) throw const PosFailure(401);
    if (scope is! Map ||
        scope['user'] is! String ||
        scope['user'].isEmpty ||
        scope['tenant'] is! String ||
        scope['tenant'].isEmpty ||
        api.branch == null ||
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
    final saved = raw == null ? null : jsonDecode(raw) as RecordMap;
    // Keep the account's outbox (including its original request IDs) separate
    // from the read projection. Never display a snapshot under a different grant.
    final changed =
        saved != null &&
        scope['role'] != 'owner' &&
        !listEquals(saved['grants'] as List?, pos.permissions.toList());
    final state = saved == null || changed
        ? pos._snapshot(await api.request('snapshot'))
        : saved;
    if (changed) {
      for (final field in [
        'queue',
        'bindings',
        'resumed',
        'serial',
        'terminalDraft',
        'creditDraft',
        'counterDraft',
        'continuityDraft',
        'preparedCredit',
        'ticketDraft',
      ]) {
        if (saved.containsKey(field)) state[field] = saved[field];
      }
      final previous = rows(saved['shops']).first;
      final current = rows(state['shops']).first;
      // An outbox may still contain an unconfirmed product creation. Keep
      // only enough information to display its cart line until IDs resolve.
      final visible = {
        for (final p in [
          ...rows(current['items']),
          ...rows(current['archived']),
        ])
          p['id'],
      };
      for (final item in rows(state['ticketDraft'] ?? [])) {
        final local = item['id'];
        final id = state['bindings'][local.toString()] ?? local;
        item['id'] = id;
        if (visible.contains(id)) continue;
        final prior = [
          ...rows(previous['items']),
          ...rows(previous['archived'] ?? []),
        ].where((p) => p['id'] == local).firstOrNull;
        if (prior == null) {
          throw const FormatException('Producto local no válido');
        }
        rows(current['archived']).add({
          'id': id,
          'name': prior['name'],
          'price': prior['price'],
          'unit': ?prior['unit'],
          'stock': 0,
          'image': '',
          'archived': true,
        });
        state['dirty'] = true;
      }
      if (previous['pendingRedemption'] != null) {
        state['shops'][0]['pendingRedemption'] = previous['pendingRedemption'];
      }
      final priorBox = previous['tills'][saved['box']];
      final box = (state['shops'][0]['tills'] as List).indexOf(priorBox);
      if (box >= 0) state['box'] = box;
    }
    // Old snapshots have no opening identifier. Fetch a full snapshot before
    // admitting new money movements. Never rebind old commands to this shift.
    if (state['shops'][0]['shifts'] == null) state['dirty'] = true;
    if (changed) {
      for (final entry in rows(state['queue'])) {
        if (entry['review'] == 'permission') entry.remove('review');
      }
    }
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
          if (item['pack'] is RecordMap) pos.store.packs[id] = item['pack'];
          if (item['manualDiscount'] case final int value) {
            // Keep the original terminal record intact. A changed price or
            // discount prevents matching it to a newly reviewed cart.
            if (pos.permissions.contains('discounts') &&
                value > 0 &&
                value <= 99) {
              pos.store.discounts[id] = value;
            }
          }
        }
        pos.recoveredCart = pos.store.cart.isNotEmpty;
      }
      if (pos.terminalDraft != null) {
        if (changed && !await pos.persist()) throw const PosFailure(503);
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
    if (counterLocked) throw StateError('Desbloquea la caja para continuar.');
  }

  void record(String path, RecordMap body, {int? local, String result = 'id'}) {
    requireActive();
    if (creditDraft != null ||
        _creditBusy ||
        counterDraft != null ||
        continuityDraft != null) {
      throw StateError('Confirma el movimiento pendiente antes de continuar.');
    }
    final required = switch (path) {
      'sales' ||
      'paused' ||
      'layaways' ||
      'quotes' ||
      'invoices' ||
      'refunds' => 'sell',
      'orders' || 'orders/reprice' || 'order-status' => 'orders',
      'products' => 'prices',
      'stock' || 'lots' || 'counts' => 'inventory',
      'promotions' || 'policies' || 'reward-rule' => 'promotions',
      'claims' => body.containsKey('accept') ? 'promotions' : 'sell',
      'tills' => 'tills',
      'purchases' || 'suppliers' || 'expenses' || 'reviews' => 'finance',
      'settings' => 'store',
      'favorites' => 'favorites',
      'approvals' || 'transfers' => null,
      _ => throw StateError('Operación de caja desconocida.'),
    };
    if (required != null) store.requirePermission(required);
    if (path == 'products') {
      if (body.containsKey('cost')) store.requirePermission('finance');
      if ((body['stock'] ?? 0) != 0) store.requirePermission('inventory');
    }
    if (path == 'approvals' && body['action'] == 'request') {
      store.requirePermission('sell');
    }
    if (path == 'sales' && body['orderId'] != null) {
      store.requirePermission('orders');
    }
    if (path == 'layaways' && body['action'] == 'cancel') {
      store.requirePermission('refunds');
    }
    if (path == 'reviews') store.requirePermission('branchSales');
    if (body['lines'] is List &&
        rows(body['lines']).any((line) => line['manualDiscount'] != null)) {
      store.requirePermission('discounts');
    }
    if (path == 'transfers' ||
        path == 'approvals' && body['action'] != 'request') {
      store.requireOwner();
    }
    final usesShift =
        path == 'sales' ||
        path == 'refunds' ||
        path == 'layaways' ||
        path == 'approvals' && body['action'] == 'request' ||
        path == 'tills' && body['action'] == 'close';
    final payload = <String, dynamic>{
      ...body,
      if (usesShift) 'shiftId': store.requireShift(),
      'requestId': _randomId(),
    };
    checkPosBody(payload);
    _revision++;
    queue.add({
      'path': path,
      'body': payload,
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
            {
              'id': entry.key,
              'qty': entry.value,
              'manualDiscount': ?store.discounts[entry.key],
              'pack': ?store.packs[entry.key],
            },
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
    store.requirePermission('sell');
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
    store.requirePermission('sell');
    if (recoveryIssue != null) throw StateError(recoveryIssue!);
    store.checkLineCount(store.cart.length);
    store.requireShift();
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
  bool _pointPayment(RecordMap entry) =>
      entry['path'] == 'sales' &&
      entry['body']?['paymentRef']?.toString().startsWith('MP-ORD') == true;

  // The approval may expire while the device is offline. Query the exact
  // provider order before retrying the same sale, never create a new one.
  Future<RecordMap> _postPointSale(RecordMap body) async {
    try {
      return await api.request('sales', body);
    } on PosFailure catch (error) {
      if (error.status != 409) rethrow;
      final raw = await terminalRequest();
      if (raw.isEmpty) rethrow;
      final row = terminalRecord(raw);
      final payments = body['payments'];
      if (row['state'] != 'approved' ||
          'MP-${row['order']}' != body['paymentRef'] ||
          (row['card'] ?? row['amount']) != payments['Tarjeta'] ||
          row['amount'] != payments['Tarjeta'] + (payments['Efectivo'] ?? 0) ||
          (row.containsKey('card') &&
              (row['box'] != body['box'] ||
                  row['shiftId'] != body['shiftId'])) ||
          !_sameReceiptLines(row['lines'], body['lines'])) {
        rethrow;
      }
      final result = await terminalRequest({
        for (final key in [
          'attempt',
          'order',
          'amount',
          'lines',
          'card',
          'box',
          'shiftId',
        ])
          if (row.containsKey(key)) key: row[key],
      });
      if (result['state'] != 'approved' || result['order'] != row['order']) {
        rethrow;
      }
      return api.request('sales', body);
    }
  }

  Future<RecordMap> _post(String path, RecordMap body) {
    if (path == 'sales' &&
        body['paymentRef']?.toString().startsWith('MP-ORD') == true) {
      return _postPointSale(body);
    }
    if (path == 'sales' && body['credit']?['reservation'] != null) {
      return _postPrepared(body);
    }
    if (const ['orders', 'orders/reprice', 'order-status'].contains(path)) {
      body.remove('requestId');
    }
    return api.request(path, body);
  }

  // Do not let a rejected command silently discard the dependent suffix.
  // Retain it with all original IDs while newly authorized operations may
  // proceed against the fresh branch projection.
  Future<bool> _writesSettled() async {
    while (true) {
      final writes = _writes;
      if (!await writes) return false;
      if (writes == _writes) return true;
    }
  }

  Future<void> _hold(String reason) async {
    if (!await _writesSettled()) return;
    // Marking the entire suffix for manual review would strand a reserved
    // folio and prevent the issuing device from reconciling or releasing it.
    if (_ready.any(_pointPayment)) {
      failure = 409;
      error = 'Hay un cobro de Point por confirmar. Revisa la orden y el turno con el dueño antes de sincronizar. No repitas el cobro.';
      return;
    }
    if (provisionalSales.isNotEmpty) {
      failure = 409;
      error = 'Hay un movimiento anterior al fiado pendiente. Revisa el turno y los permisos con el propietario. Sincroniza de nuevo sin repetir cobros.';
      return;
    }
    for (final entry in _ready.toList()) {
      entry['review'] = reason;
    }
    _state['dirty'] = true;
    failure = null;
    error = null;
    await persist();
  }

  Future<void> _send() async {
    syncing = true;
    notifyListeners();
    try {
      while (!stopped && hasReady) {
        if (!await _writes || stopped || !hasReady) return;
        final entry = _ready.first;
        final body = entry['body'];
        if (!_saved.contains(body['requestId'])) return;
        final request = _resolve(body);
        if (_tooLarge(request)) return await _hold('size');
        final RecordMap result;
        try {
          result = await _post(entry['path'], request);
        } on PosFailure catch (e) {
          if (_prepared(entry) &&
              [400, 403, 404, 409, 422].contains(e.status)) {
            failure = e.status == 403 ? 409 : e.status;
            error =
                'Falta conciliar ${provisionalFolio(body['credit'])}. Revisa precio, existencias, permisos y turno con el propietario. Conservamos el folio y el cupo utilizado.';
            return;
          }
          // A 403 for this command is distinct from a denied login/snapshot.
          // Branch/session denials still go through _report and lock access.
          if (e.status == 403) {
            final projection = await api.request('snapshot');
            if (projection['branch']?['remoteId'] != api.branch) rethrow;
            return await _hold('permission');
          }
          if (e.status == 409 &&
              entry['path'] == 'reviews' &&
              request['expected'] != null) {
            // The ledger rejected this comparison. Preserve the entered
            // amounts for review, but never submit them against a new total.
            if (!await _writesSettled()) return;
            staleReview = body;
            rows(
              store.shop['reviews'],
            ).removeWhere((review) => review['requestId'] == body['requestId']);
            queue.remove(entry);
            _saved.remove(body['requestId']);
            _state['dirty'] = true;
            if (!await persist()) return;
            notifyListeners();
            continue;
          }
          if (e.status == 413) return await _hold('size');
          if (e.status == 409 &&
              request['box'] != null &&
              ([
                    'sales',
                    'refunds',
                    'layaways',
                    'approvals',
                  ].contains(entry['path']) ||
                  entry['path'] == 'tills' && request['action'] == 'close')) {
            final snapshot = await api.request('snapshot');
            final box = rows(snapshot['branch']['boxes'])
                .where((box) => box['name'] == request['box'])
                .firstOrNull;
            if (box?['open'] != true ||
                request['shiftId'] == null ||
                box?['shiftId'] != request['shiftId']) {
              return await _hold('shift');
            }
          }
          rethrow;
        }
        if (!_matchesReceipt(entry['path'], request, result)) {
          // Keep the original requestId and all dependent operations queued.
          failure = 502;
          error = switch (entry['path']) {
            'tills' => 'La respuesta no confirma el turno. Sincroniza antes de continuar.',
            'sales' =>
              'El ticket recibido no coincide. Sincroniza sin volver a cobrar.',
            _ => 'Falta confirmar la devolución. Sincroniza sin repetir el movimiento.',
          };
          return;
        }
        // A concurrent checkout may still roll back on a storage error.
        // Do not checkpoint that provisional sale with this earlier receipt.
        // A lost acknowledgement can safely replay the original request ID.
        if (!await _writesSettled()) return;
        if (entry['path'] == 'reviews' &&
            staleReview?['date'] == request['date'] &&
            staleReview?['box'] == request['box']) {
          staleReview = null;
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
        if (entry['path'] == 'reward-rule' && result['version'] is String) {
          store.rewards['version'] = result['version'];
        }
        if (_prepared(entry)) {
          final box = (store.shop['tills'] as List).indexOf(result['box']);
          if (box >= 0 && store.lookupReceipt(result['ref']) == null) {
            store.shop['sales'].insert(0, <String, dynamic>{
              ...result,
              'box': box,
            });
            store.shop['references'][result['id'].toString()] = result['ref'];
          }
        }
        queue.remove(entry);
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
    if (stopped ||
        refreshing ||
        creditDraft != null ||
        continuityDraft != null ||
        counterDraft != null ||
        _creditBusy ||
        counterLocked) {
      return;
    }
    refreshing = true;
    notifyListeners();
    try {
      if (!await persist()) return;
      await sync();
      if (hasReady || stopped || provisionalSales.isNotEmpty) return;
      if (store.pendingRedemption != null) {
        if (!permissions.contains('sell')) return;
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
          hasReady ||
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
        final updated = _withLocalCredit(_snapshot(data));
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
                    products[l['id']]!['unit'] != l['unit'] ||
                    l['pack'] != null &&
                        !productPacks(products[l['id']]!).any(
                          (p) =>
                              p['code'] == l['pack']['code'] &&
                              p['price'] == l['pack']['price'] &&
                              p['size'] == l['pack']['size'],
                        ),
              )) {
            recoveryIssue = 'La caja o un producto ya no está disponible. Vacía el ticket recuperado y actualiza la caja antes de vender.';
            error = recoveryIssue;
            return;
          }
          store.discounts
            ..clear()
            ..addAll({
              for (final l in draft)
                if (l['manualDiscount'] != null)
                  l['id'] as int: l['manualDiscount'] as int,
            });
          store.cart
            ..clear()
            ..addAll({for (final l in draft) l['id'] as int: l['qty'] as int});
        }
        if (index >= 0) updated['box'] = index;
        if (held.isNotEmpty) {
          for (final field in ['queue', 'bindings', 'resumed', 'serial']) {
            if (_state.containsKey(field)) updated[field] = _state[field];
          }
        }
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
      !queue.any(_pointPayment) &&
      [400, 404, 409, 422].contains(failure) &&
      provisionalSales.isEmpty &&
      terminalDraft == null &&
      !syncing &&
      !refreshing &&
      held.isEmpty &&
      queue.isNotEmpty;
  Future<void> discardRejected() async {
    if (!rejected || store.cart.isNotEmpty || store.pendingRedemption != null) {
      return;
    }
    refreshing = true;
    notifyListeners();
    final revision = jsonEncode(queue);
    try {
      final replacement = _withLocalCredit(
        _snapshot(await api.request('snapshot')),
      );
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
    if (pending == 0 && store.cart.isEmpty && preparedCredit.isEmpty) {
      await prefs.remove(key);
    } else if (storageFailed || store.cart.isNotEmpty) {
      await persist();
    }
  }
}
