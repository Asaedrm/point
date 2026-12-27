import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:point/biometrics.dart';
import 'package:point/store.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _Loopback extends HttpOverrides {}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late BiometricVault vault;
  late SharedPreferences prefs;
  String? secret;
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  const origin = 'https://point.example';
  final session = 'a' * 64;
  final expires = DateTime.now().millisecondsSinceEpoch + 60000;
  final api = PosApi(origin, session: session, expires: expires);

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    prefs = await SharedPreferences.getInstance();
    vault = BiometricVault(prefs);
    messenger.setMockMethodCallHandler(BiometricVault.channel, (call) async {
      switch (call.method) {
        case 'available':
          return true;
        case 'save':
          secret = call.arguments;
          return true;
        case 'clear':
          secret = null;
          return null;
        case 'read':
          return secret;
        default:
          throw MissingPluginException();
      }
    });
  });
  tearDown(
    () => messenger.setMockMethodCallHandler(BiometricVault.channel, null),
  );

  test(
    'La bóveda conserva solo una sesión y exige origen, vigencia e identidad',
    () async {
      expect(await vault.available(), isTrue);
      await api.protect(vault);
      expect(prefs.getKeys(), {BiometricVault.marker});
      expect(prefs.getString(BiometricVault.marker), origin);
      expect(vault.enabledFor(origin), isTrue);
      expect(vault.enabledFor(PosApi.stagingOrigin), isFalse);
      expect(jsonDecode(secret!), {
        'origin': origin,
        'session': session,
        'expires': expires,
      });
      expect((await PosApi(origin).unlock(vault)).expires, expires);
      await expectLater(
        PosApi('https://otro.example').unlock(vault),
        throwsA(isA<PosFailure>()),
      );
      await expectLater(
        PosApi(origin, session: 'b' * 64).unlock(vault),
        throwsA(isA<PosFailure>()),
      );
      secret = jsonEncode({'origin': origin, 'session': session, 'expires': 0});
      await expectLater(api.unlock(vault), throwsA(isA<PosFailure>()));
      await vault.clear();
      expect(secret, isNull);
      expect(vault.enabled, isFalse);
      await expectLater(api.unlock(vault), throwsA(isA<PlatformException>()));
    },
  );
  test('Cancelar la biometría no otorga acceso', () async {
    await api.protect(vault);
    messenger.setMockMethodCallHandler(
      BiometricVault.channel,
      (call) async => throw PlatformException(code: 'cancelled'),
    );
    await expectLater(api.unlock(vault), throwsA(isA<PlatformException>()));
    expect(await vault.available(), isFalse);
  });

  test(
    'Solo el login con contraseña y acceso rápido solicita el dispositivo',
    () async {
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() => server.close(force: true));
      final seen = <String?>[];
      final payloads = <Map<String, dynamic>>[];
      final device = 'b' * 64;
      final deadline = DateTime.now().millisecondsSinceEpoch + 86400000;
      final local = PosApi('http://127.0.0.1:${server.port}');
      server.listen((request) async {
        seen.add(request.headers.value('X-Point-Remember'));
        payloads.add(jsonDecode(await utf8.decoder.bind(request).join()));
        request.response
          ..headers.contentType = ContentType.json
          ..write(
            jsonEncode({
              'session': session,
              'expires': expires,
              if (seen.last == '1') ...{
                'deviceToken': device,
                'deviceExpires': deadline,
              },
            }),
          );
        await request.response.close();
      });
      const data = {'tenant': 'shop', 'login': 'user', 'password': 'example'};
      await HttpOverrides.runWithHttpOverrides(() async {
        await local.login(data);
        await local.login(data, register: true, remember: true);
        await local.login({'code': '12345678'}, remember: true);
        final signed = await local.login(data, remember: true);
        await signed.protect(vault);
        expect(signed.canRenew, isTrue);
        final stored = jsonDecode(secret!);
        expect(stored, {
          'origin': local.origin.origin,
          'session': session,
          'expires': expires,
          'deviceToken': device,
          'deviceExpires': deadline,
        });
        expect(prefs.getKeys(), {BiometricVault.marker});
        expect(prefs.getString(BiometricVault.marker), local.origin.origin);
        final restored = await local.unlock(vault);
        expect(restored.canRenew, isTrue);
        expect(seen, [null, null, null, '1']);
        expect(payloads.last, data);
        secret = jsonEncode({...stored, 'expires': 0});
        final renewed = await local.unlock(vault);
        expect(seen.last, isNull);
        expect(payloads.last, {'deviceToken': device});
        expect(await renewed.unlock(vault), same(renewed));
        expect(seen.length, 5);
        secret = jsonEncode({...stored, 'deviceToken': 'c' * 64});
        await expectLater(renewed.unlock(vault), throwsA(isA<PosFailure>()));
        secret = jsonEncode({...stored, 'expires': 0, 'deviceExpires': 0});
        await expectLater(local.unlock(vault), throwsA(isA<PosFailure>()));
        expect(seen.length, 5);
      }, _Loopback());
    },
  );
}
