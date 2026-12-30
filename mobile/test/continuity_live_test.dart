import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:point/store.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  if (!const bool.fromEnvironment('POINT_POS_E2E')) return;
  test('Continuidad conectada · extractos, reserva FIFO, aclaración y recordatorio', () async {
    final previous = HttpOverrides.current;
    HttpOverrides.global = null;
    addTearDown(() => HttpOverrides.global = previous);
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    const port = int.fromEnvironment('POINT_POS_TEST_PORT', defaultValue: 4303);
    final password = newOrderId();
    final session = await PosApi('http://127.0.0.1:$port').login({
      'tenant': 'cont-${newOrderId()}',
      'login': 'tienda',
      'password': password,
      'name': 'Tienda',
      'branchName': 'Pueblo',
    }, register: true);
    final profile = await session.request('me');
    final api = session.select(profile['scope']['branch']);
    var db = await PosSync.open(prefs, api, profile);
    var pos = db.pos!;
    expect(db.continuity, true);
    db.toggleTill(0);
    db.editProduct(null, {
      'code': '0314',
      'name': 'Pan',
      'price': 1000,
      'category': 'Básicos',
      'stock': 20,
      'min': 1,
    });
    await db.save();
    await pos.refresh();
    expect(db.open, true);
    db.add(db.products.single);
    final sale = await pos.externalSale(
      'Transferencia',
      'R-012/3',
      verified: true,
    );
    expect(sale['external']['verified'], true);
    db.add(db.products.single);
    await expectLater(
      pos.externalSale('Transferencia', 'R-012/3', verified: true),
      throwsA(isA<PosFailure>().having((e) => e.status, 'status', 409)),
    );
    expect(db.cart.length, 1);
    final next = await pos.externalSale('Tarjeta', 'T-002', verified: true);
    final statement = <RecordMap>[
      {'method': 'Transferencia', 'reference': 'R-012/3', 'amount': 1000},
      {'method': 'Tarjeta', 'reference': 'T-002', 'amount': 1000},
    ];
    final checks = await pos.continuityList(statement: statement);
    expect(checks['tickets'], [sale['id'], next['id']]);
    expect(
      (await pos.continuityChange({
        'action': 'match',
        'rows': statement,
      }))['total'],
      2000,
    );
    expect((await pos.continuityList(statement: statement))['valid'], false);
    expect(
      rows((await pos.continuityList())['external'])
          .every((v) => v['matchedAt'] != null),
      true,
    );
    await pos.manageCredit({'action': 'enable', 'enabled': true});
    final created = await pos.manageCredit({
      'action': 'create',
      'name': 'Cliente de muestra',
      'limit': 3000,
    });
    final key = created['id'];
    Future<RecordMap> details() => pos.creditAccounts(key);
    Future<RecordMap> update(RecordMap data) async => pos.continuityChange({
      ...data,
      'account': key,
      'version': (await details())['account']['version'],
    });
    final due = (await pos.creditAccounts())['today'];
    final reserve = await update({
      'action': 'reserve',
      'due': due,
      'amount': 2500,
    });
    expect((await details())['account']['reserved'], 2500);
    expect(pos.preparedCredit.single['remaining'], 2500);
    expect(
      rows((await pos.continuityList())['reservations']).single['mine'],
      true,
    );
    final other = await api.request('continuity-list', {
      'device': newOrderId(),
    });
    expect(rows(other['reservations']).single['mine'], false);
    await expectLater(
      api.request('continuity', {
        'action': 'release',
        'id': reserve['id'],
        'device': newOrderId(),
        'next': 1,
        'requestId': newOrderId(),
      }),
      throwsA(isA<PosFailure>()),
    );
    for (var n = 1; n <= 2; n++) {
      db.add(db.products.single);
      expect(
        (await pos.spendPrepared(reserve['id']))['provisional'],
        "R${reserve['id']}-$n",
      );
      expect(db.cart, isEmpty);
    }
    expect(db.products.single['stock'], 16);
    expect(pos.pending, 2);
    await expectLater(
      pos.continuityChange({
        'action': 'release',
        'id': reserve['id'],
        'next': 1,
      }),
      throwsStateError,
    );
    expect(prefs.getString(pos.key), isNot(contains('Cliente de muestra')));
    await pos.stop();
    db = await PosSync.open(prefs, api, profile);
    pos = db.pos!;
    expect(pos.pending, 0, reason: pos.error);
    expect(pos.preparedCredit.single['remaining'], 500);
    await pos.refresh();
    expect(pos.pending, 0, reason: pos.error);
    expect(db.products.single['stock'], 16);
    expect(db.history.where(isCreditSale).length, 2);
    await pos.refreshPrepared();
    final cap = pos.preparedCredit.single;
    expect(cap['next'], 3);
    expect(cap['remaining'], 500);
    await pos.continuityChange({
      'action': 'release',
      'id': cap['id'],
      'next': cap['next'],
    });
    expect(pos.preparedCredit, isEmpty);
    expect((await details())['account']['balance'], 2000);
    expect((await details())['canRemind'], false);
    await update({
      'action': 'consent',
      'enabled': true,
      'startHour': 0,
      'endHour': 24,
    });
    expect((await details())['canRemind'], true);
    final issue = await update({
      'action': 'dispute',
      'ticket': db.history.first['id'],
      'question': '¿Qué pan se compró?',
    });
    expect((await details())['canRemind'], false);
    await update({
      'action': 'resolve',
      'id': issue['id'],
      'answer': 'Un bolillo.',
    });
    expect(rows((await details())['cases']).single['answer'], 'Un bolillo.');
    expect(rows((await details())['cases']).single['visibleInWallet'], false);
    await update({'action': 'remind', 'message': 'Recordatorio de prueba'});
    expect((await details())['canRemind'], false);
    expect((await details())['account']['lastNotice'], isA<int>());
    expect(prefs.getString(pos.key), isNot(contains('Recordatorio de prueba')));
    await pos.payCredit((await details())['account'], 2000);
    expect((await details())['canRemind'], false);
    final original = db.lookupReceipt(sale['ref'])!;
    expect(isExternalSale(original), true);
    final product = db.products.single['id'] as int;
    expect(
      () => db.exchange(original, {product: 1}, {product: 1}),
      throwsStateError,
    );
    expect(db.refund(original)['payments'], {'Transferencia': 1000});
    await db.save();
    await pos.refresh();
    expect(pos.pending, 0, reason: pos.error);
    final refreshed = rows((await pos.continuityList())['external']);
    expect(
      refreshed.firstWhere((e) => e['ticket'] == sale['id'])['refunded'],
      1000,
    );
    await pos.counterChange({'action': 'shared', 'enabled': true});
    db.add(db.products.single);
    db.setDiscount(product, 10);
    final denied = throwsA(
      isA<PosFailure>().having((e) => e.status, 'status', 403),
    );
    await expectLater(
      pos.externalSale('Tarjeta', 'T-003', verified: true),
      denied,
    );
    await pos.revalidate(password);
    final third = await pos.externalSale('Tarjeta', 'T-003', verified: true);
    expect(third['total'], 900);
    final fresh = {'action': 'reserve', 'due': due, 'amount': 1000};
    await expectLater(update(fresh), denied);
    await pos.revalidate(password);
    final again = await update(fresh);
    await expectLater(
      pos.cashAction('count', pieces: {}),
      throwsA(isA<PosFailure>().having((e) => e.status, 'status', 409)),
    );
    db.add(db.products.single);
    await pos.spendPrepared(again['id']);
    await pos.refresh();
    expect(pos.pending, 0, reason: pos.error);
    await pos.continuityChange({
      'action': 'release',
      'id': again['id'],
      'next': 2,
    });
    expect((await details())['account']['balance'], 1000);
  });
}
