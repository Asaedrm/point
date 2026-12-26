// Local-only smoke test. A fresh development account is created for each run.
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:point/store.dart';

void main() {
  if (!const bool.fromEnvironment('POINT_IDENTITY_E2E')) return;

  test(
    'Flutter · alta verificada y acceso con la misma cuenta en Rust',
    () async {
      final previous = HttpOverrides.current;
      HttpOverrides.global = null;
      addTearDown(() => HttpOverrides.global = previous);
      final api = PosApi('http://127.0.0.1:4303');
      final config = await api.request('identity', {'action': 'config'});
      expect(config['verification'], true);
      expect(config['legacy'], false);

      final random = Random.secure();
      final id = 'auth-${DateTime.now().microsecondsSinceEpoch}';
      final account = {'tenant': id, 'login': 'owner'};
      final password = List.generate(36, (_) => random.nextInt(10)).join();
      final contact = {
        'email': '$id@example.org',
        'phone': '+5255${random.nextInt(100000000).toString().padLeft(8, '0')}',
      };
      final sent = await api.request('identity', {
        'action': 'send',
        'purpose': 'signup',
        ...account,
        ...contact,
      });
      if (sent['local'] != true) fail('Se requiere POINT_IDENTITY_LOCAL=1');
      final source = await File('../.tools/identity-codes.jsonl').readAsLines();
      final codes = source.reversed
          .map(jsonDecode)
          .firstWhere(
            (row) =>
                row['challenge'] == sent['challenge'] && row['app'] == 'pos',
          );
      final form = {
        ...account,
        ...contact,
        'name': 'Propietario',
        'branchName': 'Centro',
        'challenge': sent['challenge'],
        'emailCode': codes['emailCode'],
        'smsCode': codes['smsCode'],
        'password': password,
      };
      final owner = await api.login(form, register: true);
      expect((await owner.request('me'))['scope']['tenant'], id);
      await owner.request('logout', {});
      await expectLater(
        api.login(form, register: true),
        throwsA(isA<PosFailure>().having((e) => e.status, 'status', 401)),
      );
      final again = await api.login({...account, 'password': password});
      expect((await again.request('me'))['scope']['role'], 'owner');
      await again.request('logout', {});
    },
  );
}
