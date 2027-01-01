import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:point/essential_backup.dart';
import 'package:point/essential_register.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const phrase = 'Ficción de prueba 🔑';
  // Created by sealBackup using Web Crypto and synthetic inventory.
  final web = base64Decode(
    'Q0JSRVMwMDF/o3NEg7ljJH6VwTXFgz9oNlwjKTvyHXf9khT4VED/hvAwq6iE1/m+huHANVYSDpQZtPhajqIQIud3XmkC1bI+fSg0t3UDp40Budp9G2igNosurssa10oAYmaF49muWEpbIW1wWc+O7LlRC0aNEwha5JLEYRV73vWQT0vy0aKiDyfie+2LgzacedyXCXGVV8s=',
  );

  test(
    'Abre una copia web con contraseña Unicode y vuelve a cifrarla',
    () async {
      final clear = await EssentialBackup.open(web, phrase);
      expect(EssentialRegister.decode(clear).items.single['code'], '001');
      final sealed = await EssentialBackup.seal(clear, phrase);
      expect(sealed.length, clear.length + EssentialBackup.overhead);
      expect(sealed, isNot(equals(web)));
      expect(await EssentialBackup.open(sealed, phrase), equals(clear));
    },
    timeout: const Timeout(Duration(minutes: 2)),
  );

  test('Una copia cifrada conserva nombres de 150 caracteres en productos y ventas', () async {
    final name = "${'Leche'.padRight(143, 'x')} 500 ml";
    final register = EssentialRegister.empty()
        .edit({
          'code': '001',
          'name': name,
          'category': 'Lácteos',
          'price': 1600,
          'cost': 900,
          'stock': 3,
        })
        .charge({0: 1});
    final file = await EssentialBackup.seal(register.encode(), phrase);
    final restored = EssentialRegister.decode(
      await EssentialBackup.open(file, phrase),
    );
    expect(restored.items.single['name'], name);
    expect(restored.sales.single['lines'][0]['name'], name);
    for (final value in [
      {'name': '${name}x'},
      {'category': 'x' * 101},
      {'code': '1' * 101},
    ]) {
      expect(
        () => restored.edit({...restored.items.single, ...value}, index: 0),
        throwsFormatException,
      );
    }
  }, timeout: const Timeout(Duration(minutes: 2)));

  test(
    'Rechaza cambios, contraseña incorrecta, versión ajena y copias truncadas',
    () async {
      final bad = Uint8List.fromList(web);
      bad.last ^= 1;
      await expectLater(EssentialBackup.open(bad, phrase), throwsA(anything));
      await expectLater(
        EssentialBackup.open(web, '$phrase!'),
        throwsA(anything),
      );
      bad.first ^= 1;
      expect(EssentialBackup.encrypted(bad), isFalse);
      expect(EssentialBackup.encrypted(web.sublist(0, 52)), isFalse);
      expect(EssentialBackup.valid('   muy corta   '), isFalse);
    },
    timeout: const Timeout(Duration(minutes: 2)),
  );
}
