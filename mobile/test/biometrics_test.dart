import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:point/biometrics.dart';
import 'package:point/store.dart';
import 'package:shared_preferences/shared_preferences.dart';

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
}
