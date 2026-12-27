part of 'store.dart';

extension PosSession on PosApi {
  Future<void> protect(BiometricVault vault) async {
    if (_session == null || expires == null || expired) {
      throw const PosFailure(401);
    }
    await vault.save(
      jsonEncode({
        'origin': origin.origin,
        'session': _session,
        'expires': expires,
      }),
      origin: origin.origin,
    );
  }

  Future<PosApi> unlock(BiometricVault vault) async {
    final value = jsonDecode(await vault.read());
    if (value is! RecordMap ||
        value['origin'] != origin.origin ||
        value['expires'] is! int ||
        value['session'] is! String ||
        !RegExp(r'^[a-f0-9]{64}$').hasMatch(value['session']) ||
        (_session != null && _session != value['session'])) {
      throw const PosFailure(401);
    }
    final api = PosApi(
      origin.origin,
      session: value['session'],
      expires: value['expires'],
    );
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
        headers: {'X-Point-Client': 'flutter'},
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
