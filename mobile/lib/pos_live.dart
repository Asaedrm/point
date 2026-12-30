part of 'store.dart';

extension PosSession on PosApi {
  static final _token = RegExp(r'^[a-f0-9]{64}$');

  Future<void> protect(BiometricVault vault) async {
    final device = _pendingDevice;
    _pendingDevice = null;
    if (_session == null || expires == null || expired) {
      throw const PosFailure(401);
    }
    if (device != null &&
        (!_token.hasMatch(device) ||
            _deviceExpires == null ||
            _deviceExpires! <= DateTime.now().millisecondsSinceEpoch)) {
      throw const PosFailure(401);
    }
    await vault.save(
      jsonEncode({
        'origin': storageOrigin,
        'session': _session,
        'expires': expires,
        if (device != null) ...{
          'deviceToken': device,
          'deviceExpires': _deviceExpires,
        },
      }),
      origin: storageOrigin,
    );
    if (device != null) _deviceDigest = sha256.convert(utf8.encode(device));
  }

  Future<PosApi> unlock(BiometricVault vault) async {
    final value = jsonDecode(await vault.read());
    if (value is! RecordMap ||
        value['origin'] != storageOrigin ||
        value['expires'] is! int ||
        value['session'] is! String ||
        !_token.hasMatch(value['session'])) {
      throw const PosFailure(401);
    }
    final device = value['deviceToken'];
    final until = value['deviceExpires'];
    final now = DateTime.now().millisecondsSinceEpoch;
    if ((device != null || until != null) &&
        (device is! String ||
            !_token.hasMatch(device) ||
            until is! int ||
            until <= now)) {
      throw const PosFailure(401);
    }
    final digest = device == null ? null : sha256.convert(utf8.encode(device));
    // An active till may be offline. After renewal its session differs from
    // the original one in the vault, so match the protected device instead.
    if (_session != null) {
      final matches = _deviceDigest == null
          ? _session == value['session'] && value['expires'] > now
          : _deviceDigest == digest && canRenew;
      if (expired || !matches) throw const PosFailure(401);
      return this;
    }
    var session = value['session'] as String;
    var deadline = value['expires'] as int;
    if (deadline <= now) {
      if (device == null) throw const PosFailure(401);
      final reply = await request('device-session', {'deviceToken': device});
      if (reply['session'] is! String ||
          !_token.hasMatch(reply['session']) ||
          reply['expires'] is! int) {
        throw const PosFailure(401);
      }
      session = reply['session'];
      deadline = reply['expires'];
    }
    if (until is int && until < deadline) deadline = until;
    final api = withSession(session, deadline)
      .._deviceDigest = digest
      .._deviceExpires = until;
    if (api.expired) throw const PosFailure(401);
    return api;
  }

  PosLive? listenForChanges(VoidCallback refresh, VoidCallback revoked) {
    if (_session == null || expires == null || expired) return null;
    return PosLive(this, refresh, revoked);
  }
}

class PosLive {
  final PosApi api;
  final VoidCallback refresh, revoked;
  WebSocket? _socket;
  Timer? _retry;
  bool _stopped = false;
  int _delay = 1;
  PosLive(this.api, this.refresh, this.revoked) {
    unawaited(_connect());
  }

  void stop() {
    _stopped = true;
    _retry?.cancel();
    unawaited(_socket?.close());
  }

  Future<void> _connect() async {
    if (_stopped || api.expired) return;
    final url = api.origin.replace(
      scheme: api.origin.scheme == 'https' ? 'wss' : 'ws',
      path: '/api/pos/live',
    );
    final client = HttpClient()..connectionTimeout = const Duration(seconds: 5);
    try {
      final ws = await WebSocket.connect(
        url.toString(),
        customClient: client,
        headers: {
          'X-Point-Client': 'flutter',
          'X-Point-Environment': ?api.environment,
        },
      ).timeout(const Duration(seconds: 8));
      if (_stopped) {
        await ws.close();
        return;
      }
      _socket = ws;
      ws.pingInterval = const Duration(seconds: 20);
      ws.add(
        jsonEncode({
          'kind': 'pos',
          'session': api._session,
          'branch': api.branch,
        }),
      );
      await for (final data in ws) {
        if (_stopped) break;
        if (data == 'ready' || data == 'changed') {
          _delay = 1;
          refresh();
        }
      }
      if (!_stopped && ws.closeCode == 4401) {
        stop();
        revoked();
      }
    } catch (_) {
      // HTTP and the offline queue stay available while reconnecting.
    } finally {
      client.close(force: true);
      _socket = null;
      if (!_stopped) {
        _retry = Timer(
          Duration(seconds: _delay, milliseconds: Random().nextInt(500)),
          _connect,
        );
        _delay = (_delay * 2).clamp(1, 30);
      }
    }
  }
}
