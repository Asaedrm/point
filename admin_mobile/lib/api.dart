import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';

typedef Data = Map<String, dynamic>;
const adminOrigin = String.fromEnvironment(
  'ADMIN_ORIGIN',
  defaultValue: 'https://admin.cobrario.com',
);
const apiOrigin = String.fromEnvironment(
  'ADMIN_API',
  defaultValue: 'https://api.cobrario.com',
);

class Failure implements Exception {
  final int code;
  const Failure(this.code);
}

String problem(Object error) => switch (error) {
  Failure(code: 401 || 403) =>
    'Revisa tu cuenta de plataforma y usa un código nuevo.',
  Failure(code: 400 || 422) => 'Revisa los datos antes de enviarlos.',
  Failure(code: 404) => 'Esta función aún no está disponible en el servidor.',
  Failure(code: 409) => 'El caso cambió. Actualiza antes de responder.',
  Failure(code: 429) => 'Demasiados intentos. Espera un minuto.',
  _ => 'No se pudo conectar. Revisa tu red e inténtalo de nuevo.',
};

String requestId() {
  final random = Random.secure();
  final bytes = List.generate(16, (_) => random.nextInt(256));
  bytes[6] = bytes[6] & 15 | 64;
  bytes[8] = bytes[8] & 63 | 128;
  return bytes.map((n) => n.toRadixString(16).padLeft(2, '0')).join();
}

/// Same portal, random binding and HttpOnly cookie as Admin web.
/// No cookie jar on disk, redirects, POS device token or password storage.
class AdminApi {
  final _http = HttpClient()..connectionTimeout = const Duration(seconds: 8);
  final _binding = requestId();
  Cookie? _session;

  Future<Data> call(String path, [Object? body]) async {
    final uri = Uri.parse('$apiOrigin/api/pos/$path');
    if (uri.scheme != 'https' || uri.userInfo.isNotEmpty) {
      throw const Failure(400);
    }
    final request = await _http.openUrl(body == null ? 'GET' : 'POST', uri);
    request.followRedirects = false;
    request.headers
      ..contentType = ContentType.json
      ..set('Origin', adminOrigin)
      ..set('X-Point-Binding', _binding);
    if (_session != null) request.cookies.add(_session!);
    if (body != null) {
      final bytes = utf8.encode(jsonEncode(body));
      request.contentLength = bytes.length;
      request.add(bytes);
    }
    final response = await request.close().timeout(const Duration(seconds: 12));
    final raw = await response
        .transform(utf8.decoder)
        .join()
        .timeout(const Duration(seconds: 10));
    if (response.statusCode != 200) throw Failure(response.statusCode);
    final data = jsonDecode(raw) as Data;
    if (path == 'login') {
      // The first password check returns only a challenge, without a cookie.
      _session = null;
      if (data['twoFactorRequired'] == true) return data;
      _session = response.cookies.singleWhere(
        (c) =>
            c.name == 'point_admin_$_binding' &&
            c.httpOnly &&
            c.secure &&
            RegExp(r'^[a-f0-9]{64}$').hasMatch(c.value),
      );
    }
    return data;
  }

  void close() {
    _session = null;
    _http.close(force: true);
  }
}

class Push {
  String get platform => Platform.isIOS ? 'ios' : 'android';
  FirebaseMessaging? _messaging;
  StreamSubscription<RemoteMessage>? _foreground, _opened;

  Future<void> connect(Data config, void Function(bool opened) receive) async {
    final app = await Firebase.initializeApp(
      options: FirebaseOptions(
        apiKey: config['apiKey'],
        appId: config['appId'],
        messagingSenderId: config['messagingSenderId'],
        projectId: config['projectId'],
      ),
    );
    if (app.options.appId != config['appId'] ||
        app.options.projectId != config['projectId']) {
      throw const Failure(503);
    }
    _messaging = FirebaseMessaging.instance;
    _foreground ??= FirebaseMessaging.onMessage.listen((m) {
      if (m.data['kind'] == 'blocked') receive(false);
    });
    _opened ??= FirebaseMessaging.onMessageOpenedApp.listen((m) {
      if (m.data['kind'] == 'blocked') receive(true);
    });
    if ((await _messaging!.getInitialMessage())?.data['kind'] == 'blocked') {
      receive(true);
    }
  }

  Future<String?> register() async {
    final client = _messaging!;
    final result = await client.requestPermission();
    if (![
      AuthorizationStatus.authorized,
      AuthorizationStatus.provisional,
    ].contains(result.authorizationStatus)) {
      return null;
    }
    final fid = Completer<String>();
    final sub = client.onRegistered.listen((id) {
      if (!fid.isCompleted) fid.complete(id);
    });
    try {
      await client.setAutoInitEnabled(true);
      if (Platform.isIOS) {
        for (var i = 0; i < 15 && await client.getAPNSToken() == null; i++) {
          await Future<void>.delayed(const Duration(milliseconds: 500));
        }
        if (await client.getAPNSToken() == null) throw const Failure(503);
      }
      await client.register();
      return await fid.future.timeout(const Duration(seconds: 15));
    } finally {
      await sub.cancel();
    }
  }

  Future<void> disable() async {
    await _messaging?.setAutoInitEnabled(false);
    await _messaging?.unregister();
  }

  void dispose() {
    _foreground?.cancel();
    _opened?.cancel();
  }
}
