import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'reader_link.dart';

typedef LanData = Map<String, dynamic>;
typedef LanOpener = Future<LanChannel> Function(
  PairCode code, {
  required String tenant,
  required String branch,
});

class LanScopeMismatch implements Exception {
  // Only expose a branch identifier when both sides belong to the same tenant.
  final String? branch;
  const LanScopeMismatch(this.branch);
}

abstract interface class LanChannel {
  String get session;
  String get box;
  String get branchName;
  Future<LanData> request(LanData data);
  void close();
}

class LanLink implements LanChannel {
  final SecureSocket _socket;
  final StreamIterator<String> _lines;
  @override
  late final String session, box, branchName;
  bool _busy = false, _closed = false;
  LanLink._(this._socket)
    : _lines = StreamIterator(
        _socket
            .cast<List<int>>()
            .transform(utf8.decoder)
            .transform(const LineSplitter()),
      );

  static void validateHello(
    LanData hello, {
    required String tenant,
    required String branch,
  }) {
    final session = hello['session'];
    final remote = hello['branch'];
    final business = hello['tenant'];
    if (session is! String ||
        !RegExp(r'^[0-9a-f]{32}$').hasMatch(session) ||
        business is! String ||
        business.isEmpty ||
        remote is! String ||
        remote.isEmpty) {
      throw const FormatException('Turno local inválido');
    }
    if (business != tenant) throw const LanScopeMismatch(null);
    if (remote != branch) throw LanScopeMismatch(remote);
  }

  static Future<LanLink> connect(
    PairCode code, {
    required String tenant,
    required String branch,
  }) async {
    if (!code.isLan) throw const FormatException('QR de turno inválido');
    final link = LanLink._(await code.open());
    link._socket.done.catchError((Object _) => link.close());
    try {
      final hello = await link._read();
      validateHello(hello, tenant: tenant, branch: branch);
      if (hello['box'] is! String || hello['branchName'] is! String) {
        throw const FormatException('Caja local inválida');
      }
      link.session = hello['session'];
      link.box = hello['box'];
      link.branchName = hello['branchName'];
      return link;
    } catch (_) {
      link.close();
      rethrow;
    }
  }

  Future<LanData> _read() async {
    if (!await _lines.moveNext().timeout(const Duration(seconds: 8))) {
      throw const SocketException('Enlace interrumpido');
    }
    final data = jsonDecode(_lines.current);
    if (data is! LanData) throw const FormatException();
    return data;
  }

  @override
  Future<LanData> request(LanData data) async {
    if (_closed || _busy) throw StateError('Caja no disponible');
    _busy = true;
    try {
      _socket.writeln(jsonEncode(data));
      final reply = await _read();
      if (reply['ok'] is! bool) throw const FormatException();
      return reply;
    } catch (_) {
      close();
      rethrow;
    } finally {
      _busy = false;
    }
  }

  @override
  void close() {
    if (_closed) return;
    _closed = true;
    _socket.destroy();
    unawaited(_lines.cancel());
  }
}
