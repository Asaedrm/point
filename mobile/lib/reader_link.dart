import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';

class PairCode {
  final String address, fingerprint, token;
  final int port;
  const PairCode._(this.address, this.port, this.fingerprint, this.token);

  static PairCode? parse(String value) {
    final fields = value.split(':');
    if (fields.length != 6 || fields[0] != 'point' || fields[1] != '1') {
      return null;
    }
    final ip = InternetAddress.tryParse(fields[2]);
    final port = int.tryParse(fields[3]);
    if (ip == null ||
        ip.type != InternetAddressType.IPv4 ||
        port == null ||
        port < 1024 ||
        port > 65535) {
      return null;
    }
    final b = ip.rawAddress;
    final local =
        b[0] == 10 ||
        b[0] == 172 && b[1] >= 16 && b[1] < 32 ||
        b[0] == 192 && b[1] == 168;
    if (!local ||
        !RegExp('^[a-f0-9]{64}\$').hasMatch(fields[4]) ||
        !RegExp('^[a-f0-9]{32}\$').hasMatch(fields[5])) {
      return null;
    }
    return PairCode._(ip.address, port, fields[4], fields[5]);
  }
}

// The till owns the ticket. Never retry an unacknowledged scan automatically.
class ReaderLink {
  final SecureSocket _socket;
  final _hello = Completer<String>();
  final _closed = Completer<void>();
  Completer<Map<String, dynamic>>? _pending;
  Timer? _heartbeat;
  DateTime _last = DateTime.now();
  bool get busy => _pending != null;
  Future<void> get closed => _closed.future;
  String checkout = '';
  bool editable = false;
  bool get inventory => checkout.startsWith('Inventario · ');

  ReaderLink._(this._socket) {
    _socket
        .cast<List<int>>()
        .transform(utf8.decoder)
        .transform(const LineSplitter())
        .listen(
          _receive,
          onError: (_) => close(),
          onDone: close,
          cancelOnError: true,
        );
    _socket.done.catchError((Object e) {
      close();
    });
  }

  static Future<ReaderLink> connect(PairCode code) async {
    bool matches(X509Certificate certificate) =>
        sha256.convert(certificate.der).toString() == code.fingerprint;
    final socket = await SecureSocket.connect(
      code.address,
      code.port,
      timeout: const Duration(seconds: 5),
      context: SecurityContext(withTrustedRoots: false),
      onBadCertificate: matches,
    );
    if (socket.peerCertificate == null || !matches(socket.peerCertificate!)) {
      socket.destroy();
      throw const HandshakeException('Certificado de caja incorrecto');
    }
    final link = ReaderLink._(socket);
    try {
      socket.writeln(code.token);
      link.checkout = await link._hello.future.timeout(
        const Duration(seconds: 5),
      );
      link._heartbeat = Timer.periodic(const Duration(seconds: 8), (_) {
        if (DateTime.now().difference(link._last).inSeconds > 20) {
          link.close();
          return;
        }
        socket.writeln('ping');
      });
      return link;
    } catch (_) {
      link.close();
      rethrow;
    }
  }

  void _receive(String line) {
    if (_closed.isCompleted) return;
    try {
      final data = jsonDecode(line) as Map<String, dynamic>;
      _last = DateTime.now();
      if (!_hello.isCompleted) {
        editable = data['editable'] == true;
        _hello.complete(data['checkout'] as String);
        return;
      }
      if (data['pong'] == true) return;
      if (_pending == null ||
          data['message'] is! String ||
          data['ok'] is! bool) {
        close();
        return;
      }
      _pending!.complete(data);
      _pending = null;
    } catch (_) {
      close();
    }
  }

  Future<Map<String, dynamic>> scan(String code) async {
    if (!validProductCode(code)) {
      return {'ok': false, 'message': 'Código no válido'};
    }
    return _request('scan:$code');
  }

  Future<Map<String, dynamic>> ticket() => _request('ticket');
  Future<Map<String, dynamic>> remove(int version, Map<int, int> items) {
    final data = jsonEncode({
      'version': version,
      'items': [
        for (final e in items.entries) [e.key, e.value],
      ],
    });
    return _request('remove:$data');
  }

  Future<Map<String, dynamic>> _request(String command) async {
    if (_closed.isCompleted || busy) throw StateError('Lector no disponible');
    final pending = _pending = Completer<Map<String, dynamic>>();
    try {
      _socket.writeln(command);
      return await pending.future.timeout(const Duration(seconds: 6));
    } catch (_) {
      close();
      rethrow;
    }
  }

  void close() {
    if (_closed.isCompleted) return;
    _closed.complete();
    _heartbeat?.cancel();
    if (!_hello.isCompleted) {
      _hello.completeError(const SocketException('Conexión rechazada'));
    }
    _pending?.completeError(const SocketException('Lectura sin confirmar'));
    _pending = null;
    _socket.destroy();
  }
}

bool validProductCode(String code) =>
    code.isNotEmpty &&
    code.length <= 40 &&
    !RegExp(r'[\x00-\x1f\x7f-\x9f]').hasMatch(code);
