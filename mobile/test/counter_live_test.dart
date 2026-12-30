import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:point/catalog_csv.dart';
import 'package:point/store.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  if (!const bool.fromEnvironment('POINT_POS_E2E')) return;
  test('Mostrador conectado · 500 altas, reversión, contraseña, retiro, gasto y doble conteo', () async {
    final overrides = HttpOverrides.current;
    HttpOverrides.global = null;
    addTearDown(() => HttpOverrides.global = overrides);
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    const port = int.fromEnvironment('POINT_POS_TEST_PORT', defaultValue: 4303);
    final password = newOrderId();
    final session = await PosApi('http://127.0.0.1:$port').login({
      'tenant': 'most-${newOrderId()}',
      'login': 'tienda',
      'password': password,
      'name': 'Tienda',
      'branchName': 'Pueblo',
    }, register: true);
    final profile = await session.request('me');
    final db = await PosSync.open(
      prefs,
      session.select(profile['scope']['branch']),
      profile,
    );
    final pos = db.pos!;
    expect(db.hasCounter, isTrue);
    db.toggleTill(10000);
    await db.save();
    await pos.refresh();
    final items = CatalogPreview.parse(
      [
        catalogHeader,
        for (var i = 0; i < 500; i++)
          '0000$i,Producto $i,Abarrotes,10,5,8,2,pza',
      ].join('\n'),
      finance: true,
    ).items;
    expect(items, hasLength(500));
    expect((await pos.counterList(items))['valid'], isTrue);
    final created = await pos.counterChange({
      'action': 'import',
      'rows': items,
    });
    expect(db.products, hasLength(500));
    expect(
      (await pos.counterList(items.take(2).toList()))['errors'],
      hasLength(2),
    );
    await pos.counterChange({'action': 'undo', 'id': created['id']});
    expect(db.products, isEmpty);
    await pos.counterChange({'action': 'request', 'code': '00123'});
    await pos.counterChange({'action': 'request', 'code': '00123'});
    expect((await pos.counterList())['requests'], hasLength(1));
    final active = await pos.counterChange({
      'action': 'import',
      'rows': CatalogPreview.parse(catalogTemplate, finance: true).items,
    });
    expect((await pos.counterList())['requests'], isEmpty);
    expect(db.products, hasLength(2));
    await pos.counterChange({'action': 'shared', 'enabled': true});
    expect(db.sharedRegister, isTrue);
    final pan = lookupProduct(db.products, '00123')!;
    db.add(pan);
    db.setDiscount(pan['id'], 10);
    expect(() => db.sell('Efectivo', 1000), throwsStateError);
    await pos.revalidate(password, unlock: true);
    await expectLater(
      pos.chargeDiscount({'Efectivo': 765}, 1000),
      throwsA(isA<PosFailure>().having((e) => e.status, 'status', 403)),
    );
    expect(db.cart, isNotEmpty);
    await pos.revalidate(password);
    final sale = await pos.chargeDiscount({'Efectivo': 765}, 1000);
    expect(sale['total'], 765);
    expect(db.cart, isEmpty);
    expect(await pos.reserveDrawer(sale, db.till, db.requireShift()), isTrue);
    expect(await pos.reserveDrawer(sale, db.till, db.requireShift()), isFalse);
    await expectLater(
      pos.counterChange({'action': 'undo', 'id': active['id']}),
      throwsA(isA<PosFailure>().having((e) => e.status, 'status', 409)),
    );
    await expectLater(
      pos.cashAction('out', amount: 1000, concept: 'Retiro'),
      throwsA(isA<PosFailure>().having((e) => e.status, 'status', 403)),
    );
    await pos.cashAction('in', amount: 5000, concept: 'Cambio');
    await pos.revalidate(password);
    await pos.cashAction('out', amount: 1000, concept: 'Retiro');
    await pos.revalidate(password);
    await pos.cashAction(
      'expense',
      amount: 8000,
      concept: 'Proveedor',
      category: 'Insumos',
    );
    final report = await pos.cashList(
      box: db.till,
      actor: profile['scope']['user'],
      age: 'current',
    );
    expect(report['summary']['sold'], 765);
    expect(report['summary']['incoming'], 5000);
    expect(report['summary']['outgoing'], 1000);
    expect(report['summary']['expenses'], 8000);
    expect(report['movements'], hasLength(3));
    final first = await pos.cashAction('count', pieces: {'5000': 1});
    expect(first['recount'], isTrue);
    expect(first.containsKey('expected'), isFalse);
    expect((await pos.cashList(box: db.till))['firstId'], first['id']);
    final cut = await pos.cashAction(
      'count',
      pieces: {'5000': 1, '1000': 1, '500': 1, '200': 1},
      firstId: first['id'],
    );
    expect(cut['expected'], 6765);
    expect(cut['difference'], -65);
    expect(db.open, isFalse);
    final history = await pos.cashList(
      box: db.till,
      from: report['today'],
      to: report['today'],
    );
    expect(history['summary']['difference'], -65);
    expect(rows(history['cuts']).single['firstCount'], 5000);
    await expectLater(
      pos.counterChange({'action': 'shared', 'enabled': false}),
      throwsA(isA<PosFailure>().having((e) => e.status, 'status', 403)),
    );
    await pos.revalidate(password);
    await pos.counterChange({'action': 'shared', 'enabled': false});
    expect(db.sharedRegister, isFalse);
    expect(pos.pending, 0);
    expect(prefs.getString(pos.key), isNot(contains(password)));
  });
}
